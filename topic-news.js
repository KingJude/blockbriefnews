(() => {
  'use strict';

  const topics = {
    bitcoin: ['Bitcoin', 'Bitcoin'],
    ethereum: ['Ethereum', 'Ethereum'],
    solana: ['Solana', 'Solana'],
    markets: ['Markets', 'market'],
    regulation: ['Regulation', 'regulation']
  };
  const englishPublishers = new Set([
    'Bitcoin Magazine', 'CNBC', 'Coin Bureau', 'CoinDesk', 'Cointelegraph',
    'Decrypt', 'SEC', 'U.Today'
  ]);
  const grid = document.getElementById('grid');
  const topic = grid?.dataset.newsTopic;
  if (!Object.hasOwn(topics, topic)) return;

  const [label, name] = topics[topic];
  const refreshMs = 300000;
  let lastAttempt = -Infinity, refreshTimer;
  let inProgress = false;
  let pendingItems;

  function element(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text) node.textContent = text;
    return node;
  }

  function notice(text, className = 'notice') {
    const message = element('div', className, text);
    message.setAttribute('role', 'status');
    return message;
  }

  function originalUrl(value) {
    try {
      const url = new URL(value);
      if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password) return null;
      return url;
    } catch {
      return null;
    }
  }

  function link(label, href, className) {
    const anchor = element('a', className, label);
    anchor.href = href;
    return anchor;
  }

  function age(publishedAt) {
    const seconds = (Date.now() - Date.parse(publishedAt)) / 1000;
    if (!Number.isFinite(seconds)) return '';
    if (seconds < 3600) return Math.max(1, Math.floor(seconds / 60)) + 'm ago';
    if (seconds < 86400) return Math.floor(seconds / 3600) + 'h ago';
    return Math.floor(seconds / 86400) + 'd ago';
  }

  function card(item, index) {
    const source = typeof item.source === 'string' ? item.source : '';
    const original = originalUrl(item.link);
    const brief = original?.protocol === 'https:' ? '/story/?u=' + encodeURIComponent(original.href) : '';
    const elapsed = age(item.pubDate);
    const metadata = element('div', 'meta');
    metadata.append(element('span', 'tag', label), element('span', '', [source, elapsed].filter(Boolean).join(' · ')));

    const headline = element('h2');
    headline.id = 'topic-headline-' + index;
    const href = brief || original?.href;
    if (href) headline.append(link(item.title, href));
    else headline.textContent = item.title;

    const article = element('article', 'card');
    article.append(metadata, headline);
    const description = typeof item.description === 'string' ? item.description : '';
    if (description) {
      const preview = element('p', '', description.slice(0, 190) + (description.length > 190 ? '…' : ''));
      if (englishPublishers.has(source)) preview.lang = 'en';
      article.append(preview);
    }
    if (englishPublishers.has(source)) headline.lang = 'en';

    if (original) {
      const actions = element('div', 'actions');
      const originalLink = link('Read original ↗', original.href, 'read');
      originalLink.target = '_blank';
      originalLink.rel = 'noopener noreferrer';
      originalLink.setAttribute('aria-describedby', headline.id);
      if (brief) {
        const briefLink = link('Open BlockBrief brief →', brief, 'brief');
        briefLink.setAttribute('aria-describedby', headline.id);
        actions.append(briefLink);
      }
      actions.append(originalLink);
      article.append(actions);
    }
    return article;
  }

  function show(items) {
    if (grid.contains(document.activeElement)) {
      pendingItems = items;
      grid.querySelector('.refresh-status')?.remove();
      return;
    }

    pendingItems = undefined;
    if (items.length) grid.replaceChildren(...items.map(card));
    else grid.replaceChildren(notice('No ' + name + ' headlines right now. Check back shortly.'));
  }

  async function load() {
    const now = Date.now();
    clearTimeout(refreshTimer);
    if (document.hidden) return;
    const elapsed = now - lastAttempt;
    if (elapsed >= 0 && elapsed < refreshMs) {
      refreshTimer = setTimeout(load, refreshMs - elapsed);
      return;
    }
    refreshTimer = setTimeout(load, refreshMs);
    if (inProgress) return;
    inProgress = true;
    lastAttempt = now;
    try {
      const response = await fetch('/api/news?topic=' + topic, {
        cache: 'no-store',
        signal: AbortSignal.timeout(12000)
      });
      if (!response.ok) throw new Error('Feed unavailable');
      const feed = await response.json();
      if (!feed.ok || !Array.isArray(feed.items)) throw new Error('Feed unavailable');
      const items = feed.items.filter(item => {
        if (!item || typeof item.title !== 'string') return false;
        const categories = Array.isArray(item.categories) ? item.categories : [item.category];
        return categories.includes(topic);
      }).slice(0, 24);
      show(items);
    } catch {
      pendingItems = undefined;
      if (!grid.querySelector('.card')) {
        grid.replaceChildren(notice('Live feed temporarily unavailable.'));
      } else if (!grid.querySelector('.refresh-status')) {
        grid.prepend(notice('Refresh unavailable. Showing previously loaded headlines.', 'notice refresh-status'));
      }
    } finally {
      inProgress = false;
    }
  }

  grid.querySelector('.notice').hidden = false;
  grid.addEventListener('focusout', () => queueMicrotask(() => {
    if (pendingItems && !grid.contains(document.activeElement)) show(pendingItems);
  }));
  document.addEventListener('visibilitychange', load);

  load();
})();
