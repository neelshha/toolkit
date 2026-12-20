// Tiny static file server for browser-based tools (network throttling does not
// apply to file:// pages). Optional per-path delays let tests simulate slow assets.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';

const TYPES = { '.html': 'text/html; charset=utf-8', '.css': 'text/css', '.js': 'text/javascript', '.mjs': 'text/javascript', '.json': 'application/json', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.gif': 'image/gif', '.svg': 'image/svg+xml', '.woff2': 'font/woff2', '.woff': 'font/woff', '.ttf': 'font/ttf', '.ico': 'image/x-icon' };

// delays: [{ match: RegExp | string, ms: number }]
export function serve(dir, { port = 0, delays = [] } = {}) {
  const root = path.resolve(dir);
  const server = http.createServer((req, res) => {
    const url = decodeURIComponent(new URL(req.url, 'http://x').pathname);
    let file = path.join(root, url);
    if (file !== root && !file.startsWith(root + path.sep)) { res.writeHead(403).end(); return; }
    if (fs.existsSync(file) && fs.statSync(file).isDirectory()) file = path.join(file, 'index.html');
    const delay = delays.find(d => typeof d.match === 'string' ? url.includes(d.match) : d.match.test(url))?.ms || 0;
    setTimeout(() => {
      fs.readFile(file, (err, buf) => {
        if (err) { res.writeHead(404, { 'content-type': 'text/plain' }).end('Not found'); return; }
        res.writeHead(200, { 'content-type': TYPES[path.extname(file).toLowerCase()] || 'application/octet-stream', 'cache-control': 'no-store' }).end(buf);
      });
    }, delay);
  });
  return new Promise(resolve => server.listen(port, '127.0.0.1', () => {
    const { port: p } = server.address();
    resolve({ url: `http://127.0.0.1:${p}`, close: () => new Promise(r => server.close(r)) });
  }));
}

// Parse "--delay /img/:800,banner.js:500" into delay rules.
export const parseDelays = s => !s ? [] : String(s).split(',').map(x => { const i = x.lastIndexOf(':'); return { match: x.slice(0, i), ms: +x.slice(i + 1) }; });

// Resolve a --url that may be a path relative to a --serve dir.
export async function withTarget(args, fn) {
  if (!args.serve) return fn(args.url, null);
  const srv = await serve(args.serve, { delays: parseDelays(args.delay) });
  try { return await fn(new URL(String(args.url || '/').replace(/^\/?/, '/'), srv.url).href, srv); }
  finally { await srv.close(); }
}
