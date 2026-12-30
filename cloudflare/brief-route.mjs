import {createHash} from 'node:crypto';
import {extractArticle, isBitcoinMagazineVideo, normalizeVideoStory, summarizeArticle, videoPreview} from './brief-content.mjs';
import {fetchPublisherArticle, publisherUrl} from './brief-publisher.mjs';

const cacheSeconds = {article: 86400, 'video-preview': 180, feed: 180, unavailable: 90};
const recheckMs = 180_000;
const methods = 'GET, HEAD, OPTIONS';
const pendingBriefs = new Map();

function reply(body, status = 200) {
  return Response.json(body, {status, headers: {'Allow': methods, 'Cache-Control': 'no-store'}});
}

async function withBrowserCache(response, publisher) {
  let result = new Response(response.body, response);
  if (publisher && isBitcoinMagazineVideo(publisher.url.href)) {
    const brief = await result.json();
    const summary = videoPreview(brief.summary, brief.title);
    result = Response.json({...brief, coverage: summary.length ? 'video-preview' : 'unavailable', summary}, response);
  }
  const expires = Number(result.headers.get('X-Brief-Expires'));
  const seconds = expires ? Math.max(0, Math.floor((expires - Date.now()) / 1000)) : 60;
  result.headers.set('Cache-Control', 'public, max-age=' + Math.min(60, seconds));
  for (const header of ['X-Brief-Revision', 'X-Brief-Recheck', 'X-Brief-Expires']) result.headers.delete(header);
  return result;
}

function excerpt(description) {
  const text = description?.trim() || '';
  if (!text) return [];
  if (text.length <= 450) return [text];
  return [text.slice(0, 450).replace(/\s+\S*$/, '') + '…'];
}

async function lookupStory(loadNews, url) {
  const response = await loadNews();
  if (!response.ok) throw new Error('News feed unavailable');
  const feed = await response.json();
  const story = feed.items.find(item => publisherUrl(item.link)?.url.href === url.href);
  return {story, updatedAt: Date.parse(feed.updatedAt)};
}

function revisionFor(story) {
  const fields = [story.link, story.title, story.pubDate, story.description, story.category, story.articleSummary];
  if (isBitcoinMagazineVideo(story.link)) fields.push(story.videoPreview ?? null);
  return createHash('sha256').update(JSON.stringify(fields)).digest('hex');
}

function matchesArticle(story, requested, delivered, headline) {
  const path = url => url.pathname.replace(/\/+$/, '');
  if (path(requested) === path(delivered)) return true;
  const normalize = title => title.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
  const feedTitle = normalize(story.title);
  const pageTitle = normalize(headline);
  if (!feedTitle || !pageTitle) return false;
  if (feedTitle === pageTitle) return true;
  const terms = new Set(feedTitle.split(' ').filter(word => word.length > 2));
  const pageTerms = new Set(pageTitle.split(' ').filter(word => word.length > 2));
  const common = [...terms].filter(word => pageTerms.has(word)).length;
  return common >= 4 && common / (terms.size + pageTerms.size - common) >= 0.7;
}

function storeBrief(cache, key, ctx, body, revision) {
  const now = Date.now();
  const lifetime = cacheSeconds[body.coverage];
  const response = reply(body);
  response.headers.set('Cache-Control', 'public, max-age=' + lifetime);
  response.headers.set('X-Brief-Revision', revision);
  response.headers.set('X-Brief-Recheck', String(now + Math.min(lifetime * 1000, recheckMs)));
  response.headers.set('X-Brief-Expires', String(now + lifetime * 1000));
  ctx.waitUntil(Promise.resolve().then(() => cache.put(key, response)).catch(() => {}));
}

function recordUnchanged(cache, key, ctx, cached, updatedAt) {
  const now = Date.now();
  const expires = Number(cached.headers.get('X-Brief-Expires'));
  const remaining = Math.floor((expires - now) / 1000);
  // A stale inventory may have started a background refresh. Never postpone
  // the next check beyond that inventory's freshness or the original expiry.
  const next = Math.min(expires, updatedAt + recheckMs);
  if (!Number.isFinite(updatedAt) || updatedAt > now || next <= now || remaining < 1) return;
  const headers = new Headers(cached.headers);
  headers.delete('Age');
  headers.delete('Date');
  headers.set('Cache-Control', 'public, max-age=' + remaining);
  headers.set('X-Brief-Recheck', String(next));
  const stored = new Response(cached.clone().body, {headers});
  ctx.waitUntil(Promise.resolve().then(() => cache.put(key, stored)).catch(() => {}));
}

async function publisherSummary(story, publisher, options) {
  try {
    const published = await fetchPublisherArticle(publisher, options);
    const article = published && extractArticle(published.html, published.url);
    if (!article || !matchesArticle(story, publisher.url, published.url, article.title)) return [];
    return isBitcoinMagazineVideo(publisher.url.href) ? videoPreview(article.paragraphs, story.title)
      : summarizeArticle(article.paragraphs, story.title, article.sections);
  } catch {
    return [];
  }
}

async function resolveBrief(story, publisher, options) {
  if (isBitcoinMagazineVideo(publisher.url.href)) {
    const preview = normalizeVideoStory(story).videoPreview || await publisherSummary(story, publisher, options);
    const summary = preview.length ? preview : videoPreview(excerpt(story.description), story.title);
    return {link: story.link, source: story.source, title: story.title, category: story.category,
      pubDate: story.pubDate, coverage: summary.length ? 'video-preview' : 'unavailable', summary};
  }
  let summary = story.articleSummary?.length ? story.articleSummary : await publisherSummary(story, publisher, options);
  let coverage = 'article';
  if (!summary.length) {
    summary = excerpt(story.description);
    coverage = summary.length ? 'feed' : 'unavailable';
  }
  return {link: story.link, source: story.source, title: story.title,
    category: story.category, pubDate: story.pubDate, coverage, summary};
}

export async function loadBrief(request, ctx, loadNews, options = {}) {
  if (request.method === 'OPTIONS') return new Response(null, {status: 204, headers: {'Allow': methods}});
  if (!['GET', 'HEAD'].includes(request.method)) return reply({error: 'Method not allowed'}, 405);

  const route = new URL(request.url);
  const links = route.searchParams.getAll('u');
  const publisher = links.length === 1 && [...route.searchParams].length === 1 ? publisherUrl(links[0]) : null;
  if (!publisher) return reply({error: 'A supported publisher story link is required'}, 400);

  const target = new URL('/api/_brief/v2', route.origin);
  target.searchParams.set('u', publisher.url.href);
  const key = new Request(target);
  const cache = options.cache ?? globalThis.caches?.default;
  const waitUntil = promise => ctx.waitUntil(promise);

  let cached;
  try {
    const stored = await cache?.match(key);
    if (stored && Number(stored.headers.get('X-Brief-Expires')) > Date.now()) cached = stored;
    if (cached && Number(cached.headers.get('X-Brief-Recheck')) > Date.now()) return await withBrowserCache(cached, publisher);
  } catch { cached = undefined; }

  const original = {link: publisher.url.href, source: publisher.source, coverage: 'unavailable', summary: []};
  let inventory;
  try { inventory = await lookupStory(loadNews, publisher.url); }
  catch { /* A previously read brief can still be served until it expires. */ }
  if (cached && Number(cached.headers.get('X-Brief-Expires')) <= Date.now()) cached = undefined;
  if (!inventory) return cached ? withBrowserCache(cached, publisher) : reply(original, 503);
  const {story, updatedAt} = inventory;

  // Fetch publisher text only for known articles. Keep previously read briefs
  // reachable from cache once they roll off the live pages.
  if (!story) return cached ? withBrowserCache(cached, publisher) : reply(original, 404);
  if (request.method === 'HEAD') return reply(null);

  const revision = revisionFor(story);
  if (cached && cached.headers.get('X-Brief-Revision') === revision) {
    recordUnchanged(cache, key, ctx, cached, updatedAt);
    return withBrowserCache(cached, publisher);
  }

  // The shared promise resolves to a plain summary, with I/O and cache writes
  // performed in the first request's context.
  const pendingKey = key.url + '#' + revision;
  if (!pendingBriefs.has(pendingKey)) {
    const pending = resolveBrief(story, publisher, {...options, cache, waitUntil}).then(body => {
      if (cache) storeBrief(cache, key, ctx, body, revision);
      return body;
    });
    pendingBriefs.set(pendingKey, pending);
    pending.finally(() => pendingBriefs.delete(pendingKey)).catch(() => {});
  }
  return withBrowserCache(reply(await pendingBriefs.get(pendingKey)));
}
