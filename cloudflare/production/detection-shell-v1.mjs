// Add a fresh CSP nonce for Cloudflare JavaScript Detections only on the public app shell.
const host = "blockbriefnews.com";
const paths = new Set(["/","/index.html"]);
const directive = /(^|;)\s*script-src\s+([^;,]+)/i;
export function withDetectionShell(app) {
  return {
    ...app,
    async fetch(request, env, ctx) {
      const url = new URL(request.url);
      if (url.hostname !== host || !paths.has(url.pathname) ||
          !['GET','HEAD'].includes(request.method)) return app.fetch(request,env,ctx);
      // Revalidation must not combine a new header and an old document.
      if (request.headers.has('if-none-match') || request.headers.has('if-modified-since')) {
        const headers = new Headers(request.headers);
        headers.delete('if-none-match');
        headers.delete('if-modified-since');
        request = new Request(request,{headers});
      }
      const response = await app.fetch(request,env,ctx);
      if (response.status !== 200 || !response.headers.get("Content-Type")?.toLowerCase().startsWith('text/html')) return response;
      const headers = new Headers(response.headers);
      let csp = headers.get('Content-Security-Policy') || '';

      const clause = directive.exec(csp);
      if (!clause || /'unsafe-inline'|'strict-dynamic'|'none'/i.test(clause[2])) return response;
      const existing = clause[2].match(/'nonce-([A-Za-z0-9+/_=-]{22,128})'/);
      const token = existing?.[1] || btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(24))));
      const append = (all) => all.trimEnd() + " 'nonce-" + token + "'";
      if (!existing) csp = csp.replace(directive, append);
      headers.set('Content-Security-Policy',csp);
      headers.set('Cache-Control','private, no-store');
      headers.set('CDN-Cache-Control','no-store');
      headers.delete('ETag');
      headers.delete('Last-Modified');

      return new Response(response.body, {headers});
    }
  };
}
