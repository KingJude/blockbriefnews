const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const root = path.resolve(__dirname, '..');
const script = fs.readFileSync(path.join(root, 'topic-news.js'), 'utf8');

function element(tag = 'div') {
  return {
    tag,
    children: [],
    attributes: {},
    listeners: {},
    hidden: false,
    addEventListener(name, callback) { this.listeners[name] = callback; },
    append(...nodes) { this.children.push(...nodes); },
    prepend(node) { this.children.unshift(node); },
    replaceChildren(...nodes) { this.children = nodes; },
    contains(node) { return this === node || this.children.some(child => child.contains(node)); },
    querySelector(selector) {
      return this.children.find(child => child.className?.split(' ').includes(selector.slice(1)));
    },
    setAttribute(name, value) { this.attributes[name] = value; }
  };
}

function mount(topic, {hidden = false} = {}) {
  const grid = element();
  grid.dataset = {newsTopic: topic};
  grid.append({...element(), className: 'notice', hidden: true});
  const document = {
    hidden,
    activeElement: null,
    getElementById: () => grid,
    addEventListener: grid.addEventListener,
    listeners: {},
    createElement: element
  };
  let timestamp = Date.parse('2026-12-14T00:00:00Z');
  let response = Response.json({ok: true, items: []});
  let timer, delay;
  const requests = [];
  vm.runInNewContext(script, {
    URL, AbortSignal, document, queueMicrotask,
    Date: {now: () => timestamp, parse: Date.parse},
    setTimeout: (callback, ms) => { timer = callback; delay = ms; return 1; },
    clearTimeout: () => { timer = undefined; },
    fetch: async url => {
      requests.push(url);
      return response.clone();
    }
  });
  return {grid, document, requests,
    respond(items) { response = Response.json({ok: true, items}); },
    fail() { response = Response.json({}, {status: 503}); },
    delay: () => timer && delay,
    async refresh(ms=300000) { timestamp += ms; return timer?.(); }
  };
}

const story = {
  title: 'Source headline',
  description: 'Publisher preview.',
  source: 'CoinDesk',
  pubDate: '2026-12-13T23:50:00Z',
  category: 'bitcoin',
  categories: ['bitcoin', 'markets'],
  link: 'https://www.coindesk.com/markets/story?a=1&b=2'
};

test('all five topic pages load the shared script and include their RSS fallback', () => {
  for (const topic of ['bitcoin', 'ethereum', 'solana', 'markets', 'regulation']) {
    const html = fs.readFileSync(path.join(root, topic, 'index.html'), 'utf8');
    assert.match(html, /src="\/topic-news\.js\?v=1" defer/);
    assert.ok(html.includes('data-news-topic="' + topic + '"'));
    assert.ok(html.match(/<noscript>[\s\S]*?<\/noscript>/)[0].includes('/feed.xml?topic=' + topic));
  }
});

test('topic news skips background polling and renders attributed active-topic links', async () => {
  const {grid, document, requests, respond, refresh} = mount('bitcoin', {hidden: true});
  respond([story, {...story, title: 'Other topic', categories: ['ethereum']}]);
  assert.deepEqual(requests, []);
  await refresh();
  assert.deepEqual(requests, []);

  document.hidden = false;
  await document.listeners.visibilitychange();
  assert.deepEqual(requests, ['/api/news?topic=bitcoin']);
  assert.equal(grid.children.length, 1);
  const [, headline, preview, actions] = grid.children[0].children;
  assert.equal(headline.lang, 'en');
  assert.equal(preview.lang, 'en');
  assert.equal(preview.textContent, story.description);
  const [brief, original] = actions.children;
  assert.equal(brief.href, '/story/?u=' + encodeURIComponent(story.link));
  assert.equal(original.href, story.link);
  assert.equal(original.rel, 'noopener noreferrer');
  assert.equal(brief.attributes['aria-describedby'], headline.id);
});

test('automatic refresh keeps a focused story alive and an outage preserves loaded headlines', async () => {
  const {grid, document, requests, respond, fail, refresh} = mount('markets', {hidden: true});
  respond([story]);
  document.hidden = false;
  await document.listeners.visibilitychange();
  await document.listeners.visibilitychange();
  assert.deepEqual(requests, ['/api/news?topic=markets']);
  const [first] = grid.children;
  document.activeElement = first.children[1].children[0];

  respond([{...story, title: 'New headline'}]);
  await refresh();
  assert.equal(grid.children[0], first);

  document.activeElement = null;
  grid.listeners.focusout();
  await Promise.resolve();
  assert.equal(grid.children[0].children[1].children[0].textContent, 'New headline');

  fail();
  await refresh();
  assert.equal(grid.children[1].children[1].children[0].textContent, 'New headline');
  assert.match(grid.children[0].textContent, /Showing previously loaded headlines/);
});

test('returning to a topic reuses the remaining refresh time and sleeps while hidden', async () => {
  const page = mount('solana', {hidden:true});
  assert.equal(page.delay(), undefined);
  page.document.hidden = false;
  await page.document.listeners.visibilitychange();
  assert.equal(page.delay(), 300000);
  page.document.hidden = true;
  await page.document.listeners.visibilitychange();
  assert.equal(page.delay(), undefined);
  await page.refresh(275000);
  page.document.hidden = false;
  await page.document.listeners.visibilitychange();
  assert.equal(page.delay(), 25000);
  assert.equal(page.requests.length, 1);
  await page.refresh(25000);
  assert.equal(page.requests.length, 2);
});
