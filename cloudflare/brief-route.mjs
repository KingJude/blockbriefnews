import {extractArticle, summarizeArticle} from './brief-content.mjs';
import {fetchPublisherArticle, publisherUrl} from './brief-publisher.mjs';

const cacheSeconds = {article: 86400, feed: 600, unavailable: 180};
const methods = 'GET, HEAD, OPTIONS';

function reply(body, status = 200) {
  return Response.json(body, {status, headers: {'Allow': methods, 'Cache-Control': 'no-store'}});
}

function withBrowserCache(response) {
  const result = new Response(response.body, response);
  result.headers.set('Cache-Control', 'public, max-age=120');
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
  return feed.items.find(item => publisherUrl(item.link)?.url.href === url.href);
}

export async function loadBrief(request, ctx, loadNews, release, options = {}) {
  if (request.method === 'OPTIONS') return new Response(null, {status: 204, headers: {'Allow': methods}});
  if (!['GET', 'HEAD'].includes(request.method)) return reply({error: 'Method not allowed'}, 405);

  const route = new URL(request.url);
  const links = route.searchParams.getAll('u');
  const publisher = links.length === 1 && [...route.searchParams].length === 1 ? publisherUrl(links[0]) : null;
  if (!publisher) return reply({error: 'A supported publisher story link is required'}, 400);

  const target = new URL('/api/brief', route.origin);
  target.searchParams.set('u', publisher.url.href);
  target.searchParams.set('release', release);
  const key = new Request(target);
  const cache = options.cache ?? globalThis.caches?.default;
  const waitUntil = promise => ctx.waitUntil(promise);

  try {
    const cached = await cache?.match(key);
    if (cached) return withBrowserCache(cached);
  } catch { /* A cache error must not prevent reading a brief. */ }

  const original = {link: publisher.url.href, source: publisher.source, coverage: 'unavailable', summary: []};
  let story;
  try { story = await lookupStory(loadNews, publisher.url); }
  catch { return reply(original, 503); }

  // Only request known articles from the feed. A previously read brief can
  // still be served from the shared cache after it rolls out of the listing.
  if (!story) return reply(original, 404);

  let summary = story.articleSummary || [];
  if (!summary.length) {
    const published = await fetchPublisherArticle(publisher, {...options, cache, waitUntil}).catch(() => null);
    const article = published && extractArticle(published.html, published.url);
    if (article) summary = summarizeArticle(article.paragraphs, story.title, article.sections);
  }

  let coverage = 'article';
  if (!summary.length) {
    summary = excerpt(story.description);
    coverage = summary.length ? 'feed' : 'unavailable';
  }

  const body = {link: story.link, source: story.source, title: story.title,
    category: story.category, pubDate: story.pubDate, coverage, summary};
  const response = reply(body);
  if (cache) {
    const stored = new Response(response.clone().body, response);
    stored.headers.set('Cache-Control', `public, max-age=${cacheSeconds[coverage]}`);
    waitUntil(Promise.resolve().then(() => cache.put(key, stored)).catch(() => {}));
  }
  return withBrowserCache(response);
}
