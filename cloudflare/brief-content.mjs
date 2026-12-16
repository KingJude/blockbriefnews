const MAX_HTML_LENGTH = 2 * 1024 * 1024;
const MAX_BODY_WORDS = 12_000;
const MIN_BODY_WORDS = 110;
const MAX_BRIEF_WORDS = 80;
const WORD = /[\p{L}\p{N}]+(?:[’'.-][\p{L}\p{N}]+)*/gu;
const SEGMENTER = typeof Intl.Segmenter === 'function' ? new Intl.Segmenter('en', {granularity: 'sentence'}) : null;

const ENTITIES = {
  amp: '&', apos: "'", copy: '©', deg: '°', emsp: ' ', ensp: ' ', euro: '€',
  gt: '>', hellip: '…', ldquo: '“', lsquo: '‘', lt: '<', mdash: '—',
  nbsp: ' ', ndash: '–', pound: '£', quot: '"', rdquo: '”', rsquo: '’',
  thinsp: ' ', times: '×', yen: '¥'
};
const VOID_TAGS = new Set(['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'param', 'source', 'track', 'wbr']);
const RAW_TAGS = new Set(['script', 'style', 'textarea', 'title']);
const USED_ATTRIBUTES = new Set(['aria-hidden', 'class', 'content', 'data-paywall', 'datetime', 'hidden', 'id',
  'inert', 'itemprop', 'name', 'property', 'role', 'style', 'type']);
const HIDDEN_TAGS = new Set(['aside', 'figcaption', 'footer', 'form', 'iframe', 'nav', 'noscript', 'svg', 'table', 'template']);
const TEXT_TAGS = new Set(['p', 'li', 'blockquote']);
const HEADING_TAGS = new Set(['h2', 'h3', 'h4']);
const BLOCK_TAGS = new Set(['article', 'aside', 'blockquote', 'div', 'footer', 'h1', 'h2', 'h3', 'hr', 'main', 'nav', 'ol', 'p', 'section', 'table', 'ul']);
const BODY_CLASS = /^(?:article[-_]?(?:body|content|text)|post[-_]?(?:body|content)|entry-content|story-body|wp-block-post-content)$/i;
const NON_EDITORIAL_CLASS = /^(?:ad(?:s|vert(?:isement)?)(?:[-_].*)?|.*(?:advertisement|sponsored-content|newsletter|read-more|related[-_]?articles|related[-_]?posts|inline[-_]?recirc|author[-_]?bio|comments-section|share[-_]?buttons|disclosure-box|cookie-banner).*)$/i;
const PAYWALL_CLASS = /^(?:articlebody-meteredpaywallpreview|article-paywall|paywall-gate|paywall-overlay|premium-paywall|subscriber-only-overlay)$/i;
const PUBLICATION_TYPE = /(?:^|[#/])(?:(?:News|ReportageNews|AnalysisNews|OpinionNews|ReviewNews|BackgroundNews|Scholarly)?Article|PressRelease|BlogPosting)$/i;
const STOP_WORDS = new Set('about after again also amid are been before being could from have into latest more news said says some than that their them there these they this those through today was were what when where which while will with would your'.split(' '));
const PROMOTIONAL = /^(?:(?:also|further|related)[:\s]+(?:read|reading|watch|coverage)|read (?:also|more|next|our|the full)|sign up|subscribe|follow us|join our|share this|disclaimer:|advertisement(?:\s|$)|all rights reserved|nothing (?:on this site|in this article)|the opinions expressed|this (?:article|post) (?:is for informational purposes|first appeared)|click here|(?:last )?updated\s*[:(]|editor[’']?s note\s*:)/iu;
const ROUNDUP = /\b(?:digest|roundup|round[- ]up|top (?:weekly |daily )?(?:crypto |bitcoin |market )?news)\b/i;
const GENERIC_HEADING = /^(?:contents|table of contents|overview|introduction|in brief|key takeaways|summary|conclusion|final thoughts|related (?:articles|coverage)|frequently asked questions|faqs|more (?:from us|news)|markets overview)\b/i;
const CONTEXT_WORD = /^(?:it|they|he|she|this|these|that|those|however|meanwhile|in addition|as a result)\b/i;
const PRIOR_CONTEXT = /^(?:following|after|during|ahead of|in response to|as part of)\b[^,]{8,158},\s+/i;
const QUALIFIED_STATEMENT = /\b(?:allege[ds]?|could|claimed|may|might|reportedly|said|suggested|uncertain|would|never|denied|according)\b/i;

function decodeText(value) {
  return value.replace(/&(#x[\da-f]{1,6}|#\d{1,7}|[a-z][a-z\d]{1,15});/gi, (match, entity) => {
    if (entity[0] !== '#') return Object.hasOwn(ENTITIES, entity.toLowerCase()) ? ENTITIES[entity.toLowerCase()] : match;
    const hex = entity[1].toLowerCase() === 'x';
    const code = Number.parseInt(entity.slice(hex ? 2 : 1), hex ? 16 : 10);
    return code > 0 && code <= 0x10ffff && !(code >= 0xd800 && code <= 0xdfff) ? String.fromCodePoint(code) : ' ';
  });
}

function cleanText(value) {
  return decodeText(value).replace(/[\u0000-\u001f\u007f\u200b-\u200f\u202a-\u202e\u2066-\u2069]/g, ' ').replace(/\s+/g, ' ').trim();
}

function words(value) {
  return value.match(WORD) || [];
}

function keywords(value) {
  return new Set(words(value.toLowerCase()).filter(word => word.length > 2 && !STOP_WORDS.has(word)));
}

function normalizedHeadline(value) {
  return typeof value === 'string' ? words(cleanText(value).normalize('NFKC').toLowerCase()).join(' ') : '';
}

function attributes(markup) {
  const result = Object.create(null);
  const raw = markup.replace(/^<[\w:-]+\b/, '').slice(0, -1);
  for (const match of raw.matchAll(/([^\s"'<>/=\x60]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g)) {
    const name = match[1].toLowerCase();
    if (USED_ATTRIBUTES.has(name) && !Object.hasOwn(result, name)) result[name] = decodeText(match[2] ?? match[3] ?? match[4] ?? '');
  }
  return result;
}

function bodyRank(tag, attrs, classes, hostname) {
  if (/\barticlebody\b/i.test(attrs.itemprop || '')) return 100;
  const publisher = hostname.replace(/^www\./, '');
  if ((publisher === 'u.today' && classes.includes('article__content')) ||
      (publisher === 'cointelegraph.com' && classes.includes('ct-prose')) ||
      (publisher === 'decrypt.co' && classes.includes('post-content')) ||
      (publisher === 'bitcoinmagazine.com' && classes.includes('tdb_single_content')) ||
      (publisher === 'sec.gov' && classes.includes('field--name-body')) ||
      (publisher === 'cnbc.com' && classes.includes('articlebody-articlebody')) ||
      (publisher === 'coinbureau.com' && classes.includes('overflow-x-auto') && classes.includes('wrap-break-word'))) return 95;
  if (classes.some(token => BODY_CLASS.test(token)) || BODY_CLASS.test(attrs.id || '')) return 80;
  if (tag === 'article') return 20;
  return tag === 'main' || attrs.role === 'main' ? 10 : 0;
}

function blockedElement(tag, attrs, classes) {
  return HIDDEN_TAGS.has(tag) || Object.hasOwn(attrs, 'hidden') || Object.hasOwn(attrs, 'inert') ||
    attrs['aria-hidden'] === 'true' || /(?:^|;)\s*(?:display\s*:\s*none|visibility\s*:\s*hidden)\b/i.test(attrs.style || '') ||
    classes.some(token => NON_EDITORIAL_CLASS.test(token));
}

function dateString(raw) {
  if (typeof raw !== 'string' || !/^\d{4}-\d{2}-\d{2}/.test(raw)) return '';
  const timestamp = Date.parse(raw);
  return Number.isFinite(timestamp) ? new Date(timestamp).toISOString() : '';
}

function parseMarkup(html, hostname) {
  const markup = /<!--|<(\/?)([a-z][\w:-]*)(?=[\s/>])(?:[^"'<>]|"[^"]*"|'[^']*')*>/gi;
  const stack = [], regions = [], schema = [], meta = new Map(), headlines = [];
  let title = '', position = 0, accessWall = false;
  const finish = frame => {
    if (!frame.ownsCapture) return;
    const text = cleanText(frame.capture.parts.join(''));
    if (!text) return;
    if (frame.tag === 'h1') headlines.push(text.slice(0, 500));
    else if (HEADING_TAGS.has(frame.tag)) frame.region?.headings.push({title: text, index: frame.region.blocks.length,
      directIndex: frame.region.directBlocks.length});
    else if (frame.region && frame.region.blocks.length < 250) frame.region.blocks.push(text);
  };
  const finishDirect = region => {
    if (!region?.directText) return;
    const text = cleanText(region.directText);
    if (text && region.directBlocks.length < 250) region.directBlocks.push(text);
    region.directText = '';
  };
  const append = text => {
    const parent = stack.at(-1);
    if (!parent || parent.hidden) return;
    if (parent.capture && parent.capture.length < 65_536) {
      parent.capture.parts.push(text.slice(0, 65_536 - parent.capture.length));
      parent.capture.length += text.length;
    } else if (!parent.capture && parent.region && parent.region.directText.length < 65_536) {
      parent.region.directText += text.slice(0, 65_536 - parent.region.directText.length);
    }
  };
  const closeAt = index => {
    while (stack.length > index) finish(stack.pop());
  };

  for (let match; (match = markup.exec(html));) {
    append(html.slice(position, match.index));
    position = markup.lastIndex;
    if (match[0] === '<!--') {
      const end = html.indexOf('-->', position);
      position = markup.lastIndex = end < 0 ? html.length : end + 3;
      continue;
    }
    const tag = match[2].toLowerCase();
    if (match[1]) {
      const index = stack.findLastIndex(frame => frame.tag === tag);
      if (BLOCK_TAGS.has(tag) && !stack.at(-1)?.hidden) finishDirect(stack.at(-1)?.region);
      if (index >= 0) closeAt(index);
      continue;
    }
    const attrs = attributes(match[0]);
    if (RAW_TAGS.has(tag)) {
      const rawEnd = new RegExp('</' + tag + '\\s*>', 'gi');
      rawEnd.lastIndex = position;
      const end = rawEnd.exec(html);
      const text = end ? html.slice(position, end.index) : '';
      position = markup.lastIndex = end ? rawEnd.lastIndex : html.length;
      if (tag === 'title') title = cleanText(text);
      if (tag === 'script' && /^application\/ld\+json(?:;|$)/i.test(attrs.type || '') && text.length <= 450_000 && schema.length < 20) {
        try { schema.push(JSON.parse(text)); } catch { /* Skip malformed structured data. */ }
      }
      continue;
    }
    if (tag === 'meta') {
      const key = (attrs.property || attrs.name || attrs.itemprop || '').toLowerCase();
      if (key && attrs.content) {
        if (key === 'robots' || key === 'blockbrief') meta.set(key, [meta.get(key), cleanText(attrs.content)].filter(Boolean).join(', '));
        else if (!meta.has(key)) meta.set(key, cleanText(attrs.content));
      }
    }
    if (tag === 'br') {
      const parent = stack.at(-1);
      if (parent?.capture) append(' ');
      else if (!parent?.hidden) finishDirect(parent?.region);
    }
    if (VOID_TAGS.has(tag) || /\/>$/.test(match[0])) continue;
    if (BLOCK_TAGS.has(tag)) {
      if (!stack.at(-1)?.hidden) finishDirect(stack.at(-1)?.region);
      const lastParagraph = stack.findLastIndex(frame => frame.tag === 'p');
      if (lastParagraph >= 0) closeAt(lastParagraph);
    }
    if (tag === 'li' && stack.at(-1)?.tag === 'li') closeAt(stack.length - 1);
    if (stack.length >= 140) continue;

    const parent = stack.at(-1);
    const classes = (attrs.class || '').toLowerCase().split(/\s+/);
    const hidden = Boolean(parent?.hidden || blockedElement(tag, attrs, classes));
    if (!hidden && (classes.some(token => PAYWALL_CLASS.test(token)) || attrs.id === 'challenge-form' ||
        /^(?:true|1)$/i.test(attrs['data-paywall'] || ''))) accessWall = true;

    const rank = hidden ? 0 : bodyRank(tag, attrs, classes, hostname);
    let region = parent?.region;
    if (rank > (region?.rank || 0) && regions.length < 80) {
      region = {rank, blocks: [], headings: [], directText: '', directBlocks: [], pubDate: ''};
      regions.push(region);
    }
    if (!hidden && tag === 'time' && region && !region.pubDate) region.pubDate = dateString(attrs.datetime);

    const captureHere = !hidden && (tag === 'h1' || (region && (TEXT_TAGS.has(tag) || HEADING_TAGS.has(tag))));
    const frame = {tag, hidden, region, ownsCapture: captureHere, capture: hidden ? undefined : parent?.capture};
    if (captureHere) frame.capture = {parts: [], length: 0};
    stack.push(frame);
  }
  append(html.slice(position));
  closeAt(0);
  for (const region of regions) finishDirect(region);
  return {title, headlines, meta, schema, regions, accessWall};
}

function articleSchemas(nodes) {
  const articles = [];
  const list = [...nodes];
  for (let visited = 0; list.length && articles.length < 30 && visited < 500; visited++) {
    const entry = list.shift();
    if (Array.isArray(entry)) {
      list.push(...entry.slice(0, 60));
      continue;
    }
    if (!entry || typeof entry !== 'object') continue;
    if ([entry['@type']].flat().some(type => typeof type === 'string' && PUBLICATION_TYPE.test(type))) articles.push(entry);
    for (const key of ['@graph', 'mainEntity']) {
      if (entry[key] && typeof entry[key] === 'object') list.push(entry[key]);
    }
  }
  return articles;
}

function comparableArticleUrl(value, base) {
  if (value && typeof value === 'object') value = value['@id'] || value.url;
  if (typeof value !== 'string' || value.startsWith('#')) return '';
  try {
    const url = new URL(value, base);
    return url.hostname.replace(/^www\./, '') + url.pathname.replace(/\/+$/, '');
  } catch {
    return '';
  }
}

function pickSchema(nodes, url, visibleTitles) {
  const articles = articleSchemas(nodes);
  const destination = comparableArticleUrl(url, url);
  const urls = item => [item.url, item.mainEntityOfPage, item['@id']].map(value => comparableArticleUrl(value, url)).filter(Boolean);
  const titles = new Set(visibleTitles.map(normalizedHeadline).filter(Boolean));
  return articles.find(item => urls(item).includes(destination)) ||
    articles.find(item => titles.has(normalizedHeadline(item.headline)));
}

function isRestricted(article) {
  const restricted = value => value === false || /^(?:false|0)$/i.test(String(value).trim());
  return restricted(article?.isAccessibleForFree) || [article?.hasPart].flat().some(part => restricted(part?.isAccessibleForFree));
}

function limitsSnippets(meta) {
  const directives = [meta.get('robots'), meta.get('blockbrief')].filter(Boolean).join(', ');
  return /\b(?:nosnippet|noai)\b/i.test(directives) ||
    [...directives.matchAll(/\bmax-snippet:\s*(\d+)/gi)].some(match => Number(match[1]) < 1000);
}

function cleanedParagraphs(blocks) {
  const collected = [];
  const seen = new Set();
  let length = 0;
  for (const block of blocks) {
    const text = cleanText(block);
    if (text.length < 24 || PROMOTIONAL.test(text)) continue;
    const key = words(text.toLowerCase()).join(' ');
    if (seen.has(key)) continue;
    seen.add(key);
    collected.push(text);
    length += words(text).length;
    if (length >= MAX_BODY_WORDS) break;
  }
  const material = collected.filter(text => /[.!?]["'’”)\]]?$/u.test(text));
  return length >= MIN_BODY_WORDS && (material.length >= 3 ||
    (material.length >= 1 && sentences(collected.join('\n')).length >= 5)) ? collected : null;
}

function schemaParagraphs(body) {
  if (typeof body !== 'string' || body.length > 300_000) return null;
  const paragraphs = body.replace(/<(?:script|style|template)\b[^>]*>[\s\S]*?<\/(?:script|style|template)>/gi, ' ')
    .replace(/<\/(?:div|li|p|blockquote)>|<br\s*\/?>/gi, '\n').replace(/<[^>]+>/g, ' ').split(/\n+/);
  return cleanedParagraphs(paragraphs);
}

function regionSections(region, paragraphs, direct) {
  const body = new Set(paragraphs);
  const blocks = direct ? region.directBlocks : region.blocks;
  const indexKey = direct ? 'directIndex' : 'index';
  return region.headings
    .map((heading, offset, headings) => ({
      title: heading.title,
      paragraphs: blocks.slice(heading[indexKey], headings[offset + 1]?.[indexKey]).filter(block => body.has(block))
    }))
    .filter(section => section.paragraphs.length && !PROMOTIONAL.test(section.title) && !GENERIC_HEADING.test(section.title));
}

export function extractFeedParagraphs(html, preview = false) {
  if (typeof html !== 'string' || !html.length || html.length > 300_000) return null;
  if (!/<(?:p|div|section|article|li|blockquote|br)\b/i.test(html)) return schemaParagraphs(html);
  const {regions, accessWall} = parseMarkup('<article itemprop="articleBody">' + html + '</article>', '');
  const region = regions[0];
  if (accessWall || !region) return null;
  if (preview) return region.blocks.length ? region.blocks : region.directBlocks;
  return cleanedParagraphs(region.blocks) || cleanedParagraphs(region.directBlocks);
}

export function isBitcoinMagazineVideo(link) {
  if (link instanceof URL) link = link.href;
  return typeof link === 'string' && /^https:\/\/(?:www\.)?bitcoinmagazine\.com\/videos\/[^/?#]+\/?(?:[?#]|$)/i.test(link);
}

export function videoPreview(blocks, title = '') {
  const headline = normalizedHeadline(title);
  const picked = [];
  let remaining = MAX_BRIEF_WORDS;
  for (const block of blocks) {
    const text = cleanText(block);
    const normalized = normalizedHeadline(text);
    if (normalized === headline || normalized === 'bitcoin magazine ' + headline ||
        PROMOTIONAL.test(text) || /(?:^|\s)(?:partnership enquiries|customized sponsorships|partner with us|chapters\s*:|\d{1,2}:\d{2}\s)/i.test(text)) continue;
    for (const sentence of sentences(text)) {
      const candidate = sentence.trim();
      const length = words(candidate).length;
      if (length < 7 || length > remaining || picked.includes(candidate)) continue;
      picked.push(candidate);
      remaining -= length;
      if (picked.length === 3) return picked;
    }
  }
  return picked;
}

export function normalizeVideoStory(story) {
  if (!isBitcoinMagazineVideo(story.link)) return story;
  const {articleSummary, videoPreview: preview, ...details} = story;
  const editorial = videoPreview(preview || articleSummary || [], story.title);
  return editorial.length ? {...details, videoPreview: editorial} : details;
}

export function extractArticle(html, url) {
  if (typeof html !== 'string' || !html.length || html.length > MAX_HTML_LENGTH) return null;
  let hostname;
  try { hostname = new URL(url).hostname; } catch { return null; }
  const {title, headlines, meta, schema, regions, accessWall} = parseMarkup(html, hostname);
  const visibleTitle = headlines[0] || meta.get('og:title') || '';
  const article = pickSchema(schema, url, [headlines[0], meta.get('og:title')]);
  const wallTitle = /^(?:access denied|attention required|checking your browser|just a moment|page not found|please verify|verify you are human|request blocked|403 forbidden|404(?:\s|$)|sign in to continue|subscribe to continue)\b/i;
  if (accessWall || limitsSnippets(meta) || isRestricted(article) || isRestricted({isAccessibleForFree: meta.get('isaccessibleforfree')}) ||
      wallTitle.test(title) || wallTitle.test(visibleTitle)) return null;

  const headline = (typeof article?.headline === 'string' && cleanText(article.headline)) || visibleTitle;
  if (!headline) return null;
  const published = dateString(article?.datePublished) || dateString(meta.get('article:published_time')) ||
    dateString(meta.get('datepublished')) || dateString(meta.get('date'));
  const structured = schemaParagraphs(article?.articleBody);
  const typedArticle = article || (meta.get('og:type') || '').toLowerCase() === 'article';
  const strongestRank = Math.max(0, ...regions.map(region => region.rank));
  const titleText = headline.slice(0, 500);
  const structuredWords = structured ? words(structured.join(' ')).length : 0;
  for (const region of regions.sort((a, b) => b.rank - a.rank || b.blocks.length - a.blocks.length)) {
    if (region.rank < strongestRank || (region.rank <= 20 && !typedArticle && !(region.rank === 20 && published))) continue;
    if (isBitcoinMagazineVideo(url)) {
      const paragraphs = videoPreview(region.blocks, headline);
      if (paragraphs.length) return {title: titleText, pubDate: published || region.pubDate, paragraphs};
    }
    const blocks = cleanedParagraphs(region.blocks);
    const paragraphs = blocks || cleanedParagraphs(region.directBlocks);
    if (!paragraphs) continue;
    const sections = regionSections(region, paragraphs, !blocks);
    if (structured && words(paragraphs.join(' ')).length < structuredWords &&
        !(ROUNDUP.test(headline) && sections.length >= 2)) continue;
    return {title: titleText, pubDate: published || region.pubDate, paragraphs, sections};
  }
  return structured ? {title: titleText, pubDate: published, paragraphs: structured} : null;
}

function overlap(left, right) {
  if (!left.size || !right.size) return 0;
  let shared = 0;
  for (const word of left) if (right.has(word)) shared++;
  return shared / Math.min(left.size, right.size);
}

function repetitive(left, right) {
  let shared = 0;
  for (const word of left) if (right.has(word)) shared++;
  return shared > 0 && shared / (left.size + right.size - shared) >= 0.65;
}

function sentences(text) {
  const sentences = [];
  const segments = SEGMENTER ? Array.from(SEGMENTER.segment(text), item => item.segment) :
    text.replace(/([.!?]["'’”)\]]*)(?:[ \t]+|$)/gu, '$1\n').split('\n').filter(Boolean);
  for (const segment of segments) {
    // ICU sometimes separates an English abbreviation from the following date.
    if (sentences.length && /\b(?:Jan|Feb|Mar|Apr|Jun|Jul|Aug|Sep|Sept|Oct|Nov|Dec|Dr|Mr|Mrs|Ms|St|vs|Inc|Corp)\.\s*$/.test(sentences.at(-1))) {
      sentences[sentences.length - 1] = sentences.at(-1).trimEnd() + ' ' + segment.trimStart();
    } else {
      sentences.push(segment);
    }
  }
  return sentences;
}

function sentenceCandidates(articleSentences, titleTerms, wordBudget) {
  return articleSentences.flatMap((segment, index) => {
    const text = segment.trim();
    const length = words(text).length;
    const terms = keywords(text);
    if (length < 7 || length > Math.min(38, wordBudget) || !/[.!?]["'’”)\]]?$/u.test(text) ||
        PROMOTIONAL.test(text) || (text.match(/"/g) || []).length % 2) return [];
    if (titleTerms.size >= 4 && terms.size === titleTerms.size && overlap(terms, titleTerms) === 1) return [];
    const contextPenalty = CONTEXT_WORD.test(text) ? 1.5 : 0;
    const specificity = /\b\d[\d,.]*\b|[$€£]|[%]/u.test(text) ? 0.6 : 0;
    const score = overlap(titleTerms, terms) * 2 + specificity - contextPenalty;
    return [{index, text, length, terms, score}];
  });
}

function shortenLead(text, budget) {
  const core = text.replace(PRIOR_CONTEXT, '');
  if (words(core).length <= budget) return core;
  const boundary = core.match(/,\s+(?=with accompanying|along with)/i)?.index;
  // Mark an omitted tail. Do not cut in the middle of a clause.
  return boundary && words(core.slice(0, boundary)).length <= budget ? core.slice(0, boundary) + '…' : '';
}

function leadHighlights(segment, titleTerms, budget) {
  const text = segment.trim();
  if (!text || CONTEXT_WORD.test(text) || PROMOTIONAL.test(text) || !/[.!?]["'’”)\]]?$/u.test(text) ||
      (text.match(/"/g) || []).length % 2 || overlap(titleTerms, keywords(text)) < 0.27 || words(text).length < 9) return [];
  const highlight = passage => ({
    index: 0, text: passage.charAt(0).toUpperCase() + passage.slice(1), length: words(passage).length, terms: keywords(passage)
  });
  const wordsInLead = words(text).length;
  const shortBudget = Math.min(budget - 7, 38);
  if (wordsInLead > shortBudget || wordsInLead >= 32) {
    const split = /\s+after\s+(?=(?:an?|the)\s+[\p{L}-]+\s+(?:caused|triggered|led to|resulted in)\b)/iu.exec(text);
    if (split && wordsInLead <= budget + 1 && !QUALIFIED_STATEMENT.test(text.slice(0, split.index))) {
      const first = highlight(text.slice(0, split.index).replace(/,$/, '') + '.');
      const second = highlight(text.slice(split.index + split[0].length));
      if (first.length >= 7 && second.length >= 7 && first.length + second.length <= budget) return [first, second];
    }
    const shorter = shortenLead(text, shortBudget);
    if (shorter && overlap(titleTerms, keywords(shorter)) >= 0.27) return [highlight(shorter)];
    if (wordsInLead > Math.min(budget, 42)) return [];
  }
  return [highlight(text)];
}

function summarizeSections(sections, titleTerms, wordBudget) {
  const subjects = sections.slice(0, 12).map(section => ({
    title: section.title,
    body: section.paragraphs.join('\n'),
    terms: keywords(section.title),
    length: words(section.title).length
  })).filter(section => section.length >= 3 && section.length <= 23 && section.terms.size >= 2);
  if (subjects.length < 2) return [];
  const count = Math.min(wordBudget >= 66 ? 4 : 3, subjects.length);
  let remaining = wordBudget;
  const selected = [];
  for (const section of subjects) {
    if (selected.length >= count) break;
    const limit = Math.floor(remaining / (count - selected.length));
    const sentencesInSection = sentenceCandidates(sentences(section.body), titleTerms, Math.min(remaining, limit + 5));
    const informative = sentencesInSection.filter(candidate => overlap(candidate.terms, section.terms) >= 0.35)
      .sort((a, b) => (b.score + overlap(b.terms, section.terms) * 2 - b.index * 0.14) -
        (a.score + overlap(a.terms, section.terms) * 2 - a.index * 0.14));
    const matching = informative.find(candidate => candidate.length <= limit);
    const choice = matching || (section.length <= limit && {text: section.title, length: section.length, terms: section.terms});
    if (!choice || selected.some(candidate => repetitive(candidate.terms, choice.terms))) continue;
    selected.push(choice);
    remaining -= choice.length;
  }
  return selected.length >= 2 ? selected.map(({text}) => text) : [];
}

export function summarizeArticle(paragraphs, title = '', sections = []) {
  const material = cleanedParagraphs(paragraphs);
  if (!material) return [];
  const titleTerms = keywords(title);
  const combined = material.join('\n');
  const wordBudget = Math.min(MAX_BRIEF_WORDS, Math.floor(words(combined).length * 0.23));
  if (ROUNDUP.test(title)) {
    const sectionSummary = summarizeSections(sections, titleTerms, wordBudget);
    if (sectionSummary.length) return sectionSummary;
  }
  const articleSentences = sentences(combined);
  const picked = leadHighlights(articleSentences[0], titleTerms, wordBudget);
  const candidates = sentenceCandidates(articleSentences, titleTerms, wordBudget).filter(candidate => !picked.length || candidate.index > 0);
  const slots = Math.min(wordBudget >= 63 ? 4 : 3, articleSentences.length);
  const ranges = Array.from({length: slots}, (_, index) => candidates
    .filter(candidate => Math.min(slots - 1, Math.floor(candidate.index * slots / articleSentences.length)) === index)
    .sort((a, b) => b.score - a.score || a.index - b.index));
  const missed = [];
  let remaining = wordBudget - picked.reduce((total, item) => total + item.length, 0);
  const choose = (range, limit) => {
    const best = range.find(candidate => candidate.length <= limit &&
      !picked.some(previous => repetitive(candidate.terms, previous.terms)));
    if (!best) return false;
    picked.push(best);
    remaining -= best.length;
    return true;
  };
  for (const [index, range] of ranges.entries()) {
    if (picked.length >= slots) break;
    const future = ranges.slice(index).filter(bucket => bucket.length).length;
    if (!choose(range, Math.min(remaining, Math.floor(remaining / Math.max(1, future)) + 4))) missed.push(range);
  }
  for (const range of missed) {
    if (picked.length >= slots) break;
    choose(range, remaining);
  }
  return picked.sort((a, b) => a.index - b.index).map(({text}) => text);
}
