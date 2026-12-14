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

test('does not substitute a URL-less related article and retains visible roundup sections', async () => {
  const {extractArticle} = await content;
  const visibleHeadline = 'Weekly crypto digest';
  const schema = value => '<script type="application/ld+json">' + JSON.stringify(value) + '</script>';
  const sections = body.map((text, index) => '<h2>Subject of section ' + index + '</h2><p>' + text + '</p>').join('');
  const article = '<h1>' + visibleHeadline + '</h1><div class="article__content">' + sections + '</div>';
  const related = {'@type': 'NewsArticle', headline: 'Unrelated story', articleBody: body.join('\n')};
  assert.equal(extractArticle(schema(related) + article, url).title, visibleHeadline);
  const matching = {'@type': 'NewsArticle', mainEntityOfPage: url, headline: visibleHeadline, articleBody: body.join('\n')};
  assert.equal(extractArticle(schema(matching) + article, url).sections.length, body.length);
});

test('honors HTML snippet restrictions and reads bodies separated only by line breaks', async () => {
  const {extractArticle, extractFeedParagraphs} = await content;
  const article = '<h1>Weekly digest</h1><div class="article__content">' + body.join('<br><br>') + '</div>';
  assert.deepEqual(extractArticle(article, url).paragraphs, body);
  assert.deepEqual(extractFeedParagraphs(body.join('<br/><br/>')), body);
  assert.equal(extractArticle('<meta name="robots" content="index"><meta name="robots" content="nosnippet">' + article, url), null);
  assert.equal(extractArticle('<meta name="BlockBrief" content="max-snippet:100">' + article, url), null);
  assert.deepEqual(extractArticle('<meta name="robots" content="max-snippet:-1">' + article, url).paragraphs, body);
});

test('keeps both headline facts when a dense lead describes the response and the loss', async () => {
  const {summarizeArticle} = await content;
  const paragraphs = [
    'Regional payments protocol Pine offered a 12% recovery bounty to return outstanding funds within 48 hours after a disruption caused about $4.76 million in losses from its regional business payments reserve.',
    'The disruption drew interest from several local financial groups, which asked the payments agency to share its timeline with participating institutions.',
    'The payments agency held technical workshops earlier in the year to explain what small businesses could expect from a separate program.',
    'Independent auditors are reviewing requests for comment ahead of their next scheduled report. The company said the audit remained separate from a broader review of its reporting process.',
    'A weekly advisory also included appointment information and closing times for service desks. Customers seeking ordinary account support could use their usual methods to contact the company.',
    'The next report is expected to detail support procedures and provide an updated timetable for business account holders.'
  ];
  const brief = summarizeArticle(paragraphs, 'Pine offers 12% bounty to recover funds after $4.76 million disruption');
  assert.ok(brief.length >= 2);
  assert.match(brief.join(' '), /12%/);
  assert.match(brief.join(' '), /\$4\.76 million/);
  assert.match(brief.join(' '), /48 hours/);
  assert.ok(brief.join(' ').split(/\s+/).length <= Math.ceil(paragraphs.join(' ').split(/\s+/).length * 0.23));
});
