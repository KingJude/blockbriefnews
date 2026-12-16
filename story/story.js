(() => {
  'use strict';

  const publisherHosts = [
    'coindesk.com', 'decrypt.co', 'cointelegraph.com', 'cnbc.com', 'coingape.com',
    'bitcoinmagazine.com', 'u.today', 'coinbureau.com', 'sec.gov'
  ];
  const byId = id => document.getElementById(id);

  function publisherUrl(value) {
    try {
      const url = new URL(value);
      if (url.protocol !== 'https:' || url.username || url.password || url.port) return null;
      return publisherHosts.some(host => url.hostname === host || url.hostname.endsWith('.' + host)) ? url : null;
    } catch {
      return null;
    }
  }

  function showOriginal(url, publisher = '') {
    const link = byId('story-original');
    link.href = url.href;
    if (publisher) link.textContent = 'Read original at ' + publisher + ' →';
    byId('story-source').hidden = false;
  }

  function showStory(brief) {
    const publisher = typeof brief.source === 'string' ? brief.source : '';
    const published = new Date(brief.pubDate || '');
    const dated = Number.isFinite(published.getTime());
    const summary = Array.isArray(brief.summary) ? brief.summary
      .filter(paragraph => typeof paragraph === 'string' && paragraph.trim()).slice(0, 4) : [];
    const status = byId('brief-status');
    if (!summary.length) status.textContent = 'A brief is unavailable for this story.';
    else if (brief.coverage === 'article') status.textContent = 'Selected excerpts from the publisher’s article.';
    else if (brief.coverage === 'video-preview') status.textContent = 'Based on the publisher’s video description.';
    else status.textContent = 'Based on the publisher’s feed description.';

    const content = byId('story-summary');
    for (const excerpt of summary) {
      const paragraph = document.createElement('p');
      paragraph.textContent = excerpt;
      content.append(paragraph);
    }
    content.hidden = !summary.length;

    const category = byId('story-category');
    category.textContent = typeof brief.category === 'string' ? brief.category : '';
    category.hidden = !category.textContent;
    document.title = brief.title + ' | BlockBrief';
    byId('story-title').textContent = brief.title;
    byId('story-publisher').textContent = publisher;
    byId('story-meta').hidden = !publisher && !dated;
    byId('story-date-separator').hidden = !publisher || !dated;
    const date = byId('story-date');
    date.hidden = !dated;
    if (dated) {
      date.dateTime = published.toISOString();
      date.textContent = published.toLocaleString(document.documentElement.lang || undefined);
    }

    byId('story-article').hidden = false;
    byId('story-status').hidden = true;
    const link = publisherUrl(brief.link);
    if (link) showOriginal(link, publisher);
  }

  async function load() {
    const main = byId('story');
    const status = byId('story-status');
    const original = publisherUrl(new URLSearchParams(location.search).get('u'));
    try {
      if (!original) {
        status.textContent = 'This story link is unavailable.';
        return;
      }
      showOriginal(original);
      const query = new URLSearchParams({u: original.href});
      const response = await fetch('/api/brief?' + query, {signal: AbortSignal.timeout(20000)});
      if (!response.ok && response.status !== 404) throw new Error('Brief unavailable');
      const brief = await response.json();
      if (typeof brief?.title === 'string' && brief.title.trim()) {
        showStory(brief);
      } else if (response.status === 404) {
        status.textContent = 'A brief is unavailable for this story.';
      } else {
        throw new Error('Invalid brief');
      }
    } catch {
      status.textContent = 'The BlockBrief brief is temporarily unavailable.';
    } finally {
      main.setAttribute('aria-busy', 'false');
    }
  }

  load();
})();
