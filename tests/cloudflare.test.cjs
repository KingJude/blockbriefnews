const {test} = require('node:test');
const assert = require('node:assert/strict');
const {createHash} = require('node:crypto');
const {pathToFileURL} = require('node:url');
const path = require('node:path');
const fs = require('node:fs');
require('node:child_process').execFileSync(process.execPath, [path.resolve(__dirname,'../cloudflare/build.cjs')]);
const releaseDirectory = path.resolve(__dirname, '../.cloudflare');
const {main_module: entryModule} = require(path.join(releaseDirectory, 'metadata.json'));
const modulePromise = import(pathToFileURL(path.join(releaseDirectory, entryModule)));

test('Cloudflare migration preserves redirects, methods, headers, assets and failure behavior', async t => {
  const {default:worker} = await modulePromise;
  const calls=[];
  const env={ASSETS:{fetch:async req=>{calls.push(req.url);return new Response('asset',{headers:{'Content-Type':'text/html'}})}}};
  const ctx={waitUntil(){}};
  const get=(pathname,options)=>worker.fetch(new Request('https://blockbriefnews.com'+pathname,options),env,ctx);
  for(const pathname of ['/home.html','/future-home.html','/home-logo.html','/index.html']) {
    const response=await get(pathname+'?language=en');
    assert.equal(response.status,308);assert.equal(response.headers.get('Location'),'https://blockbriefnews.com/?language=en');
  }
  const www=await worker.fetch(new Request('https://www.blockbriefnews.com/bitcoin/?x=1'),env,ctx);
  assert.equal(www.headers.get('Location'),'https://blockbriefnews.com/bitcoin/?x=1');
  const http=await worker.fetch(new Request('http://blockbriefnews.com/bitcoin/?x=1'),env,ctx);
  assert.equal(http.headers.get('Location'),'https://blockbriefnews.com/bitcoin/?x=1');
  for(const endpoint of ['/api/news','/api/brief','/api/crypto-ticker?source=jupiter','/api/fried','/feed.xml']) {
    const response=await get(endpoint,{method:'POST'});
    assert.equal(response.status,405);assert.equal(response.headers.get('Cache-Control'),'no-store');
  }
  for(const endpoint of ['/api/crypto-ticker?source=jupiter&source=coinmarketcap','/feed.xml?topic=bitcoin&topic=ethereum','/feed.xml?topic=__proto__']) {
    assert.equal((await get(endpoint)).status,400);
  }
  const asset=await get('/bitcoin/');
  assert.equal(await asset.text(),'asset');
  assert.equal(asset.headers.get('X-Content-Type-Options'),'nosniff');
  assert.equal(asset.headers.get('Strict-Transport-Security'),'max-age=63072000');
  assert.match(asset.headers.get('Content-Security-Policy'),/script-src-attr 'none'/);
  assert.equal(asset.headers.get('X-BlockBrief-Host'),'cloudflare');
  assert.equal((await get('/bitcoin/',{method:'HEAD'})).body,null);
  assert.equal((await get('/api/not-real')).status,404);
  const preview=await worker.fetch(new Request('https://preview.workers.dev/'),env,ctx);
  assert.equal(preview.headers.get('X-Robots-Tag'),'noindex, nofollow');
  assert.equal(asset.headers.has('X-Robots-Tag'),false);
});

test('News and RSS use the Worker cache without calls to the old website', async t => {
  const {default:worker} = await modulePromise;
  const cache=new Map(),upstreams=[],tasks=[];
  const originalFetch=global.fetch,originalCaches=global.caches;
  global.caches={default:{match:async r=>cache.get(r.url)?.clone(),put:async(r,v)=>{cache.set(r.url,v.clone())}}};
  global.fetch=async url=>{
    upstreams.push(String(url));
    assert.ok(!String(url).includes('blockbriefnews.com'));
    return new Response(`<rss><channel><item><title>Bitcoin network update</title><link>https://www.coindesk.com/test</link><description>Bitcoin network infrastructure.</description><pubDate>${new Date().toUTCString()}</pubDate></item></channel></rss>`);
  };
  try {
    const ctx={waitUntil(p){tasks.push(p)}};
    const run=p=>worker.fetch(new Request('https://blockbriefnews.com'+p),{},ctx);
    const first=await run('/api/news?nocache=one');
    assert.equal(first.status,200); assert.ok((await first.json()).count>0);
    await Promise.all(tasks);
    const key = [...cache.keys()].find(url => new URL(url).pathname === '/api/news');
    assert.ok(key);
    assert.equal(upstreams.length,8);
    const rss=await run('/feed.xml?topic=bitcoin');
    assert.equal(rss.status,200);assert.match(await rss.text(),/<rss version="2.0"/);
    await run('/api/news?nocache=two');assert.equal(upstreams.length,8);
    const stale=cache.get(key);stale.headers.set('X-News-Fresh-Until',String(Date.now()-1));
    global.fetch=async()=>{throw new Error('unavailable')};
    assert.equal((await run('/api/news')).status,200);await Promise.all(tasks);
    assert.equal(cache.get(key).status,200);
    cache.clear();assert.equal((await run('/api/news')).status,502);assert.ok(!cache.has(key));
    assert.equal((await run('/feed.xml')).status,503);assert.ok(!cache.has(key));
  } finally {global.fetch=originalFetch;global.caches=originalCaches;}
});

test('Category news, RSS and briefs see stories beyond the homepage window', async () => {
  const {default:worker} = await modulePromise;
  const origin = 'https://blockbriefnews.com';
  const date = minutesAgo => new Date(Date.now() - minutesAgo * 60000).toUTCString();
  const item = (title, slug, age, description = 'Recent exchange market update.') =>
    `<item><title>${title}</title><link>https://u.today/${slug}</link><description>${description}</description><pubDate>${date(age)}</pubDate></item>`;
  const extra = [
    ['bitcoin', 'Bitcoin mining in Nairobi'], ['ethereum', 'Ethereum network telemetry improves'],
    ['solana', 'Solana wallet reaches milestone'], ['regulation', 'SEC issues new stablecoin guidance']
  ];
  const home = Array.from({length: 36}, (_, index) => item('Market brief ' + index, 'market-brief-' + index, index + 1));
  const older = extra.map(([topic, title], index) => item(title, 'stories-' + topic, 60 + index));
  const cache = new Map(), tasks = [], calls = [];
  const originalFetch = global.fetch, originalCaches = global.caches;
  global.caches = {default: {match: async key => cache.get(key.url)?.clone(), put: async (key, value) => cache.set(key.url, value.clone())}};
  global.fetch = async target => {
    const url = String(target);
    calls.push(url);
    return url === 'https://u.today/rss' ? new Response(`<rss><channel>${home.join('')}${older.join('')}</channel></rss>`)
      : new Response(null, {status: 503});
  };
  const get = (path, method = 'GET') => worker.fetch(new Request(origin + path, {method}), {}, {waitUntil: task => tasks.push(task)});
  try {
    assert.equal((await (await get('/api/news')).json()).count, 36);
    await Promise.all(tasks);
    assert.equal((await (await get('/api/news?topic=markets')).json()).count, 24);
    for (const [topic, title] of extra) {
      const feed = await (await get('/api/news?topic=' + topic)).json();
      assert.ok(feed.items.some(story => story.title === title));
      assert.ok((await (await get('/feed.xml?topic=' + topic)).text()).includes(title));
      const link = 'https://u.today/stories-' + topic;
      const path = '/api/brief?' + new URLSearchParams({u: link});
      assert.equal((await get(path, 'HEAD')).status, 200);
      assert.ok(!calls.includes(link));
      assert.equal((await (await get(path)).json()).title, title);
    }
    assert.equal((await get('/api/news?topic=bitcoin&topic=solana')).status, 400);
    assert.equal((await get('/api/news?topic=other')).status, 400);
    assert.equal(calls.filter(url => url === 'https://u.today/rss').length, 1);
  } finally {
    await Promise.all(tasks);
    global.fetch = originalFetch;
    global.caches = originalCaches;
  }
});

test('Bitcoin Magazine summaries omit only the identified syndication wrapper in news and RSS', async () => {
  const {default:worker} = await modulePromise;
  const source = 'https://bitcoinmagazine.com';
  const link = source + '/news/open-source-bitcoin-mining-lab-nairobi';
  const videoLink = source + '/videos/we-might-see-smoke-but-we-dont-see-fire-erik-cason-on-ai-and-bitcoins-cryptography';
  const videoTitle = 'We Might See Smoke but We Don’t See Fire';
  const videoSummary = 'Erik Cason discusses AI and Bitcoin cryptography.';
  const title = 'Gridless and Btrust launch a Bitcoin mining lab in Nairobi';
  const summary = 'The lab offers engineering grants and rural test sites.';
  const plain = 'Bitcoin Magazine offers an independent check of this headline.';
  const date = new Date(Date.now() - 60000).toUTCString();
  const outletLink = `<a rel="nofollow" href="${source}">Bitcoin Magazine</a>`;
  const headlineLink = `<a rel="nofollow" href="${link}">${title}</a>`;
  const wrapper = `<p>${outletLink}<br /><img src="${source}/lab.jpg"><br />${headlineLink}</p>
    <p>${summary}</p>
    <p>This post ${headlineLink} first appeared on ${outletLink} and is written by <a href="${source}/authors/editor">Editor</a>.</p>`;
  const videoHeadline = `<a rel="nofollow" href="${videoLink}">${videoTitle}</a>`;
  const videoWrapper = `<div class="rss-video-container"><iframe src="https://example.test/video"></iframe></div><hr />
    <p>${outletLink}<br />${videoHeadline}</p>
    <p>${videoSummary}</p>
    <p>This post ${videoHeadline} first appeared on ${outletLink} and is written by Editor.</p>`;
  const item = (headline, url, description) => `<item><title>${headline}</title><link>${url}</link>
    <description><![CDATA[${description}]]></description><pubDate>${date}</pubDate></item>`;
  const rawFetch = global.fetch, rawCaches = global.caches;
  global.caches = undefined;
  global.fetch = async url => {
    if (new URL(url).hostname === 'bitcoinmagazine.com') {
      return new Response(`<rss><channel>${item(title, link, wrapper)}
        ${item(videoTitle, videoLink, videoWrapper)}
        ${item('A separate Bitcoin governance update', source + '/news/governance', '<p>' + plain + '</p>')}
        </channel></rss>`);
    }
    if (new URL(url).hostname === 'decrypt.co') {
      return new Response(`<rss><channel>${item('Independent reporting on mining equipment', 'https://decrypt.co/fixture', wrapper)}</channel></rss>`);
    }
    return new Response(null, {status:503});
  };
  try {
    const run = pathname => worker.fetch(new Request('https://blockbriefnews.com' + pathname), {}, {waitUntil(){}});
    const {items} = await (await run('/api/news')).json();
    const article = items.find(story => story.link === link);
    assert.equal(article.title, title);
    assert.equal(article.source, 'Bitcoin Magazine');
    assert.equal(article.pubDate, new Date(date).toISOString());
    assert.equal(article.description, summary);
    assert.equal(items.find(story => story.link === videoLink).description, videoSummary);
    assert.equal(items.find(story => story.link === source + '/news/governance').description, plain);
    assert.match(items.find(story => story.source === 'Decrypt').description, /This post .* first appeared on Bitcoin Magazine/);
    const rss = await (await run('/feed.xml')).text();
    const articleRss = rss.match(/<item>[\s\S]*?<\/item>/g).find(block => block.includes(`<link>${link}</link>`));
    assert.ok(articleRss.includes(`<title>${title}</title>`));
    assert.ok(articleRss.includes(`<description>Source: Bitcoin Magazine. ${summary}</description>`));
    assert.ok(articleRss.includes(`<pubDate>${date}</pubDate>`));
    assert.match(articleRss, /Bitcoin Magazine/);
    const videoRss = rss.match(/<item>[\s\S]*?<\/item>/g).find(block => block.includes(`<link>${videoLink}</link>`));
    assert.ok(videoRss.includes(`<description>Source: Bitcoin Magazine. ${videoSummary}</description>`));
  } finally {
    global.fetch = rawFetch;
    global.caches = rawCaches;
  }
});

test('Published asset manifest excludes source, tests and deployment files',()=>{
  const manifest=JSON.parse(fs.readFileSync(path.resolve(__dirname,'../.cloudflare/manifest.json')));
  assert.ok(manifest['/index.html']);assert.ok(manifest['/assets/world-clock-cities.json']);
  assert.ok(Object.keys(manifest).every(p=>!/^\/(?:api|tests|scripts|cloudflare|\.git)\//.test(p)));
  assert.equal(manifest['/vercel.json'],undefined);
  assert.equal(manifest['/wrangler.jsonc'],undefined);
  assert.ok(manifest['/story/story.js']);
});

test('Story briefs use readable article text, syndicated full text, or a labeled feed preview', async () => {
  const {default:worker} = await modulePromise;
  const date = new Date(Date.now() - 60000).toUTCString();
  const fullLink = 'https://u.today/regional-mining-sites-open';
  const feedLink = 'https://bitcoinmagazine.com/news/mining-power-pilot';
  const previewLink = 'https://u.today/bank-publishes-its-projections';
  const unknownLink = 'https://u.today/a-story-outside-the-feed';
  const body = `<p>Regional mining sites will open in June. The company's initial five-year agreement covers three different regions and offers fixed rates for operators throughout the pilot period.</p>
    <p>The new site uses power from an upgraded regional grid. Engineers spent eighteen months replacing lines and evaluating performance before receiving the necessary approvals and final equipment clearance.</p>
    <p>Two local councils will review the operating data each quarter. Additional permits could follow next year if the new installations meet the targets and an independent review supports expansion.</p>
    <p>Program managers announced that they will publish a separate report at the end of the year. The report will include energy and employment data from every participating installation.</p>`;
  const item = (title, link, extra = '') => `<item><title>${title}</title><link>${link}</link><pubDate>${date}</pubDate><description>The publisher teaser.</description>${extra}</item>`;
  const rss = items => new Response(`<rss><channel>${items}</channel></rss>`);
  const calls = [];
  const cache = new Map();
  const tasks = [];
  const originalFetch = global.fetch;
  const originalCaches = global.caches;
  global.caches = {default: {match: async key => cache.get(key.url)?.clone(), put: async (key, value) => cache.set(key.url, value.clone())}};
  global.fetch = async target => {
    const url = new URL(target.url ?? target);
    calls.push(url.href);
    if (url.pathname === '/robots.txt') return new Response('User-agent: *\nAllow: /', {headers: {'Content-Type': 'text/plain'}});
    if (url.href === 'https://u.today/rss') return rss(item('Regional mining sites to open', fullLink) + item('Bank publishes its projections', previewLink));
    if (url.href === 'https://bitcoinmagazine.com/feed') return rss(item('Power company starts a Bitcoin mining pilot', feedLink, `<content:encoded><![CDATA[${body}]]></content:encoded>`));
    if (url.href === fullLink) return new Response(`<html><main><article itemprop="articleBody"><h1>Regional mining sites to open</h1>${body}</article></main></html>`, {headers: {'Content-Type': 'text/html'}});
    return new Response(null, {status: 503});
  };

  const request = (link, method = 'GET') => worker.fetch(new Request('https://blockbriefnews.com/api/brief?' + new URLSearchParams({u: link}), {method}), {}, {waitUntil: promise => tasks.push(promise)});
  try {
    const readable = await request(fullLink);
    assert.equal(readable.status, 200);
    assert.equal(readable.headers.get('X-Robots-Tag'), 'noindex');
    const article = await readable.json();
    assert.equal(article.coverage, 'article');
    assert.ok(article.summary.length >= 2);
    assert.equal(article.link, fullLink);
    await Promise.all(tasks);
    const previousCalls = calls.length;
    assert.equal((await request(fullLink, 'HEAD')).body, null);
    assert.equal(calls.length, previousCalls);

    const syndicated = await (await request(feedLink)).json();
    assert.equal(syndicated.coverage, 'article');
    assert.ok(syndicated.summary.length >= 2);
    assert.ok(!calls.includes(feedLink));

    const preview = await (await request(previewLink)).json();
    assert.equal(preview.coverage, 'feed');
    assert.deepEqual(preview.summary, ['The publisher teaser.']);

    const unknown = await request(unknownLink);
    assert.equal(unknown.status, 404);
    assert.equal((await unknown.json()).link, unknownLink);
    assert.ok(!calls.includes(unknownLink));
    assert.equal((await request('https://unsupported.example/article')).status, 400);
  } finally {
    await Promise.all(tasks);
    global.fetch = originalFetch;
    global.caches = originalCaches;
  }
});

test('production entry keeps mobile scroll, CSP and the deployed ticker URL', async () => {
  const {default:worker} = await modulePromise;
  const ticker = '/crypto-ticker-sdex-mint-20261115.js';
  const scroll = '/sdex-mobile-scroll-v1.js';
  const origin = 'https://blockbriefnews.com';
  const publicAssets = path.join(releaseDirectory, 'public');
  const env = {ASSETS: {fetch: async request => {
    const pathname = new URL(request.url).pathname;
    const file = pathname === '/' ? 'index.html' : pathname.slice(1);
    const content = fs.readFileSync(path.join(publicAssets, file));
    return new Response(content, {headers: {'Content-Type': pathname === '/' ? 'text/html' : 'application/javascript'}});
  }}};
  const read = (pathname, options) => worker.fetch(new Request(origin + pathname, options), env, {waitUntil(){}});
  const homepage = await read('/');
  const html = await homepage.text();
  assert.equal(homepage.headers.get('X-SolanaDEX-Mobile-Scroll'), 'v1');
  assert.ok(html.includes(`src="${ticker}?v=7"`));
  const mobileScript = await read(scroll);
  const integrity = `sha256-${createHash('sha256').update(await mobileScript.text()).digest('base64')}`;
  assert.ok(html.includes(`integrity="${integrity}"`));
  assert.ok(homepage.headers.get('Content-Security-Policy').includes(`'${integrity}'`));
  const mintedTicker = await read(ticker);
  assert.equal(await mintedTicker.text(), fs.readFileSync(path.join(publicAssets, 'crypto-ticker.js'), 'utf8'));
  const etag = mintedTicker.headers.get('etag');
  assert.equal((await read('/crypto-ticker.js', {headers: {'If-None-Match': etag}})).status, 304);
  const tickerHead = await read(ticker, {method: 'HEAD'});
  assert.equal(tickerHead.headers.get('etag'), etag);
  assert.equal(tickerHead.body, null);
});

test('cache read or write failures do not interrupt healthy news, RSS or prices',async()=>{
  const {default:worker}=await modulePromise;
  const originalFetch=global.fetch,originalCaches=global.caches;
  global.fetch=async()=>new Response(`<rss><channel><item><title>Bitcoin network update</title><link>https://www.coindesk.com/test</link><pubDate>${new Date().toUTCString()}</pubDate></item></channel></rss>`);
  const env={MARKET_FEED:{fetch:async()=>Response.json({source:'coinmarketcap',status:'ok',fetchedAt:Date.now(),quotes:[]})}};
  try {
    for (const failure of ['read','write','both']) {
      const tasks=[];
      global.caches={default:{
        match:async()=>{if(failure!=='write')throw Error('Cache read failed')},
        put:async()=>{if(failure!=='read')throw Error('Cache write failed')}
      }};
      const ctx={waitUntil(p){tasks.push(p)}};
      for (const pathname of ['/api/news','/feed.xml','/api/crypto-ticker?source=coinmarketcap']) {
        const response=await worker.fetch(new Request('https://blockbriefnews.com'+pathname),env,ctx);
        assert.equal(response.status,200,`${failure}: ${pathname}`);
        assert.ok((await response.text()).length>0);
      }
      await Promise.all(tasks);
    }
  } finally {global.fetch=originalFetch;global.caches=originalCaches;}
});

test('Worker market binding preserves fixed destinations, redirect refusal and CMC cache only',async()=>{
  const {default:worker}=await modulePromise;
  const originalCaches=global.caches;
  const cache=new Map(),calls=[],tasks=[];
  global.caches={default:{match:async r=>cache.get(r.url)?.clone(),put:async(r,v)=>{cache.set(r.url,v.clone())}}};
  const env={MARKET_FEED:{fetch:async req=>{
    calls.push(req);
    assert.equal(req.redirect,'manual');
    assert.equal(req.headers.get('Authorization'),null);assert.equal(req.headers.get('Cookie'),null);
    assert.equal(req.headers.get('Origin'),null);assert.equal(req.headers.get('X-Forwarded-For'),null);
    assert.equal(req.headers.get('CF-Connecting-IP'),'192.0.2.10');
    assert.equal(new URL(req.url).origin,'https://solanadex.io');
    assert.equal(new URL(req.url).pathname,'/api/crypto-ticker/scroll');
    return Response.json({source:new URL(req.url).searchParams.get('source'),status:'ok',fetchedAt:Date.now(),quotes:[]});
  }}};
  const ctx={waitUntil(p){tasks.push(p)}};
  const run=source=>worker.fetch(new Request('https://blockbriefnews.com/api/crypto-ticker?source='+source,{headers:{Authorization:'private',Cookie:'private',Origin:'https://untrusted.example','X-Forwarded-For':'203.0.113.8','CF-Connecting-IP':'192.0.2.10'}}),env,ctx);
  try {
    assert.equal((await run('coinmarketcap')).status,200);await Promise.all(tasks);
    assert.equal((await run('coinmarketcap')).status,200);assert.equal(calls.length,1);
    assert.equal((await run('jupiter')).status,200);assert.equal((await run('jupiter')).status,200);assert.equal(calls.length,3);
    env.MARKET_FEED.fetch=async()=>new Response(null,{status:302,headers:{Location:'https://example.com'}});
    assert.equal((await run('jupiter')).status,503);
  } finally {global.caches=originalCaches;}
});

test('Worker does not invent visitor identities or disclose them to public transports',async()=>{
  const {default:worker}=await modulePromise;
  const originalFetch=global.fetch;
  const observed=[];
  const read=async req=>{observed.push(req.headers);return Response.json({source:'jupiter',status:'ok',fetchedAt:Date.now(),quotes:[]})};
  const url='https://blockbriefnews.com/api/crypto-ticker?source=jupiter';
  try {
    await worker.fetch(new Request(url,{headers:{'X-Forwarded-For':'203.0.113.8'}}),{MARKET_FEED:{fetch:read}},{waitUntil(){}});
    global.fetch=read;
    await worker.fetch(new Request(url,{headers:{'CF-Connecting-IP':'192.0.2.10'}}),{},{waitUntil(){}});
    assert.equal(observed.length,2);
    assert.ok(observed.every(headers=>!headers.has('CF-Connecting-IP')&&!headers.has('X-Forwarded-For')));
  } finally {global.fetch=originalFetch;}
});

test('Bitcoin Magazine video previews omit production notes in cold and older edge data', async () => {
  const {default:worker} = await modulePromise;
  const origin = 'https://blockbriefnews.com';
  const publisher = 'https://bitcoinmagazine.com';
  const path = '/videos/yale-cryptographer-reveals-new-method-to-make-your-bitcoin-quantum-safe';
  const link = publisher + path;
  const title = 'Yale Cryptographer Reveals New Method to Make Your Bitcoin Quantum-Safe';
  const lead = 'Ben Fisch describes an extra signing condition that uses existing Bitcoin rules.';
  const detail = 'The discussion also covers a hash-based signature proposal and the treatment of early coins.';
  const sponsor = 'BMTV offers customized sponsorships for brands that want to reach a wider audience.';
  const chapters = 'Chapters: 0:00 Is quantum computing a threat to Bitcoin right now? 0:46 How does a second lock change the design? 2:13 Where can users find the channel and sponsorship information?';
  const body = '<p>' + [lead, detail, sponsor, chapters].join('</p><p>') + '</p>';
  const published = new Date(Date.now() - 60000).toUTCString();
  const item = (itemTitle, itemLink, content = '') => `<item><title>${itemTitle}</title><link>${itemLink}</link><description>${lead}</description><pubDate>${published}</pubDate>${content}</item>`;
  const xml = items => `<rss><channel>${items}</channel></rss>`;
  const cachedStory = {link, title, description:lead, source:'Bitcoin Magazine', sourceWeight:3,
    category:'bitcoin', pubDate:new Date(published).toISOString(), articleSummary:[detail, sponsor, chapters]};
  const cache = new Map(), tasks = [];
  const rawFetch = global.fetch, rawCaches = global.caches;
  global.caches = {default:{match:async k => cache.get(k.url)?.clone(), put:async (k,v) => cache.set(k.url,v.clone())}};
  let feedContent = `<content:encoded><![CDATA[${body}]]></content:encoded>`;
  let includeStory = true, publisherReads = 0;
  global.fetch = async target => {
    const url = String(target);
    if (url === publisher + '/feed') {
      return new Response(xml(includeStory ? item(title, link, feedContent) : item('A Bitcoin update after the video', publisher + '/news/update')));
    }
    if (url === publisher + '/robots.txt') return new Response('User-agent: *\nAllow: /');
    if (url === link) {
      publisherReads++;
      return new Response(`<article itemprop="articleBody"><h1>${title}</h1>${body}</article>`, {headers:{'Content-Type':'text/html'}});
    }
    return new Response(null, {status:503});
  };
  const get = pathname => worker.fetch(new Request(origin + pathname), {}, {waitUntil:task => tasks.push(task)});
  const briefPath = '/api/brief?' + new URLSearchParams({u:link});
  const verify = async (expectedLead = false) => {
    const response = await get(briefPath);
    assert.equal(response.status, 200);
    const brief = await response.json();
    assert.equal(brief.link, link);
    assert.equal(brief.coverage, 'video-preview');
    assert.ok(brief.summary.includes(detail));
    if (expectedLead) assert.ok(brief.summary.includes(lead));
    assert.doesNotMatch(brief.summary.join(' '), /sponsor|chapters|audience/i);
    await Promise.all(tasks);
  };
  try {
    const topic = (await (await get('/api/news?topic=bitcoin')).json()).items.find(story => story.link === link);
    assert.equal(topic.description, lead);
    assert.deepEqual(topic.videoPreview, [lead, detail]);
    assert.equal(topic.articleSummary, undefined);
    assert.match(await (await get('/feed.xml?topic=bitcoin')).text(), /Yale Cryptographer/);
    await verify(true);
    assert.equal(publisherReads, 0);

    cache.clear();
    feedContent = '';
    await verify(true);
    assert.equal(publisherReads, 1);

    cache.clear();
    const briefKey = origin + '/api/_brief/v2?' + new URLSearchParams({u:link});
    const sourceKey = origin + '/api/_news-source/v1?' + new URLSearchParams({source:publisher + '/feed', state:'items'});
    const legacyRevision = createHash('sha256').update(JSON.stringify([
      link, title, cachedStory.pubDate, lead, 'bitcoin', cachedStory.articleSummary
    ])).digest('hex');
    cache.set(briefKey, Response.json({...cachedStory, coverage:'article', summary:cachedStory.articleSummary}, {
      headers:{'X-Brief-Revision':legacyRevision, 'X-Brief-Recheck':String(Date.now() + 120000),
        'X-Brief-Expires':String(Date.now() + 86400000)}
    }));
    cache.set(sourceKey, Response.json({items:[cachedStory], fetchedAt:Date.now()}));
    const oldTopic = (await (await get('/api/news?topic=bitcoin')).json()).items.find(story => story.link === link);
    assert.equal(oldTopic.articleSummary, undefined);
    assert.deepEqual(oldTopic.videoPreview, [detail]);
    await verify();
    cache.get(briefKey).headers.set('X-Brief-Recheck','0');
    await verify();
    assert.equal(publisherReads, 1);

    cache.get(briefKey).headers.set('X-Brief-Recheck','0');
    for (const key of cache.keys()) if (key !== briefKey) cache.delete(key);
    includeStory = false;
    await verify();
    assert.equal(publisherReads, 1);
  } finally {
    await Promise.all(tasks);
    global.fetch = rawFetch;
    global.caches = rawCaches;
  }
});
