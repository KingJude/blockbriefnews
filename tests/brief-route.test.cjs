const {test} = require('node:test');
const assert = require('node:assert/strict');

const origin = 'https://blockbriefnews.com';
const link = 'https://u.today/bitcoin-mining-study';
const open = method => new Request(origin + '/api/brief?' + new URLSearchParams({u:link}), {method});
const fixture = {link, title:'Bitcoin mining study', source:'U.Today', category:'bitcoin', pubDate:'2026-12-14T00:00:00Z', description:'The feed explains the study.'};
const text = '<article itemprop="articleBody"><h1>Flood preparations in coastal districts</h1>' +
  '<p>Local authorities announced the next stage of emergency preparations ahead of a major storm. The decision followed consultations with three communities and specialists from the local university.</p>' +
  '<p>Officials said the most important work would be completed this month. The work will include drainage improvements at five locations as well as new inspection procedures.</p>' +
  '<p>The council will publish its latest resilience report in June. The report will include an analysis of the initial costs and a set of proposals for the new budget.</p>' +
  '<p>Environmental researchers will collect new measurements later this year. Detailed operational plans are expected to be considered at the next council meeting.</p></article>';

test('A cold HEAD skips publisher work and concurrent GET requests share the publisher read', async () => {
  const {loadBrief} = await import('../cloudflare/brief-route.mjs');
  const requests = [];
  const ctx = {waitUntil(){}};
  const load = () => Response.json({items:[fixture]});
  const fetch = async url => {
    requests.push(url);
    if (url.endsWith('/robots.txt')) return new Response('User-agent: *\nAllow: /');
    if (url === link) return new Response(null, {status:302, headers:{location:'/coastal-flood-preparations'}});
    return new Response(text, {headers:{'Content-Type':'text/html'}});
  };
  assert.equal((await loadBrief(open('HEAD'), ctx, load, {fetch})).status, 200);
  assert.deepEqual(requests, []);

  const results = await Promise.all([loadBrief(open('GET'), ctx, load, {fetch}), loadBrief(open('GET'), ctx, load, {fetch})]);
  const bodies = await Promise.all(results.map(response => response.json()));
  assert.deepEqual(bodies[0], bodies[1]);
  assert.equal(bodies[0].coverage, 'feed');
  assert.deepEqual(bodies[0].summary, [fixture.description]);
  assert.deepEqual(requests, ['https://u.today/robots.txt', link, 'https://u.today/coastal-flood-preparations']);
});

test('A reusable story URL refreshes its brief when the feed revision changes', async () => {
  const {loadBrief} = await import('../cloudflare/brief-route.mjs');
  const entries = new Map(), tasks = [];
  const cache = {match:async request => entries.get(request.url)?.clone(), put:async (request,response) => entries.set(request.url,response)};
  const ctx = {waitUntil(task){tasks.push(task);}};
  let active = {...fixture, articleSummary:['First study result.']};
  const load = () => Response.json({items:[active]});
  const run = () => loadBrief(open('GET'),ctx,load,{cache});
  const first = await run();
  assert.deepEqual((await first.json()).summary, ['First study result.']);
  assert.equal(first.headers.get('X-Brief-Revision'), null);
  await Promise.all(tasks);
  for (const stored of entries.values()) stored.headers.set('X-Brief-Recheck','0');
  active = {...active, title:'Bitcoin mining study updated', articleSummary:['Revised study result.']};
  const next = await run();
  assert.deepEqual((await next.json()).summary, ['Revised study result.']);
  await Promise.all(tasks);
  for (const stored of entries.values()) stored.headers.set('X-Brief-Recheck','0');
  active = undefined;
  const archived = await loadBrief(open('GET'),ctx,() => Response.json({items:[]}),{cache});
  assert.equal(archived.status, 200);
  assert.deepEqual((await archived.json()).summary, ['Revised study result.']);
});
