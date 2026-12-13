export const CSS_PATH = '/sdex-mobile-scroll-v1.css';
export const JS_PATH = '/sdex-mobile-scroll-v1.js';

export function withMobileScroll(original, assets) {
  let scriptIntegrity;
  async function integrity() {
    scriptIntegrity ??= crypto.subtle.digest('SHA-256', new TextEncoder().encode(assets[JS_PATH].body)).then(bytes => 'sha256-'+btoa(String.fromCharCode(...new Uint8Array(bytes))));
    return scriptIntegrity;
  }
  return {
    ...original,
    async fetch(request, env, ctx) {
      const url = new URL(request.url);
      const asset = assets[url.pathname];
      if (asset && (request.method === 'GET' || request.method === 'HEAD')) {
        return new Response(request.method === 'HEAD' ? null : asset.body, {
          headers: { 'Content-Type': asset.type, 'Cache-Control': 'public, max-age=3600', 'X-Content-Type-Options': 'nosniff' },
        });
      }
      const response = await original.fetch(request, env, ctx);
      if (request.method !== 'GET' || response.status !== 200 || !response.headers.get('Content-Type')?.toLowerCase().startsWith('text/html') || url.pathname.startsWith('/api/')) return response;
      const headers = new Headers(response.headers);
      const sri = await integrity();
      let nonce = '';
      const policy = headers.get('Content-Security-Policy');
      if (policy) {
        const directives = new Map(policy.split(';').map(s => s.trim().split(/\s+/)).filter(([name]) => name).map(([name,...sources]) => [name.toLowerCase(), sources]));
        const scriptName = directives.has('script-src-elem') ? 'script-src-elem' : 'script-src';
        const scripts = directives.get(scriptName) || directives.get('default-src') || [];
        nonce = scripts.map(source => source.match(/^'nonce-([\w+/=-]+)'$/)?.[1]).find(Boolean) || '';
        const allowsOrigin = sources => sources.includes("'self'") || sources.includes('*') || sources.includes(url.protocol) || sources.includes(url.origin) || sources.includes(url.origin+'/');
        function allow(name, current, source) {
          if (!current.includes(source)) directives.set(name, [...current.filter(value => value !== "'none'"), source]);
        }
        // Authorize only this reviewed external script. Keep strict-dynamic,
        // existing hashes/nonces and all connection/transaction policy intact.
        if (!nonce && (directives.has(scriptName) || directives.has('default-src'))) {
          if (scripts.includes("'strict-dynamic'") || scripts.some(source => /^'sha(256|384|512)-/.test(source))) allow(scriptName, scripts, "'"+sri+"'");
          else if (!allowsOrigin(scripts)) allow(scriptName, scripts, url.origin+JS_PATH);
        }
        const styleName = directives.has('style-src-elem') ? 'style-src-elem' : 'style-src';
        const styles = directives.get(styleName) || directives.get('default-src') || [];
        if ((directives.has(styleName) || directives.has('default-src')) && !allowsOrigin(styles)) allow(styleName, styles, url.origin+CSS_PATH);
        headers.set('Content-Security-Policy', [...directives].map(([name,sources]) => [name,...sources].join(' ')).join('; '));
      }
      for (const key of ['Content-Length', 'ETag', 'Last-Modified', 'Content-MD5']) headers.delete(key);
      // Keep the original cache privacy policy and every security header.
      headers.set('X-SolanaDEX-Mobile-Scroll', 'v1');
      const fragment = `<link rel="stylesheet" href="${CSS_PATH}?v=20261109.4"><script src="${JS_PATH}?v=20261109.4" integrity="${sri}"${nonce ? ` nonce="${nonce}"` : ''} defer></script>`;
      // Node development and rendering tests have no Workers HTMLRewriter.
      // Production uses the streaming parser below.
      if (typeof HTMLRewriter === 'undefined') {
        return new Response((await response.text()).replace(/<\/head\s*>/i, fragment+'</head>'), {status:response.status,statusText:response.statusText,headers});
      }
      return new HTMLRewriter().on('head', {
        element(head) {
          head.append(fragment, { html: true });
        },
      }).transform(new Response(response.body, { status: response.status, statusText: response.statusText, headers }));
    },
  };
}
