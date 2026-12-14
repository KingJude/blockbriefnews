const test = require('node:test');
const assert = require('node:assert/strict');
const transport = import('../cloudflare/brief-publisher.mjs');

const robots = (value, options) => new Response(value, {
  ...options, headers: {'Content-Type': 'text/plain', ...options?.headers}
});
const article = (value, options) => new Response(value, {
  ...options, headers: {'Content-Type': 'text/html; charset=utf-8', ...options?.headers}
});

test('publisher URLs recognize exact HTTPS hosts and fetch only documented article paths', async () => {
  const {publisherUrl, fetchPublisherArticle} = await transport;
  const publisher = publisherUrl('https://cointelegraph.com/news/sample-story?utm_source=rss#headline');
  assert.equal(publisher.url.href, 'https://cointelegraph.com/news/sample-story');
  assert.equal(publisher.source, 'Cointelegraph');

  assert.equal(publisherUrl('https://www.cnbc.com/2026/12/12/crypto-story.html?__source=rss').source, 'CNBC');
  assert.equal(publisherUrl('https://www.sec.gov/newsroom/press-releases/2026-123').source, 'SEC');
  assert.equal(publisherUrl('https://www.sec.gov/newsroom/press-releases/2026-123-commission-issues-new-guidance').source, 'SEC');

  for (const url of [
    'https://news.cointelegraph.com/news/sample-story',
    'https://cointelegraph.com.example.com/news/sample-story',
    'https://cointelegraph.com:443/news/sample-story',
    'http://cointelegraph.com/news/sample-story',
    'https://viewer@cointelegraph.com/news/sample-story',
    'https://cointelegraph.com/news/sample%2Fstory'
  ]) assert.equal(publisherUrl(url), null, url);

  const futurePath = publisherUrl('https://cointelegraph.com/new-topic/sample-story?source=feed');
  assert.equal(futurePath.source, 'Cointelegraph');
  const requests = [];
  assert.equal(await fetchPublisherArticle(futurePath, {fetch: url => { requests.push(url); }}), null);
  assert.deepEqual(requests, []);
});

test('robots specificity and end anchors control article fetching', async () => {
  const {publisherUrl, fetchPublisherArticle} = await transport;
  const calls = [];
  const fetch = (url, options) => {
    calls.push(url);
    assert.equal(options.redirect, 'manual');
    assert.match(options.headers['User-Agent'], /^BlockBrief\//);
    if (url.endsWith('/robots.txt')) return robots([
      'User-agent: *', 'Disallow: /', 'User-agent: BlockBrief', 'Disallow: /news/*',
      'Allow: /news/sample-story$', 'User-agent: BlockBrief', 'Disallow: /magazine/'
    ].join('\n'));
    return article('<p>Example story.</p>');
  };

  const exact = await fetchPublisherArticle(publisherUrl('https://cointelegraph.com/news/sample-story'), {fetch});
  assert.equal(exact.html, '<p>Example story.</p>');
  assert.equal(await fetchPublisherArticle(publisherUrl('https://cointelegraph.com/news/sample-story-two'), {fetch}), null);
  assert.equal(await fetchPublisherArticle(publisherUrl('https://cointelegraph.com/magazine/sample-story'), {fetch}), null);
  assert.deepEqual(calls, [
    'https://cointelegraph.com/robots.txt',
    'https://cointelegraph.com/news/sample-story',
    'https://cointelegraph.com/robots.txt',
    'https://cointelegraph.com/robots.txt'
  ]);
});

test('canonical publisher redirects check the destination robots rules without forwarding query parameters', async () => {
  const {publisherUrl, fetchPublisherArticle} = await transport;
  const calls = [];
  const fetch = url => {
    calls.push(url);
    if (url === 'https://www.u.today/robots.txt') return robots('User-agent: *\nAllow: /');
    if (url === 'https://www.u.today/sample-story') {
      return Response.redirect('https://u.today/sample-story?source=feed', 302);
    }
    if (url === 'https://u.today/robots.txt') return robots('User-agent: *\nAllow: /');
    return Response.redirect('https://cointelegraph.com/news/sample-story', 302);
  };
  const result = await fetchPublisherArticle(publisherUrl('https://www.u.today/sample-story'), {fetch});
  assert.equal(result, null);
  assert.deepEqual(calls, [
    'https://www.u.today/robots.txt', 'https://www.u.today/sample-story',
    'https://u.today/robots.txt', 'https://u.today/sample-story'
  ]);
});

test('publisher restrictions, unavailable robots and oversized bodies leave the feed fallback available', async () => {
  const {publisherUrl, fetchPublisherArticle} = await transport;
  const publisher = publisherUrl('https://u.today/sample-story');
  for (const makeResponse of [
    () => article('Article', {headers: {'X-Robots-Tag': 'nosnippet'}}),
    () => article('Article', {headers: {'X-Robots-Tag': 'max-snippet: 30'}}),
    () => article('Article', {headers: {'Content-Length': String(2.5 * 1024 * 1024)}}),
    () => article('Unavailable', {status: 429})
  ]) {
    const result = await fetchPublisherArticle(publisher, {
      fetch: url => url.endsWith('/robots.txt') ? robots(null, {status: 404}) : makeResponse()
    });
    assert.equal(result, null);
  }

  const requests = [];
  const inaccessible = await fetchPublisherArticle(publisher, {fetch: url => {
    requests.push(url);
    return robots(null, {status: 503});
  }});
  assert.equal(inaccessible, null);
  assert.deepEqual(requests, ['https://u.today/robots.txt']);
});

test('publisher cooldown follows throttle responses across hostname aliases and expires', async () => {
  const {publisherUrl, fetchPublisherArticle} = await transport;
  const entries = new Map(), waits = [], calls = [];
  const cache = {
    match: async request => entries.get(request.url)?.clone(),
    put: async (request, response) => entries.set(request.url, response.clone())
  };
  const options = {
    cache, waitUntil: promise => waits.push(promise),
    fetch(url) {
      calls.push(url);
      if (url.endsWith('/robots.txt')) return robots('User-agent: *\nAllow: /');
      if (url.includes('first-story')) return article('', {status: 429, headers: {'Retry-After': '90'}});
      if (url.includes('second-story')) return article('<p>Public report.</p>');
      return article('', {status: 503});
    }
  };
  assert.equal(await fetchPublisherArticle(publisherUrl('https://u.today/first-story'), options), null);
  await Promise.all(waits);
  const cooldownKey = 'https://blockbriefnews.com/api/brief-retry/u.today';
  assert.equal(entries.get(cooldownKey).headers.get('Cache-Control'), 'public, max-age=90');
  assert.equal(await fetchPublisherArticle(publisherUrl('https://www.u.today/second-story'), options), null);
  assert.deepEqual(calls, ['https://u.today/robots.txt', 'https://u.today/first-story']);

  entries.set(cooldownKey, new Response(null, {headers: {'X-Publisher-Retry-Until': '1'}}));
  const publicReport = await fetchPublisherArticle(publisherUrl('https://www.u.today/second-story'), options);
  assert.equal(publicReport.html, '<p>Public report.</p>');
  assert.equal(await fetchPublisherArticle(publisherUrl('https://www.u.today/ordinary-error'), options), null);
  await Promise.all(waits);
  assert.equal(entries.get(cooldownKey).headers.get('X-Publisher-Retry-Until'), '1');
});
