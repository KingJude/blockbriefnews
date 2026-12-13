const version='20261115-sdex-mint';
const digest=async source=>[...new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(source)))].map(v=>v.toString(16).padStart(2,'0')).join('');
const matches=(header,etag)=>(header||'').split(',').some(value=>value.trim()==='*'||value.trim().replace(/^W\//,'')===etag);
const apply=(source,edits)=>{for(const [start,end,value]of [...edits].reverse())source=source.slice(0,start)+value+source.slice(end);return source;};
export function cleanWalletText(text) { return text; }

function alias(url,origin,paths) {
  try{const parsed=new URL(url,origin);if(parsed.origin!==origin||!paths.has(parsed.pathname))return url;parsed.pathname=aliasPath(parsed.pathname);return parsed.href;}catch{return url;}
}
const aliasPath=path=>path.replace(/(\.m?js)$/i,'-sdex-mint-20261115$1');
export function refreshWalletRefs(text,paths){for(const path of paths){const name=path.slice(path.lastIndexOf('/')+1),fresh=aliasPath(name);text=text.replaceAll(name,fresh);}return cleanWalletText(text);}
export function refreshWalletAssets(html,origin,paths) {
  const held=[];
  html=html.replace(/<script\b[^>]*\btype=["']importmap["'][^>]*>[\s\S]*?<\/script\s*>/gi,map=>{const key='<!--sdex-held-importmap-'+held.length+'-->';held.push({key,map});return key;});
  html=refreshWalletRefs(html,paths);
  for(const {key,map}of held)html=html.replace(key,map);
  const imports=Object.fromEntries([...paths].map(path=>[origin+path,alias(path,origin,paths)]));
  let found=false;
  html=html.replace(/(<script\b[^>]*\btype=["']importmap["'][^>]*>)([\s\S]*?)(<\/script\s*>)/gi,(whole,open,body,close)=>{
    let map;try{map=JSON.parse(body);}catch{return whole;}
    found=true;const original=map.imports||{};
    for(const [key,value]of Object.entries(original))if(typeof value==='string'){const destination=alias(value,origin,paths);original[key]=destination;const refreshedKey=alias(key,origin,paths);if(refreshedKey!==key)original[refreshedKey]=destination;}
    map.imports={...imports,...original};return open+JSON.stringify(map).replaceAll('<','\\u003c')+close;
  });
  if(!found&&paths.size){const nonce=/\bnonce=(["'])([^"']+)\1/i.exec(html)?.[2];html=html.replace(/<head\b[^>]*>/i,head=>head+'<script type="importmap"'+(nonce?' nonce="'+nonce+'"':'')+'>'+JSON.stringify({imports}).replaceAll('<','\\u003c')+'</script>');}
  return html.replace(/(<(?:script|link)\b[^>]*?\b(?:src|href)=)(["'])(.*?)\2/gi,(_,start,quote,url)=>start+quote+alias(url,origin,paths)+quote);
}

const base64=bytes=>btoa(String.fromCharCode(...bytes));
const integrity=sha=>'sha256-'+base64(Uint8Array.from(sha.match(/../g),pair=>parseInt(pair,16)));
const scriptHash=async(body,algorithm)=>algorithm+'-'+base64(new Uint8Array(await crypto.subtle.digest(algorithm.toUpperCase().replace('SHA','SHA-'),new TextEncoder().encode(body))));
const inlineScripts=html=>[...html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script\s*>/gi)].filter(match=>! /\bsrc\s*=/i.test(match[1]));
export async function refreshWalletSecurity(original,html,headers,origin,plans) {
  const replacements=new Map();
  html=html.replace(/<(?:script|link)\b[^>]*>/gi,tag=>{
    const src=/\b(?:src|href)\s*=(["'])(.*?)\1/i.exec(tag),sri=/\bintegrity\s*=(["'])(.*?)\1/i.exec(tag);
    if(!src||!sri)return tag;
    let url;try{url=new URL(src[2],origin);}catch{return tag;}
    if(url.origin!==origin)return tag;
    const plan=plans.get(url.pathname);if(!plan)return tag;
    const next=integrity(plan.sha256);for(const old of sri[2].split(/\s+/))replacements.set(old,next);
    return tag.replace(sri[0],'integrity='+sri[1]+next+sri[1]);
  });
  const before=inlineScripts(original),after=inlineScripts(html);
  const hasMap=before.some(match=>/\btype\s*=\s*["']importmap["']/i.test(match[1]));
  const inserted=!hasMap?after.find(match=>/\btype\s*=\s*["']importmap["']/i.test(match[1])):null;
  const paired=inserted?after.filter(match=>match!==inserted):after;
  if(before.length!==paired.length)throw Error('Inline script set changed unexpectedly');
  for(let i=0;i<before.length;i++)if(before[i][2]!==paired[i][2])for(const algorithm of ['sha256','sha384','sha512'])replacements.set(await scriptHash(before[i][2],algorithm),await scriptHash(paired[i][2],algorithm));
  for(const name of ['content-security-policy','content-security-policy-report-only']){
    let policy=headers.get(name);if(!policy)continue;
    for(const [old,next]of replacements)policy=policy.replaceAll("'"+old+"'","'"+next+"'");
    if(inserted){
      const token="'"+await scriptHash(inserted[2],'sha256')+"'",directive=/(^|;)\s*(script-src-elem|script-src)\s+([^;]*)/gi;
      const rules=[...policy.matchAll(directive)],selected=rules.find(match=>match[2]==='script-src-elem')||rules.find(match=>match[2]==='script-src');
      const fallback=/(?:^|;)\s*default-src\s+([^;]*)/i.exec(policy)?.[1]||"'none'";
      const sources=(selected?selected[3]:fallback).trim().split(/\s+/);
      // A new hash disables an existing effective unsafe-inline allowance.
      // Preserve that established policy; only strict policies need the map hash.
      const allowsInline=sources.includes("'unsafe-inline'")&&!sources.some(source=>/^'(?:nonce-|sha(?:256|384|512)-)/i.test(source)||source==="'strict-dynamic'");
      if(!allowsInline){
        if(selected)policy=policy.replace(selected[0],selected[0]+' '+token);
        else policy+='; script-src '+fallback.replace(/'none'/g,'').trim()+' '+token;
      }
    }
    headers.set(name,policy);
  }
  return html;
}

export function withMintAssets(worker,{sdk,patches={},staticAssets={},textPaths=[],oldMint,newMint}) {
  const cache=new Map(),paths=new Set([...Object.keys(patches),...Object.keys(staticAssets)]);if(sdk)paths.add('/solanadex-wallets.js');
  const aliases=new Map([...paths].map(path=>[aliasPath(path),path]));
  async function patchedAsset(request,env,ctx,plan,path) {
    const headers=new Headers(request.headers);headers.delete('if-none-match');headers.delete('if-modified-since');
    const target=new URL(request.url);target.pathname=path;
    const original=await worker.fetch(new Request(target.href,{method:'GET',headers}),env,ctx);
    if(original.status!==200)throw Error('Wallet asset returned unexpected status');
    const body=await original.text(),actual=await digest(body);
    if(actual!==plan.expectedSha256&&actual!==plan.sha256)throw Error('Wallet asset changed after review');
    const next=actual===plan.sha256?body:apply(body,plan.edits);
    if(await digest(next)!==plan.sha256)throw Error('Wallet asset verification failed');
    const outputHeaders=new Headers(original.headers);outputHeaders.delete('content-length');outputHeaders.delete('content-encoding');
    outputHeaders.set('content-type','application/javascript; charset=utf-8');outputHeaders.set('cache-control','public, max-age=0, must-revalidate');outputHeaders.set('etag','"'+plan.sha256+'"');outputHeaders.set('x-content-type-options','nosniff');
    return {body:next,headers:outputHeaders};
  }
  return {...worker,async fetch(request,env,ctx){
    const url=new URL(request.url),method=request.method;
    if(!['GET','HEAD'].includes(method))return worker.fetch(request,env,ctx);
    const path=aliases.get(url.pathname)||url.pathname,plan=patches[path],shared=sdk&&path==='/solanadex-wallets.js',fixed=shared?sdk:staticAssets[path];
    if(plan||fixed){
      const sha=fixed?fixed.sha256:plan.sha256,etag='"'+sha+'"';
      if(matches(request.headers.get('if-none-match'),etag))return new Response(null,{status:304,headers:{etag,'cache-control':'public, max-age=0, must-revalidate','x-content-type-options':'nosniff'}});
      let output;
      if(fixed)output={body:fixed.body,headers:new Headers({'content-type':fixed.type||'application/javascript; charset=utf-8','cache-control':'public, max-age=0, must-revalidate',etag,'x-content-type-options':'nosniff','strict-transport-security':'max-age=31536000'})};
      else{
        if(!cache.has(path)){const pending=patchedAsset(request,env,ctx,plan,path);cache.set(path,pending);pending.catch(()=>cache.delete(path));}
        output=await cache.get(path);
      }
      return new Response(method==='HEAD'?null:output.body,{headers:output.headers});
    }
    let upstreamRequest=request;
    if(request.headers.get('accept')?.includes('text/html')){const headers=new Headers(request.headers);headers.delete('if-none-match');headers.delete('if-modified-since');upstreamRequest=new Request(request,{headers});}
    const response=await worker.fetch(upstreamRequest,env,ctx);
    const type=response.headers.get('content-type')||'';
    if(method==='HEAD'||response.status!==200||!['text/html','text/x-component'].some(kind=>type.includes(kind)))return response;
    const original=await response.text();let seed=original;if(type.includes('text/html')&&textPaths.includes(url.pathname)&&oldMint&&newMint)seed=seed.replaceAll(oldMint,newMint);let html=type.includes('text/html')?refreshWalletAssets(seed,url.origin,paths):refreshWalletRefs(seed,paths);
    const headers=new Headers(response.headers);
    if(type.includes('text/html')){
      const plans=new Map();for(const [path,plan]of Object.entries({...patches,...staticAssets})){plans.set(path,plan);plans.set(aliasPath(path),plan);}if(sdk){plans.set('/solanadex-wallets.js',sdk);plans.set(aliasPath('/solanadex-wallets.js'),sdk);}
      html=await refreshWalletSecurity(original,html,headers,url.origin,plans);
    }
    if(html!==original){headers.delete('content-length');headers.delete('content-encoding');headers.delete('etag');}
    return new Response(html,{status:response.status,statusText:response.statusText,headers});
  }};
}
