// Optional manual upload format. Bundle edited text files with the Worker when
// retaining a verified existing static asset set. Normal builds are unchanged.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const {execFileSync} = require('node:child_process');
const root = path.resolve(__dirname,'..');
const source = path.join(root,'.cloudflare');
const destination = path.join(source,'retained');
const git = args => execFileSync('git',args,{cwd:root, maxBuffer:8*1024*1024});
const metadata = JSON.parse(fs.readFileSync(path.join(source,'metadata.json')));
const manifest = JSON.parse(fs.readFileSync(path.join(source,'manifest.json')));
const baseline = process.argv[2];
if (!/^[0-9a-f]{40}$/.test(baseline || '')) throw Error('Specify the Git commit for the retained static files');
const types = {'.js':'application/javascript','.css':'text/css','.html':'text/html'};
const files = {};
for (const pathname of Object.keys(manifest)) {
  const filename = pathname.slice(1);
  const content = fs.readFileSync(path.join(source,'public',filename));
  const original = git(['show', baseline + ':' + filename]);
  if (content.equals(original)) continue;
  const type = types[path.extname(filename)];
  if (!type || (type === 'text/html' && filename !== 'index.html') ||
      content.length > 64000 || !Buffer.from(content.toString()).equals(content)) {
    throw Error('Full asset upload required for ' + filename);
  }
  const hash = crypto.createHash('sha256').update(content).digest('hex');
  files[filename === 'index.html' ? '/' : pathname] = {
    body:content.toString(), type:type + '; charset=utf-8', etag:'"' + hash + '"'
  };
}
fs.rmSync(destination, {recursive:true,force:true});
fs.mkdirSync(destination);
for (const name of fs.readdirSync(source)) {
  if (name === 'production' || name.endsWith('.mjs')) {
    fs.cpSync(path.join(source,name),path.join(destination,name),{recursive:true});
  }
}
const entry = path.join(destination,'worker.mjs');
const sourceText = fs.readFileSync(entry,'utf8');
const fallback = 'response = await env.ASSETS.fetch(request);';
if (sourceText.split(fallback).length !== 2) throw Error('Check static asset routing before packing');
const changed = sourceText.replace(fallback,'response = localAsset(request, url) ?? await env.ASSETS.fetch(request);');
const runtime = `
const bundled = ${JSON.stringify(files)};
function localAsset(request, url) {
  const asset = bundled[url.pathname];
  if (!asset || !['GET','HEAD'].includes(request.method)) return null;
  const headers = {
    'Content-Type':asset.type, 'Cache-Control':'public, max-age=0, must-revalidate',
    'ETag':asset.etag
  };
  const match = request.headers.get('If-None-Match');
  if (url.pathname !== '/' && match?.split(',').some(tag =>
    tag.trim() === '*' || tag.trim().replace(/^W\\//,'') === asset.etag)) {
    return new Response(null, {status:304,headers});
  }
  return new Response(request.method === 'HEAD' ? null : asset.body, {headers});
}
`;
fs.writeFileSync(entry, changed + runtime);
delete metadata.assets;
delete metadata.observability; // Version upload leaves existing script settings intact.
metadata.keep_assets = true;
fs.writeFileSync(path.join(destination,'metadata.json'),JSON.stringify(metadata));
console.log('Bundled public paths',Object.keys(files));
