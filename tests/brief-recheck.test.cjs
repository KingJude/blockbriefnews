const test = require('node:test');
const assert = require('node:assert/strict');

const link = 'https://u.today/bitcoin-mining-study';
const url = 'https://blockbriefnews.com/api/brief?' + new URLSearchParams({u: link});

async function fixture(t) {
  const {loadBrief} = await import('../cloudflare/brief-route.mjs');
  const start = Date.parse('2026-01-01T00:00:00Z');
  const state = {seconds: 0, reads: 0, title: 'Mining study', writes: 0};
  t.mock.method(Date, 'now', () => start + state.seconds * 1000);
  const pending = [];
  const ctx = {waitUntil(task) { pending.push(task); }};
  const cache = {
    match: async () => state.saved?.clone(),
    put: async (_request, response) => {
      if (state.failWrite) throw new Error('Cache write failed');
      state.saved = response;
      state.writes++;
    }
  };
  const load = () => {
    state.reads++;
    if (state.failRead) throw new Error('Inventory unavailable');
    const updatedAt = new Date(start + (state.inventoryTime ?? state.seconds) * 1000).toISOString();
    const story = {link, title: state.title, source: 'U.Today', articleSummary: ['Publisher excerpt']};
    return Response.json({items: state.archived ? [] : [story], updatedAt});
  };
  state.visit = async seconds => {
    state.seconds = seconds;
    const response = await loadBrief(new Request(url), ctx, load, {cache});
    await Promise.all(pending.splice(0));
    for (const header of ['X-Brief-Revision', 'X-Brief-Recheck', 'X-Brief-Expires']) {
      assert.equal(response.headers.has(header), false);
    }
    return response;
  };
  return state;
}

test('unchanged articles skip repeated inventory reads only until the inventory freshness deadline', async t => {
  const f = await fixture(t);
  await f.visit(0);
  const expires = f.saved.headers.get('X-Brief-Expires');
  f.inventoryTime = 150;
  await f.visit(181);
  assert.equal(f.saved.headers.get('X-Brief-Expires'), expires);
  assert.equal(f.saved.headers.get('Cache-Control'), 'public, max-age=86219');
  await f.visit(183);
  await f.visit(185);
  await f.visit(329);
  assert.equal(f.reads, 2);
  f.title = 'Updated study';
  f.inventoryTime = 330;
  assert.equal((await (await f.visit(330)).json()).title, 'Updated study');
  assert.equal(f.reads, 3);
});

test('stale inventories and failed cache writes cannot prevent early revision checks', async t => {
  const f = await fixture(t);
  await f.visit(0);
  f.inventoryTime = 0;
  await f.visit(181);
  assert.equal(f.writes, 1);
  f.inventoryTime = 182;
  f.failWrite = true;
  assert.equal((await f.visit(182)).status, 200);
  assert.equal(f.writes, 1);
  f.failWrite = false;
  f.title = 'Changed headline';
  assert.equal((await (await f.visit(183)).json()).title, 'Changed headline');
});

test('an unchanged brief never renews its original one-day lifetime', async t => {
  const f = await fixture(t);
  await f.visit(0);
  const expires = f.saved.headers.get('X-Brief-Expires');
  const response = await f.visit(86390);
  assert.equal(f.saved.headers.get('X-Brief-Recheck'), expires);
  assert.equal(f.saved.headers.get('X-Brief-Expires'), expires);
  assert.equal(f.saved.headers.get('Cache-Control'), 'public, max-age=10');
  assert.equal(response.headers.get('Cache-Control'), 'public, max-age=10');
  f.archived = true;
  assert.equal((await f.visit(86399)).status, 200);
  assert.equal((await f.visit(86400)).status, 404);
  f.failRead = true;
  assert.equal((await f.visit(86401)).status, 503);
});
