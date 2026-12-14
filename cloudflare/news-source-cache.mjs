const FRESH_FOR = 3 * 60_000;
const KEEP_FOR = 12 * 60 * 60_000;
const DEFAULT_RETRY = 60_000;
const DEFAULT_RATE_LIMIT_RETRY = 5 * 60_000;
const MAX_RETRY = 30 * 60_000;

function sourceKey(origin, sourceUrl, state) {
  const url = new URL('/api/_news-source/v1', origin);
  url.searchParams.set('source', sourceUrl);
  url.searchParams.set('state', state);
  return new Request(url);
}

async function readState(cache, key) {
  try {
    const response = await cache.match(key);
    return response ? await response.json() : null;
  } catch {
    return null;
  }
}

function storeState(cache, key, ctx, data, duration) {
  const write = Promise.resolve().then(() => {
    const response = Response.json(data, {
      headers: { 'Cache-Control': 'public, max-age=' + Math.ceil(duration / 1_000) }
    });
    return cache.put(key, response);
  }).catch(() => {});
  if (typeof ctx?.waitUntil === 'function') {
    try { ctx.waitUntil(write); return; }
    catch { /* Await the write directly when no execution context is active. */ }
  }
  return write;
}

function retryDelay(error, now) {
  if (error.status !== 429 && error.status !== 503) return DEFAULT_RETRY;
  const header = typeof error.retryAfter === 'string' ? error.retryAfter.trim() : '';
  let delay = error.status === 429 ? DEFAULT_RATE_LIMIT_RETRY : DEFAULT_RETRY;
  if (/^\d+$/.test(header)) {
    delay = Number(header) * 1_000;
  } else if (/^[A-Z]{3}, \d{2} [A-Z]{3} \d{4} \d{2}:\d{2}:\d{2} GMT$/i.test(header)) {
    const date = Date.parse(header);
    if (Number.isFinite(date)) delay = date - now;
  }
  return Math.min(MAX_RETRY, Math.max(1_000, delay));
}

function usableItems(snapshot, now) {
  if (!Array.isArray(snapshot?.items) || !Number.isFinite(snapshot.fetchedAt)) return null;
  const age = now - snapshot.fetchedAt;
  return age >= 0 && age < KEEP_FOR ? snapshot.items : null;
}

export function createNewsSourceLoader(origin, ctx, cache) {
  return async function loadSource(sourceUrl, fetchItems) {
    const itemsKey = cache && sourceKey(origin, sourceUrl, 'items');
    const snapshot = cache && await readState(cache, itemsKey);
    const now = Date.now();
    const items = usableItems(snapshot, now);
    if (items && now - snapshot.fetchedAt < FRESH_FOR) return {items};

    // Keep retry state separate so a failed refresh cannot replace newer items.
    const retryKey = cache && sourceKey(origin, sourceUrl, 'retry');
    const retry = cache && await readState(cache, retryKey);
    if (Number.isFinite(retry?.until) && retry.until > Date.now() && typeof retry.message === 'string') {
      const error = Object.assign(new Error(retry.message), {
        status: retry.status,
        retryAfter: retry.retryAfter
      });
      return {items: usableItems(snapshot, Date.now()) ?? [], error};
    }

    try {
      const updated = await fetchItems();
      if (cache) {
        await storeState(cache, itemsKey, ctx, {items: updated, fetchedAt: Date.now()}, KEEP_FOR);
      }
      return {items: updated};
    } catch (failure) {
      const error = failure instanceof Error ? failure : new Error(String(failure));
      const failedAt = Date.now();
      if (cache) {
        const delay = retryDelay(error, failedAt);
        await storeState(cache, retryKey, ctx, {
          message: error.message,
          status: error.status,
          retryAfter: error.retryAfter,
          until: failedAt + delay
        }, delay);
      }
      return {items: usableItems(snapshot, failedAt) ?? [], error};
    }
  };
}
