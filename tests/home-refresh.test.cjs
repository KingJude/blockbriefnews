const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
const script = [...html.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/gi)].at(-1)[1];

function page(hidden = false) {
  let now = 1234567890000, delay;
  const events = {}, grid = {}, top = {}, status = {}, requests = [];
  const button = filter => ({
    dataset: {filter}, classList: {toggle() {}}, setAttribute() {},
    addEventListener(name, fn) { this[name] = fn; }
  });
  const buttons = ['all', 'solana', 'bitcoin'].map(button);
  const elements = {newsGrid:grid, topGrid:top, updatedText:status, refreshBtn:button()};
  const document = {
    hidden, getElementById: id => elements[id],
    querySelectorAll: () => buttons,
    addEventListener: (key, callback) => { events[key] = callback; }
  };
  const context = vm.createContext({
    document, window:document, URL, AbortSignal, Date:class extends Date { static now(){return now;} },
    setTimeout: (cb, ms) => { events.timer = cb; delay = ms; return 1; },
    clearTimeout: () => { delay = undefined; },
    fetch: url => new Promise(resolve => requests.push({url, resolve}))
  });
  vm.runInContext(script, context);
  return {grid, top, status, events, document, requests, buttons, refresh:elements.refreshBtn,
    elapse(ms) { now += ms; }, delay:() => delay,
    async finish(index, title, category='markets', ok=true) {
      const item = {title, link:'https://u.today/article-' + index, category, pubDate:new Date(now).toISOString()};
      requests[index].resolve({ok, json:async () => ({ok,items:[item]})});
      await new Promise(resolve => setImmediate(resolve));
    }
  };
}

test('homepage filters use the full topic feed, ignore late results and reuse recent selections', async () => {
  const p = page();
  await Promise.resolve();
  await p.finish(0, 'Market headline');
  p.buttons[1].click();
  p.buttons[1].click();
  p.buttons[2].click();
  await Promise.resolve();
  assert.deepEqual(p.requests.map(r=>r.url), ['/api/news','/api/news?topic=solana','/api/news?topic=bitcoin']);
  await p.finish(2, 'Bitcoin bulletin','bitcoin');
  await p.finish(1, 'Solana category-only story','solana');
  assert.match(p.grid.innerHTML,/Bitcoin bulletin/);
  assert.match(p.top.innerHTML,/Market headline/);
  p.buttons[1].click();
  assert.match(p.grid.innerHTML,/Solana category-only story/);
  await Promise.resolve();
  assert.equal(p.requests.length, 3);
  p.refresh.click();
  await Promise.resolve();
  await p.finish(4, '', 'solana', false);
  await p.finish(3, 'Market headline two');
  assert.match(p.grid.innerHTML,/Solana category-only story/);
  assert.match(p.status.textContent,/previously loaded/);
  assert.match(p.top.innerHTML,/Market headline two/);
});

test('homepage sleeps in background, resumes when overdue and avoids paired pageshow requests', async () => {
  const p = page(true);
  await Promise.resolve();
  assert.equal(p.requests.length,0);
  assert.equal(p.delay(),undefined);
  p.document.hidden = false;
  p.events.visibilitychange();
  p.events.pageshow();
  await Promise.resolve();
  assert.equal(p.requests.length,1);
  await p.finish(0,'First');
  p.document.hidden = true;
  p.events.visibilitychange();
  assert.equal(p.delay(), undefined);
  p.elapse(290000);
  p.document.hidden = false;
  p.events.visibilitychange();
  assert.equal(p.delay(), 10000);
  p.elapse(10000);
  p.events.timer();
  await Promise.resolve();
  await p.finish(1,'Second');
  assert.match(p.grid.innerHTML,/Second/);
  p.elapse(400000);
  p.events.pageshow();
  await Promise.resolve();
  assert.equal(p.requests.length,3);
});

test('all placeholder coins share the ticker image URLs', () => {
  const ticker = fs.readFileSync(path.join(__dirname,'..','crypto-ticker.js'), 'utf8');
  const icons = [...html.matchAll(/class="coin-icon" src="([^"]+)"/g)];
  assert.equal(icons.length,4);
  for (const [, src] of icons) assert.ok(ticker.includes("iconSrc: '" + src + "'"));
});

test('the world clock wakes on minute boundaries, sleeps while hidden and removes timers on disconnect', () => {
  let Clock, timer, delay, now = 1234567812345;
  const handlers = {};
  const element = () => ({setAttribute(){},addEventListener(){},append(){}});
  const document = {
    createElement:element,
    addEventListener(name, fn) { handlers[name] = fn; },
    removeEventListener(name, fn) { if (handlers[name] === fn) delete handlers[name]; }
  };
  const context = {document, Intl, URL, Date:class extends Date { static now(){return now;} },
    customElements:{get(){},define(name, value){ Clock = value; }},
    HTMLElement:class {attachShadow(){this.shadowRoot = element();}},
    setTimeout(fn, ms) {timer = fn; delay = ms; return 1;},
    clearTimeout(id) {if (id === 1) timer = undefined;}
  };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname,'..','world-clock.js'),'utf8'),context);
  const clock = new Clock();
  let ticks = 0;
  Object.assign(clock, {isConnected:true, render(){}, restoreInline(){}, tick(){ticks++;}});
  clock.connectedCallback();
  assert.equal(delay, 60000 - now % 60000);
  now += delay;
  timer();
  assert.equal(delay, 60000);
  assert.equal(ticks,2);
  document.hidden = true;
  handlers.visibilitychange();
  assert.equal(timer,undefined);
  document.hidden = false;
  handlers.visibilitychange();
  assert.equal(ticks,3);
  clock.disconnectedCallback();
  assert.equal(timer,undefined);
  assert.equal(handlers.visibilitychange,undefined);
});
