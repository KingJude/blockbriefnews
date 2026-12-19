'use strict';
const {test} = require('node:test');
const assert = require('node:assert/strict');
const {readFileSync} = require('node:fs');
const path = require('node:path');
const wrap = import('../cloudflare/production/detection-shell-v1.mjs');
const root = 'https://blockbriefnews.com';
const policy = "default-src 'self'; script-src 'self' 'sha256-aabbcc='; object-src 'none'";
async function result(url='/', options={}) {
  const {withDetectionShell} = await wrap;
  const req = new Request(new URL(url, root), {method: options.method || 'GET',
    headers: {'If-Modified-Since':'Wed, 02 Dec 2026 16:30:00 GMT','If-None-Match':'"test"'}});
  const h = new Headers({'Content-Type':options.type || 'text/html; charset=UTF-8',
    'Last-Modified':'Wed, 02 Dec 2026 16:30:00 GMT',ETag:'"test"', 'Content-Security-Policy': options.csp ?? policy});
  const source = new Response(options.method === 'HEAD' ? null : 'article', {status:options.status || 200, headers:h});
  let input;
  const app=withDetectionShell({fetch(request) {input=request;return source;}});
  const response=await app.fetch(req,{}, {});
  return {response,source,input,req};
}
test('preserves existing pins, sets nonces per HTML response and prevents cache mixing', async()=>{
  const a=await result('/?category=markets');
  const b=await result('/index.html');
  const values=[];
  for (const {response,input} of [a,b]) {
    const csp=response.headers.get('content-security-policy');
    assert.match(csp,/script-src 'self' 'sha256-aabbcc=' 'nonce-[A-Za-z0-9+/]{32}'; object-src 'none'/);
    assert.equal(csp.replace(/ 'nonce-[^']+'/g,''),policy);
    values.push(csp);
    assert.equal(await response.text(),'article');
    assert.equal(response.headers.get('Cache-Control'),'private, no-store');
    assert.equal(response.headers.get('CDN-Cache-Control'),'no-store');
    for(const k of ['etag','last-modified'])assert.equal(response.headers.has(k),false);
    for(const k of ['if-none-match','if-modified-since'])assert.equal(input.headers.has(k),false);
  }
  assert.notEqual(...values);
});
test('HEAD returns a protected header with no response body',async()=>{
  const {response}=await result('/',{method:'HEAD'});
  assert.match(response.headers.get('content-security-policy'),/'nonce-/);
  assert.equal(response.body,null);
});
test('retains an existing nonce exactly once',async()=>{
  const csp=policy.replace('script-src',"script-src 'nonce-abcdefghijklmnopqrstuvwx'");
  assert.equal((await result('/',{csp})).response.headers.get('Content-Security-Policy'),csp);
});
for(const [url,method] of [['/api/news','GET'],['/api/crypto-ticker','GET'],['/api/brief','GET'],['/assets/news.js','GET'],['/','POST'],['https://www.blockbriefnews.com/','GET'],['https://vault.solanadex.io/','GET']]) {
  test(method+' '+url+' passes through unchanged',async()=>{
    const {response,source,input,req}=await result(url,{method});
    assert.equal(response,source);
    assert.equal(input,req);
  });
}
test('skips error, JSON, and policies incompatible with nonce insertion',async()=>{
  for(const opts of [{status:503},{type:'application/json'},{csp:''},{csp:"script-src 'none'"},{csp:"script-src 'strict-dynamic'"},{csp:"script-src 'unsafe-inline'"}]){
    const {response,source}=await result('/',opts);
    assert.equal(response,source);
  }
});
test('public preview URLs stay disabled while existing entry and feed are retained',()=>{
  const text=readFileSync(path.join(__dirname,'..','wrangler.jsonc'),'utf8');
  const cfg=JSON.parse(text);
  assert.equal(cfg.preview_urls,false);
  assert.equal(cfg.workers_dev,true);
  assert.equal(cfg.main,'.cloudflare/production/sdex-mint-entry.mjs');
  assert.equal(cfg.services.find(s=>s.binding==='MARKET_FEED').service,'solanadex-main-production');
});
