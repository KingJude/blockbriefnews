const PUBLISHERS = [
  ['coindesk.com', 'CoinDesk', /^\/(?:[a-z-]+\/\d{4}\/\d{2}\/\d{2}|learn)\/[^/]+\/?$/],
  ['decrypt.co', 'Decrypt', /^\/(?:\d+|resources)\/[^/]+\/?$/],
  ['cointelegraph.com', 'Cointelegraph', /^\/(?:news|magazine|learn\/articles)\/[^/]+\/?$/],
  ['cnbc.com', 'CNBC', /^\/\d{4}\/\d{2}\/\d{2}\/[^/]+\.html$/],
  ['bitcoinmagazine.com', 'Bitcoin Magazine', /^\/[a-z-]+\/[^/]+\/?$/],
  ['u.today', 'U.Today', /^\/[^/]+-[^/]+\/?$/],
  ['coinbureau.com', 'Coin Bureau', /^\/[a-z-]+\/[^/]+\/?$/],
  ['sec.gov', 'SEC', /^\/(?:newsroom\/press-releases|news\/press-release)\/\d{4}-\d+[a-z]?(?:-[a-z0-9]+)*\/?$/i],
  ['coingape.com', 'CoinGape', /^\/(?:[a-z-]+\/)?[^/]+-[^/]+\/?$/]
];
const DOMAIN_RULES = new Map(PUBLISHERS.flatMap(([host, source, path]) =>
  [[host, {source, path}], ['www.' + host, {source, path}]]
));
const USER_AGENT = 'BlockBrief/1.1 (+https://blockbriefnews.com)';
const ARTICLE_BYTES = 2 * 1024 * 1024; // Match the article parser’s input limit.
const ROBOTS_BYTES = 512 * 1024;
const ROBOTS_TTL = 6 * 60 * 60;
const RETRY_DEFAULT_SECONDS = 60;
const RETRY_MAX_SECONDS = 6 * 60 * 60;
const MAX_REDIRECTS = 2;

function publisherOrigin(raw) {
  const value = raw instanceof URL ? raw.href : raw;
  if (typeof value !== 'string' || value.length > 2400 || /[\u0000-\u0020\u007f<>"\\]/.test(value)) return null;
  const hostname = value.match(/^https:\/\/([a-z0-9.-]+)(?=[/?#]|$)/i)?.[1].toLowerCase();
  const rule = DOMAIN_RULES.get(hostname);
  if (!rule) return null;
  return {url: new URL(value), rule};
}

export function publisherUrl(raw) {
  const publisher = publisherOrigin(raw);
  if (!publisher) return null;
  const {url, rule} = publisher;
  if (url.pathname.length > 900 || /%2f|%5c|%00/i.test(url.pathname)) return null;
  // Public article paths identify the story independently of referral and session parameters.
  url.search = '';
  url.hash = '';
  return {url, source: rule.source};
}

function fetchableArticleUrl(raw) {
  const publisher = publisherUrl(raw);
  if (!publisher || !DOMAIN_RULES.get(publisher.url.hostname).path.test(publisher.url.pathname)) return null;
  return publisher;
}

function robotsPath(value) {
  return value.replace(/%[a-f\d]{2}|[^\x21-\x7e]/giu, token => {
    if (!token.startsWith('%')) return encodeURIComponent(token);
    const character = String.fromCharCode(Number.parseInt(token.slice(1), 16));
    return /[\w.~-]/.test(character) ? character : token.toUpperCase();
  });
}

function pathMatches(path, pattern) {
  const endAnchored = pattern.endsWith('$');
  const parts = (endAnchored ? pattern.slice(0, -1) : pattern).split('*');
  const head = parts.shift();
  if (!path.startsWith(head)) return false;
  if (endAnchored && parts.length === 0) return path === head;

  let limit = path.length;
  if (endAnchored) {
    const tail = parts.pop();
    if (!path.endsWith(tail)) return false;
    limit -= tail.length;
  }
  let position = head.length;
  for (const part of parts) {
    const index = path.indexOf(part, position);
    if (index === -1 || index + part.length > limit) return false;
    position = index + part.length;
  }
  return position <= limit;
}

function robotsAllows(rules, pathname) {
  const groups = [];
  let group = {agents: [], paths: []};
  let sawDirective = false;
  for (const line of rules.split(/\r\n|\n|\r/)) {
    const directive = line.split('#', 1)[0].match(/^\s*([\w-]+)\s*:\s*(.*?)\s*$/);
    if (!directive) continue;
    const [, key, value] = directive;
    const name = key.toLowerCase();
    if (name === 'user-agent') {
      if (sawDirective) {
        groups.push(group);
        group = {agents: [], paths: []};
        sawDirective = false;
      }
      group.agents.push(value.toLowerCase());
    } else if (group.agents.length && (name === 'allow' || name === 'disallow')) {
      sawDirective = true;
      if (value.startsWith('/') && value.length <= 1024) {
        group.paths.push({pattern: robotsPath(value), allowed: name === 'allow'});
      }
    }
  }
  groups.push(group);
  const specific = groups.filter(entry => entry.agents.includes('blockbrief'));
  const applicable = specific.length ? specific : groups.filter(entry => entry.agents.includes('*'));
  const path = robotsPath(pathname);
  let best = {length: -1, allowed: true};
  for (const {pattern, allowed} of applicable.flatMap(entry => entry.paths)) {
    const length = pattern.replace(/\*|\$$/g, '').length;
    if ((length > best.length || (length === best.length && allowed)) && pathMatches(path, pattern)) {
      best = {length, allowed};
    }
  }
  return best.allowed;
}

async function readText(response, limit) {
  if (!response.body || Number(response.headers.get('Content-Length')) > limit) {
    await response.body?.cancel().catch(() => {});
    return null;
  }
  const decoder = new TextDecoder();
  const reader = response.body.getReader();
  const decoded = [];
  let bytes = 0;
  try {
    while (true) {
      const {done, value} = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > limit) return null;
      decoded.push(decoder.decode(value, {stream: true}));
    }
    decoded.push(decoder.decode());
    return decoded.join('');
  } finally {
    await reader.cancel().catch(() => {});
  }
}

function retrySeconds(response, now) {
  const value = response.headers.get('Retry-After')?.trim();
  if (response.status !== 429 && (response.status !== 503 || !value)) return 0;
  const delay = /^\d+$/.test(value || '') ? Number(value) : Math.ceil((Date.parse(value) - now) / 1000);
  if (!Number.isFinite(delay)) return RETRY_DEFAULT_SECONDS;
  return Math.max(0, Math.min(delay, RETRY_MAX_SECONDS));
}

async function publisherFetch(url, accept, {fetcher, signal, cache, waitUntil, retryKey}) {
  const response = await fetcher(url.href, {
    method: 'GET',
    redirect: 'manual',
    signal,
    headers: {'User-Agent': USER_AGENT, Accept: accept}
  });
  if (cache && waitUntil) {
    const now = Date.now();
    const seconds = retrySeconds(response, now);
    if (seconds) {
      const marker = new Response(null, {headers: {
        'Cache-Control': 'public, max-age=' + seconds,
        'X-Publisher-Retry-Until': String(now + seconds * 1000)
      }});
      waitUntil(Promise.resolve().then(() => cache.put(retryKey, marker)).catch(() => {}));
    }
  }
  return response;
}

function isRedirect(response) {
  return [301, 302, 303, 307, 308].includes(response.status);
}

function redirectTarget(location, url) {
  if (!location) return null;
  try { return new URL(location, url); }
  catch { return null; }
}

async function fetchRobots(initial, source, options) {
  let url = new URL('/robots.txt', initial);
  for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
    const response = await publisherFetch(url, 'text/plain', options);
    if (isRedirect(response)) {
      await response.body?.cancel().catch(() => {});
      const target = publisherOrigin(redirectTarget(response.headers.get('Location'), url));
      if (!target || target.rule.source !== source || target.url.pathname !== '/robots.txt' || target.url.search) return null;
      url = target.url;
      continue;
    }
    if ([404, 410].includes(response.status)) {
      await response.body?.cancel().catch(() => {});
      return '';
    }
    if (!response.ok || !/^text\/plain(?:;|$)/i.test(response.headers.get('Content-Type') || '')) {
      await response.body?.cancel().catch(() => {});
      return null;
    }
    return readText(response, ROBOTS_BYTES);
  }
  return null;
}

async function loadRobots(publisher, options) {
  const {cache, waitUntil} = options;
  const key = new Request('https://blockbriefnews.com/api/brief-robots/' + publisher.url.hostname);
  if (cache) {
    const cached = await cache.match(key).catch(() => null);
    if (cached) return cached.text();
  }
  const rules = await fetchRobots(publisher.url, publisher.source, options);
  if (cache && waitUntil && rules !== null) {
    const response = new Response(rules, {headers: {'Cache-Control': 'public, max-age=' + ROBOTS_TTL}});
    waitUntil(cache.put(key, response).catch(() => {}));
  }
  return rules;
}

export async function fetchPublisherArticle(publisher, {fetch: fetcher = globalThis.fetch, cache, waitUntil, timeoutMs = 10000} = {}) {
  let current = fetchableArticleUrl(publisher?.url);
  if (!current) return null;
  const signal = AbortSignal.timeout(timeoutMs);
  const publisherHost = current.url.hostname.replace(/^www\./, '');
  const retryKey = new Request('https://blockbriefnews.com/api/brief-retry/' + publisherHost);
  const options = {fetcher, signal, cache, waitUntil, retryKey};
  const rulesByOrigin = new Map();
  try {
    const cooldown = await cache?.match(retryKey).catch(() => null);
    if (Number(cooldown?.headers.get('X-Publisher-Retry-Until')) > Date.now()) return null;
    for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
      const {source, url} = current;
      if (!rulesByOrigin.has(url.origin)) {
        rulesByOrigin.set(url.origin, await loadRobots(current, options));
      }
      const rules = rulesByOrigin.get(url.origin);
      if (rules === null || !robotsAllows(rules, url.pathname)) return null;
      const response = await publisherFetch(url, 'text/html, application/xhtml+xml', options);
      if (isRedirect(response)) {
        await response.body?.cancel().catch(() => {});
        const target = fetchableArticleUrl(redirectTarget(response.headers.get('Location'), url));
        if (!target || target.source !== source || target.url.href === url.href) return null;
        current = target;
        continue;
      }
      const type = response.headers.get('Content-Type') || '';
      const robots = response.headers.get('X-Robots-Tag') || '';
      const snippetsLimited = /\b(?:nosnippet|noai)\b/i.test(robots) ||
        [...robots.matchAll(/\bmax-snippet:\s*(\d+)/gi)].some(match => Number(match[1]) < 1000);
      if (!response.ok || !/^(?:text\/html|application\/xhtml\+xml)(?:;|$)/i.test(type) || snippetsLimited) {
        await response.body?.cancel().catch(() => {});
        return null;
      }
      const html = await readText(response, ARTICLE_BYTES);
      return html ? {html, url} : null;
    }
  } catch {
    return null;
  }
  return null;
}
