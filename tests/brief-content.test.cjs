const {test} = require('node:test');
const assert = require('node:assert/strict');
const content = import('../cloudflare/brief-content.mjs');

const body = [
  'Uphold introduced XRP-backed loans that let eligible customers borrow dollar-denominated stablecoins using crypto collateral. The pilot initially covers a limited market and carries a minimum loan size.',
  'Ripple said institutions are adopting regulated custody and faster settlement as they evaluate blockchain payments. Several banks were testing settlement options during the reported quarter without announcing release dates.',
  'Cardano activated ADA payments on mainnet, allowing participating merchants to accept the token. The milestone follows tests with payment providers and an earlier preview shared through the developer network.',
  'The companies outlined separate availability schedules and said merchant access will expand by region. The article also identifies customer verification, regional eligibility, and support as important conditions for each rollout.'
];
const paragraphs = list => list.map(text => '<p>' + text + '</p>').join('');
const url = 'https://u.today/weekly-digest';

test('extracts a publisher article without navigation, hidden text or related coverage', async () => {
  const {extractArticle, summarizeArticle} = await content;
  const headings = ['Uphold rolls out XRP loans', 'Ripple details institutional adoption',
    'Cardano activates ADA payments', 'Regional rollout schedule'];
  const roundup = body.map((text, index) => '<h3>' + headings[index] + '</h3><p>' + text + '</p>').join('');
  const html = '<title>Weekly digest</title><meta property="article:published_time" content="2026-12-13T05:00:00Z">' +
    '<h1>Weekly crypto digest</h1><main><p>Elsewhere on this website.</p><article><div class="article__content">' +
    roundup.replace('XRP-backed loans', '<strong>XRP-backed</strong> loans') +
    '<aside><p>Related articles and recommendations should never enter a story brief.</p></aside>' +
    '<p hidden>Hidden placeholder content should remain hidden even when it looks like a sentence.</p></div></article></main>';
  const article = extractArticle(html, url);
  assert.equal(article.title, 'Weekly crypto digest');
  assert.equal(article.pubDate, '2026-12-13T05:00:00.000Z');
  assert.deepEqual(article.paragraphs, body);
  assert.deepEqual(article.sections.map(section => section.title), headings);
  const summary = summarizeArticle(article.paragraphs, article.title, article.sections);
  assert.ok(summary.length >= 3);
  assert.match(summary.join(' '), /Uphold/);
  assert.match(summary.join(' '), /Ripple/);
  assert.match(summary.join(' '), /Cardano/);
  assert.ok(summary.join(' ').split(/\s+/).length <= 80);
  assert.ok(summary.join(' ').split(/\s+/).length <= Math.ceil(body.join(' ').split(/\s+/).length * 0.23));
});

test('uses matching article structured data and honors publisher access flags', async () => {
  const {extractArticle} = await content;
  const article = isAccessibleForFree => ({'@context': 'https://schema.org', '@graph': [
    {'@type': 'NewsArticle', url: 'https://u.today/related', headline: 'Unrelated', articleBody: body.join('\n')},
    {'@type': 'NewsArticle', url, headline: 'Structured weekly digest', datePublished: '2026-12-13',
      isAccessibleForFree, articleBody: body.join('\n')}
  ]});
  const html = accessible => '<script type="application/ld+json">' + JSON.stringify(article(accessible)) + '</script>';
  assert.equal(extractArticle(html(true), url).title, 'Structured weekly digest');
  assert.equal(extractArticle(html('False'), url), null);
  assert.equal(extractArticle(
    '<title>Weekly digest</title><h1>Weekly digest</h1><div class="ArticleBody-meteredPaywallPreview"></div>' + html(true), url
  ), null);
});

test('uses material intentionally provided through RSS and rejects previews, articles listings and access walls', async () => {
  const {extractArticle, extractFeedParagraphs, summarizeArticle} = await content;
  const format = '<div>' + paragraphs(body) + '</div><p>Subscribe to our newsletter and check our homepage.</p>';
  assert.deepEqual(extractFeedParagraphs(format), body);
  assert.equal(extractFeedParagraphs('<p>See the original report for more details.</p>'), null);
  assert.deepEqual(summarizeArticle(['The outlet made a short announcement.']), []);
  assert.equal(extractArticle('<title>Just a Moment</title><h1>Verify you are human</h1>' + format, url), null);
  assert.equal(extractArticle('<h1>Latest Stories</h1><main>' + format + '</main>', url), null);
  assert.equal(extractArticle('<h1>Weekly digest</h1><meta property="og:type" content="article"><main>' +
    '<div class="article__content"><p>A concise teaser from the main story.</p></div>' + format + '</main>', url), null);
});
