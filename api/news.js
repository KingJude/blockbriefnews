const FEEDS = [
  { name: "CoinDesk", url: "https://www.coindesk.com/arc/outboundfeeds/rss/", weight: 5 },
  { name: "Decrypt", url: "https://decrypt.co/feed", weight: 3 },
  { name: "Cointelegraph", url: "https://cointelegraph.com/rss", weight: 3 },
  { name: "CNBC", url: "https://search.cnbc.com/rs/search/combinedcms/view.xml?partnerId=wrss01&id=10000664", weight: 5, cryptoOnly: true },
  { name: "Bitcoin Magazine", url: "https://bitcoinmagazine.com/feed", weight: 3 },
  { name: "U.Today", url: "https://u.today/rss", weight: 3 },
  { name: "Coin Bureau", url: "https://coinbureau.com/explore", weight: 3, format: "coinbureau" },
  { name: "SEC", url: "https://www.sec.gov/news/pressreleases.rss", weight: 6, cryptoOnly: true }
];
const TOPICS = new Set(['bitcoin', 'ethereum', 'solana', 'markets', 'regulation']);
const HOME_LIMIT = 36;
const TOPIC_LIMIT = 24;

function decodeCodePoint(text, base) {
  const code = Number.parseInt(text, base);
  return code > 0 && code <= 0x10ffff && !(code >= 0xd800 && code <= 0xdfff) ? String.fromCodePoint(code) : ' ';
}

function decodeEntities(value = "") {
  return value.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/gi, "$1").replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'").replace(/&#(\d+);/g, (_, n) => decodeCodePoint(n, 10)).replace(/&#x([0-9a-f]+);/gi, (_, n) => decodeCodePoint(n, 16));
}
function stripHtml(value = "") { return decodeEntities(value).replace(/<script[\s\S]*?<\/script>/gi," ").replace(/<style[\s\S]*?<\/style>/gi," ").replace(/<[^>]+>/g," ").replace(/\s+/g," ").trim(); }
function tagValue(block, tags) {
  for (const tag of tags) {
    const match = block.match(new RegExp(`<${tag}(?:\\s[^>]*)?>([\\s\\S]*?)<\\/${tag}>`, 'i'));
    const value = match && decodeEntities(match[1]).trim();
    if (value) return value;
  }
  return '';
}
function articleUrl(value) {
  if (typeof value !== 'string' || /[\u0000-\u0020"<>]/.test(value)) return '';
  try { const url = new URL(value); return /^https?:$/.test(url.protocol) && !url.username && !url.password ? url.href : ''; } catch { return ''; }
}
function atomLink(block) {
  for (const match of block.matchAll(/<link\b([^>]+)>/gi)) {
    const attrs = match[1], rel = attrs.match(/\brel=["']([^"']+)["']/i)?.[1];
    if (rel && rel !== 'alternate') continue;
    const href = attrs.match(/\bhref=["']([^"']+)["']/i)?.[1];
    if (href) return decodeEntities(href).trim();
  }
  return '';
}
function bitcoinMagazineSummary(description, title, link) {
  const paragraphs = [...description.matchAll(/<p\b[^>]*>([\s\S]*?)<\/p>/gi)];
  if (paragraphs.length < 3) return description;
  const first = paragraphs[0], last = paragraphs.at(-1);
  const prefix = description.slice(0, first.index);
  const videoPrefix = /^https:\/\/bitcoinmagazine\.com\/videos\//.test(link) &&
    /^<div\b[^>]*\bclass=["']rss-video-container["'][^>]*>[\s\S]*?<\/div>\s*<hr\b[^>]*\/?\s*>\s*$/i.test(prefix);
  if ((prefix && !videoPrefix) || last.index + last[0].length !== description.length) return description;

  const headerLinks = [...first[1].matchAll(/<a\b[^>]*\bhref=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi)];
  const publisher = 'Bitcoin Magazine';
  if (headerLinks.length !== 2 ||
      articleUrl(headerLinks[0][1]) !== 'https://bitcoinmagazine.com/' ||
      stripHtml(headerLinks[0][2]) !== publisher ||
      articleUrl(headerLinks[1][1]) !== link ||
      stripHtml(headerLinks[1][2]) !== title ||
      stripHtml(first[1]) !== `${publisher} ${title}`) return description;

  const footer = stripHtml(last[1]);
  if (!footer.startsWith(`This post ${title} first appeared on ${publisher} and is written by `)) return description;

  const summary = description.slice(first.index + first[0].length, last.index);
  return stripHtml(summary) ? summary : description;
}
function parseFeed(xml, feed, summarizeFeedArticle) {
  const rss = xml.match(/<item\b[\s\S]*?<\/item>/gi) || [], atom = xml.match(/<entry\b[\s\S]*?<\/entry>/gi) || [];
  const items = [];
  for (const block of (rss.length ? rss : atom).slice(0, 50)) {
    const title = stripHtml(tagValue(block, ['title'])).slice(0, 500);
    const link = articleUrl(rss.length ? tagValue(block, ['link', 'guid']) : atomLink(block));
    const rawDescription = tagValue(block, ['description','content:encoded','content','summary']);
    const description = stripHtml(feed.name === 'Bitcoin Magazine' && title && link
      ? bitcoinMagazineSummary(rawDescription, title, link)
      : rawDescription).slice(0, 1000);
    const timestamp = Date.parse(stripHtml(tagValue(block, ['pubDate','dc:date','published','updated'])));
    // Undated or malformed stories must never be promoted as newly published.
    if (!title || !link || !Number.isFinite(timestamp) || timestamp > Date.now() + 300000) continue;
    const item = {source:feed.name,sourceWeight:feed.weight||0,title,description,link,pubDate:new Date(timestamp).toISOString()};
    if (summarizeFeedArticle) {
      const body = tagValue(block, [rss.length ? 'content:encoded' : 'content']);
      if (body && body.length <= 100000) {
        Object.assign(item, summarizeFeedArticle(body, title, link));
      }
    }
    items.push(item);
  }
  return items;
}

 // Coin Bureau no longer publishes its old RSS feed. Read only the public
 // article-card titles, summaries and publication dates from its Explore page.
function parseCoinBureau(html, feed) {
  const items = [], seen = new Set();
  for (const match of html.matchAll(/<a\b[^>]*href=["'](\/[^"'?#]+\/[^"'?#]+)["'][^>]*>([\s\S]*?)<\/a>/gi)) {
    const [, path, card] = match;
    const title = stripHtml(tagValue(card, ["h3"]));
    const paragraphs = [...card.matchAll(/<p\b[^>]*>([\s\S]*?)<\/p>/gi)].map(m => stripHtml(m[1]));
    const date = paragraphs.find(p => /^(January|February|March|April|May|June|July|August|September|October|November|December) \d{1,2}(?:st|nd|rd|th)?, \d{4}$/.test(p));
    const timestamp = date ? Date.parse(date.replace(/(\d)(st|nd|rd|th)/, "$1") + " 00:00:00 UTC") : NaN;
    if (!title || !Number.isFinite(timestamp) || timestamp > Date.now() + 300000 || seen.has(path)) continue;
    seen.add(path);
    items.push({ source: feed.name, sourceWeight: feed.weight || 0, title,
      description: paragraphs.filter(p => p !== date).join(" ").slice(0, 500),
      link: new URL(path, "https://coinbureau.com").href, pubDate: new Date(timestamp).toISOString() });
  }
  if (!items.length) throw new Error("Coin Bureau article listing unavailable");
  return items.slice(0, 25);
}

// Tax-policy phrases belong in Regulation; a token's transfer tax alone does not.
const TAX_POLICY_RE=/\btax(?:ation)?[\s-]+(?:rules?|laws?|regulations?|guidance|polic(?:y|ies)|legislation|reforms?|proposals?)\b/;
function namedCategory(text) {
  const value=String(text||'').toLowerCase();
  if(/\bsolana\b|\bsol\b/.test(value))return"solana";
  if(/\bethereum\b|\beth\b/.test(value))return"ethereum";
  if(/\bbitcoin\b|\bbtc\b/.test(value))return"bitcoin";
  if(/\bsec\b|\bcftc\b|regulat|policy|congress|senate|court|\blaws?\b|\bbills?\b|\betfs?\b|legislat|enforcement/.test(value)||TAX_POLICY_RE.test(value))return"regulation";
  return"";
}
function categoryFor(title,description){
  const headline=String(title||'').toLowerCase();
  return namedCategory(headline) || (/market|price|exchange|trading|rally|selloff|liquidat/.test(headline)?"markets":"") || namedCategory(description) || "markets";
}
const CRYPTO_RE=/bitcoin|\bbtc\b|ethereum|\beth\b|solana|\bsol\b|crypto|digital asset|blockchain|stablecoin|tokeni[sz]|\bdefi\b|\bdecentrali[sz]ed finance\b|web3|coinbase|binance|kraken/;
function categoriesFor(title, description) {
  const text = `${title} ${description}`.toLowerCase(), categories = new Set([categoryFor(title, description)]);
  if (/\bbitcoin\b|\bbtc\b/.test(text)) categories.add('bitcoin');
  if (/\bethereum\b|\beth\b/.test(text)) categories.add('ethereum');
  if (/\bsolana\b|\bsol\b/.test(text)) categories.add('solana');
  if (/\bsec\b|\bcftc\b|regulat|policy|congress|senate|court|\blaws?\b|\bbills?\b|legislat|enforcement/.test(text)||TAX_POLICY_RE.test(text)) categories.add('regulation');
  if (/market|price|\betf\b|exchange|trading|rally|selloff|liquidat/.test(text)) categories.add('markets');
  return [...categories];
}
function normalizeTitle(s=""){ return s.toLowerCase().replace(/[^a-z0-9 ]/g," ").replace(/\b(the|a|an|to|of|for|and|in|on|as|with|at|by|from)\b/g," ").replace(/\s+/g," ").trim(); }
function headlineKey(title) {
  const normalized = normalizeTitle(title);
  return {normalized, words: new Set(normalized.split(' ').filter(word => word.length > 2))};
}
function similarity(left, right, minimum = 0) {
  const a = typeof left === 'string' ? headlineKey(left) : left;
  const b = typeof right === 'string' ? headlineKey(right) : right;
  if (a.normalized && a.normalized === b.normalized) return 1;
  const smaller = Math.min(a.words.size, b.words.size);
  const larger = Math.max(a.words.size, b.words.size);
  // Even a perfect subset cannot exceed this Jaccard score.
  if (smaller < 4 || smaller / larger < minimum) return 0;
  let common = 0;
  for (const word of a.words) if (b.words.has(word)) common++;
  return common / (smaller + larger - common);
}
function distinctStories(sorted) {
  const threshold = 0.82;
  const unique = [], links = new Set(), headlines = [];
  for (const item of sorted) {
    if (links.has(item.link)) continue;
    const key = headlineKey(item.title);
    if (headlines.some(previous => similarity(previous, key, threshold) >= threshold)) continue;
    // Only accepted stories may suppress later candidates.
    links.add(item.link);
    headlines.push(key);
    unique.push(item);
  }
  return unique;
}
function importance(item){ const t=`${item.title} ${item.description}`.toLowerCase(); let s=item.sourceWeight||0; const rules=[[/hack|exploit|breach|stolen|attack|rollback|outage|bankrupt|insolven|fraud/,8],[/\bsec\b|\bcftc\b|regulat|\blaws?\b|legislat|court|congress|senate|government|enforcement/,7],[/\betfs?\b|federal reserve|fed |interest rate|inflation|treasury/,6],[/bitcoin|ethereum|solana/,4],[/binance|coinbase|kraken|tether|circle|stablecoin/,4],[/billion|million|record|surge|plunge|rally|selloff|liquidat/,3]]; for(const [r,n] of rules)if(r.test(t))s+=n; const age=(Date.now()-new Date(item.pubDate).getTime())/36e5; if(Number.isFinite(age))s+=Math.max(0,6-Math.min(age,24)/4); return s; }
const MAX_FEED_BYTES = 4 * 1024 * 1024;
async function readFeedBody(response) {
  if (Number(response.headers.get('Content-Length')) > MAX_FEED_BYTES) {
    await response.body?.cancel().catch(() => {});
    throw new Error('Feed too large');
  }
  if (!response.body) throw new Error('Empty feed');
  const reader = response.body.getReader(), chunks = [];
  let bytes = 0;
  try {
    while (true) {
      const {done, value} = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > MAX_FEED_BYTES) throw new Error('Feed too large');
      chunks.push(Buffer.from(value));
    }
  } finally { await reader.cancel().catch(() => {}); }
  return Buffer.concat(chunks).toString('utf8');
}
async function fetchFeed(feed, summarizeFeedArticle) {
  const response = await fetch(feed.url, {signal: AbortSignal.timeout(8000), headers: {
    'User-Agent': 'BlockBrief/1.1 (+https://blockbriefnews.com)',
    'Accept': 'application/rss+xml, application/atom+xml, application/xml, text/xml, */*'
  }});
  if (!response.ok) {
    await response.body?.cancel().catch(() => {});
    const error = new Error(`${feed.name} returned ${response.status}`);
    error.status = response.status;
    error.retryAfter = response.headers.get('Retry-After');
    throw error;
  }
  const body = await readFeedBody(response);
  const items = feed.format === 'coinbureau' ? parseCoinBureau(body, feed) : parseFeed(body, feed, summarizeFeedArticle);
  if (!items.length) throw new Error(`${feed.name} returned no readable articles`);
  return feed.cryptoOnly ? items.filter(item => CRYPTO_RE.test(`${item.title} ${item.description}`.toLowerCase())) : items;
}
function topicItems(items, topic) {
  return topic ? items.filter(story => story.categories.includes(topic)).slice(0, TOPIC_LIMIT) : items.slice(0, HOME_LIMIT);
}
function storyInventory(ranked) {
  const included = new Set(topicItems(ranked));
  for (const topic of TOPICS) for (const story of topicItems(ranked, topic)) included.add(story);
  return ranked.filter(story => included.has(story));
}
async function handler(req, res, {summarizeFeedArticle, inventory = false,
  loadSource = async (_url, read) => ({items: await read()})} = {}) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Allow', 'GET, HEAD, OPTIONS');
  if (req.method === 'OPTIONS') return res.status(204).end();
  if (!['GET','HEAD'].includes(req.method)) { res.setHeader('Cache-Control','no-store'); return res.status(405).json({error:'Method not allowed'}); }
  const topic = req.query?.topic ?? '';
  if (topic !== '' && !TOPICS.has(topic)) { res.setHeader('Cache-Control','no-store'); return res.status(400).json({error:'Unsupported news topic'}); }
  const settled = await Promise.allSettled(FEEDS.map(feed => loadSource(feed.url, () => fetchFeed(feed, summarizeFeedArticle))));
  const merged = [], errors = [];
  settled.forEach((result, index) => {
    if (result.status === 'fulfilled') merged.push(...result.value.items);
    const error = result.status === 'fulfilled' ? result.value.error : result.reason;
    if (error) errors.push(`${FEEDS[index].name}: ${error.message || error}`);
  });
  merged.sort((a,b) => Date.parse(b.pubDate)-Date.parse(a.pubDate));
  const unique = distinctStories(merged);
  const ranked = unique.map(x => ({...x,category:categoryFor(x.title,x.description),categories:categoriesFor(x.title,x.description),score:importance(x)}))
    .sort((a,b) => Date.parse(b.pubDate)-Date.parse(a.pubDate) || b.score-a.score);
  const items = (inventory ? storyInventory(ranked) : topicItems(ranked, topic)).map(({sourceWeight,...story}) => story);
  const available = ranked.length > 0;
  res.setHeader('Cache-Control',available ? 's-maxage=180, stale-while-revalidate=600' : 'no-store');
  if(req.method === 'HEAD') return res.status(available ? 200 : 502).end();
  return res.status(available ? 200 : 502).json({ok:available,updatedAt:new Date().toISOString(),count:items.length,items,errors});
}
module.exports = handler;
module.exports.validTopic = topic => TOPICS.has(topic);
module.exports.topicItems = topicItems;
