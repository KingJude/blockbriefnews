const assert = require('node:assert/strict');
const test = require('node:test');

const loader = import('../cloudflare/news-source-cache.mjs').then(module => module.createNewsSourceLoader);
const origin = 'https://blockbriefnews.com';
const source = 'https://example.com/feed.xml';
const otherSource = 'https://example.net/news.xml';
const headlines = [{ title: 'Publisher headline' }];
const initialTime = Date.parse('2026-12-14T00:00:00Z');
const minutes = value => value * 60_000;
const failure = (status = 429, retryAfter) =>
  Object.assign(new Error('Publisher returned ' + status), { status, retryAfter });

async function fixture(t) {
  let now = initialTime;
  t.mock.method(Date, 'now', () => now);
  const stored = new Map();
  const pending = [];
  const cache = {
    match: async request => stored.get(request.url)?.clone(),
    put: async (request, response) => { stored.set(request.url, response.clone()); }
  };
  const ctx = { waitUntil: operation => pending.push(operation) };
  const createLoader = await loader;
  return {
    load: createLoader(origin, ctx, cache),
    loadElsewhere: createLoader('https://preview.example', ctx, cache),
    setTime: elapsed => { now = initialTime + elapsed; },
    flush: async () => { await Promise.all(pending.splice(0)); }
  };
}

test('fresh news is reused only for its own publisher and origin', async t => {
  const { load, loadElsewhere, setTime, flush } = await fixture(t);
  const fetch = t.mock.fn(async () => headlines);
  assert.deepEqual(await load(source, fetch), { items: headlines });
  await flush();
  setTime(minutes(2));
  assert.deepEqual(await load(source, fetch), { items: headlines });
  assert.equal(fetch.mock.callCount(), 1);

  assert.deepEqual(await load(otherSource, async () => []), { items: [] });
  assert.deepEqual(await loadElsewhere(source, async () => []), { items: [] });
  await flush();
  assert.deepEqual(await load(otherSource, fetch), { items: [] });
  assert.deepEqual(await loadElsewhere(source, fetch), { items: [] });
  assert.equal(fetch.mock.callCount(), 1);
});

test('a 429 preserves last successful items and the original publisher error during Retry-After', async t => {
  const { load, setTime, flush } = await fixture(t);
  const error = failure(429, '120');
  const throttled = t.mock.fn(async () => { throw error; });
  await load(source, async () => headlines);
  await flush();
  setTime(minutes(3));
  const failedRefresh = await load(source, throttled);
  assert.deepEqual(failedRefresh.items, headlines);
  assert.equal(failedRefresh.error, error);
  await flush();
  setTime(minutes(4));
  const cachedFailure = await load(source, throttled);
  assert.deepEqual(cachedFailure.items, headlines);
  assert.equal(cachedFailure.error.message, error.message);
  assert.equal(cachedFailure.error.status, 429);
  assert.equal(cachedFailure.error.retryAfter, '120');
  assert.equal(throttled.mock.callCount(), 1);

  setTime(minutes(5));
  const updated = [{ title: 'Updated publisher headline' }];
  assert.deepEqual(await load(source, async () => updated), { items: updated });
  await flush();
  assert.deepEqual(await load(source, throttled), { items: updated });
  assert.equal(throttled.mock.callCount(), 1);
});

test('cold sources respect HTTP-date, bounded and default backoff', async t => {
  const { load, setTime, flush } = await fixture(t);
  const cases = [
    [source, failure(429, new Date(initialTime + minutes(2)).toUTCString()), minutes(2)],
    [otherSource, failure(429, '86400'), minutes(720)],
    ['https://long.example/rss', failure(503, '7200'), minutes(120)],
    ['https://third.example/rss', failure(429, 'n/a'), minutes(5)],
    ['https://fourth.example/rss', failure(503), minutes(1)],
    ['https://fifth.example/rss', failure(503, '180'), minutes(3)]
  ];
  for (const [url, error, expires] of cases) {
    setTime(0);
    assert.deepEqual(await load(url, async () => { throw error; }), { items: [], error });
    await flush();
    const fetch = t.mock.fn(async () => headlines);
    setTime(expires - 1);
    assert.equal((await load(url, fetch)).error.message, error.message);
    assert.equal(fetch.mock.callCount(), 0);
    setTime(expires);
    assert.deepEqual(await load(url, fetch), { items: headlines });
    await flush();
  }
});

test('repeated failures never extend the lifetime of cached headlines', async t => {
  const { load, setTime, flush } = await fixture(t);
  const error = failure(429, '240');
  const throttled = t.mock.fn(async () => { throw error; });
  await load(source, async () => headlines);
  await flush();
  setTime(minutes(719));
  assert.deepEqual(await load(source, throttled), { items: headlines, error });
  await flush();
  setTime(minutes(720));
  const expired = await load(source, throttled);
  assert.deepEqual(expired.items, []);
  assert.equal(expired.error.message, error.message);
  assert.equal(throttled.mock.callCount(), 1);
});

test('cache failures and missing Cache API do not interrupt publisher results', async () => {
  const createLoader = await loader;
  const broken = {
    match() { throw new Error('Cache read failed'); },
    async put() { throw new Error('Cache write failed'); }
  };
  const load = createLoader(origin, undefined, broken);
  const error = failure(503);
  assert.deepEqual(await load(source, async () => headlines), { items: headlines });
  assert.deepEqual(await load(source, async () => { throw error; }), { items: [], error });
  const noCache = createLoader(origin, undefined, undefined);
  assert.deepEqual(await noCache(source, async () => headlines), { items: headlines });
  assert.deepEqual(await noCache(source, async () => { throw error; }), { items: [], error });
});
