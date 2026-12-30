const assert = require('node:assert/strict');
const test = require('node:test');
const news = require('../api/news.js');

const article = (id, title, pubDate = '2020-01-01T00:00:00Z') => ({
  source: 'CoinDesk', link: 'https://www.coindesk.com/' + id, title, pubDate, description: ''
});

async function readNews(loadSource) {
  const res = {
    setHeader() {},
    status(code) { assert.equal(code, 200); return this; },
    json(body) { return body; }
  };
  return news({method: 'GET'}, res, {loadSource});
}

function rank(items) {
  return readNews(async url => ({items: url.includes('coindesk.com') ? items : []}));
}

test('general news sources require a real crypto mention and still accept DeFi reports', async t => {
  const headlines = [
    'Federal budget deficit narrows',
    'Board defines accounting rules',
    'Mortgage market outlook',
    'DeFi platform expands',
    'New decentralised finance proposal',
    'Growth in decentralized finance',
    'Retail data'
  ];
  const rss = '<rss><channel>' + headlines.map((title, i) =>
    '<item><title>' + title + '</title><link>https://www.cnbc.com/story' + i + '</link>' +
    '<description>' + (i === 6 ? 'Bitcoin transactions grow.' : '') + '</description>' +
    '<pubDate>2020-01-01T00:00:00Z</pubDate></item>').join('') + '</channel></rss>';
  t.mock.method(globalThis, 'fetch', async () => new Response(rss));
  for (const domain of ['cnbc.com', 'sec.gov', 'coindesk.com']) {
    const data = await readNews(async (url, read) => ({items: url.includes(domain) ? await read() : []}));
    assert.deepEqual(data.items.map(x => x.title).sort(), headlines.slice(domain === 'coindesk.com' ? 0 : 3).sort());
    assert.deepEqual(data.errors, []);
  }
});

test('incidental SEC, law and ETF substrings cannot inflate a story score', async () => {
  const titles = ['Market update', 'Second round', 'Flawless upgrade', 'Netflows ease',
    'SEC decision', 'New laws', 'ETF application', 'ETFs launch'];
  const {items} = await rank(titles.map((title, index) => article(index, title)));
  const scores = Object.fromEntries(items.map(item => [item.title, item.score]));
  assert.deepEqual(titles.map(title => scores[title]), [0, 0, 0, 0, 7, 7, 6, 6]);
});

test('only retained, newest articles suppress duplicated headlines and links', async () => {
  const {items} = await rank([
    article('first', 'Bitcoin price rises'),
    article('second', 'The Bitcoin price rises!'),
    article('third', 'Bitcoin price falls'),
    article('second', 'Ether price rises', '2019-01-01T00:00:00Z'),
    article('newest', 'Revised headline on older record', '2018-01-01T00:00:00Z'),
    article('newest', 'BITCOIN price rises.', '2021-01-01T00:00:00Z')
  ]);
  assert.deepEqual(items.map(item => item.title), ['BITCOIN price rises.', 'Bitcoin price falls', 'Ether price rises']);
  assert.ok(items.every(item => !('words' in item) && !('normalized' in item)));
});

test('similarity retains the 0.82 intersection-over-union boundary and the four-word minimum', async () => {
  const words = Array.from({length: 50}, (_, i) => 'term' + i);
  const full = words.join(' ');
  const exact = words.slice(0, 41).join(' ');
  const lower = words.slice(0, 40).join(' ');
  const {items} = await rank([article(1, full), article(2, exact), article(3, lower),
    article(4, 'Bitcoin market update'), article(5, 'Update market Bitcoin')]);
  assert.deepEqual(items.map(item => item.link), [4, 5, 1, 3].map(i => article(i, '').link));
});
