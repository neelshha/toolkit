// Tiny static file server for browser-based tools (network throttling does not
// apply to file:// pages). Optional per-path delays let tests simulate slow assets.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { UsageError } from './args.js';

const TYPES = { '.html': 'text/html; charset=utf-8', '.css': 'text/css', '.js': 'text/javascript', '.mjs': 'text/javascript', '.json': 'application/json', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.gif': 'image/gif', '.svg': 'image/svg+xml', '.woff2': 'font/woff2', '.woff': 'font/woff', '.ttf': 'font/ttf', '.ico': 'image/x-icon' };

// delays: [{ match: RegExp | string, ms: number }]
export function serve(dir, { port = 0, delays = [] } = {}) {
  const root = path.resolve(dir);
  if (!fs.existsSync(root) || !fs.statSync(root).isDirectory()) throw new UsageError(`--serve folder not found: ${dir}`);
  const sockets = new Set();
  const server = http.createServer((req, res) => {
    const send = (code, body = '') => { if (!res.headersSent) res.writeHead(code, { 'content-type': 'text/plain; charset=utf-8' }); res.end(body); };
    try {
      if (req.method !== 'GET' && req.method !== 'HEAD') return send(405, 'Method not allowed');
      let url;
      try { url = decodeURIComponent(new URL(req.url, 'http://x').pathname); } catch { return send(400, 'Bad request'); }
      if (url.includes('\0')) return send(400, 'Bad request');
      let file = path.join(root, url);
      if (file !== root && !file.startsWith(root + path.sep)) return send(403, 'Forbidden');
      let st = null;
      try { st = fs.statSync(file); } catch { }
      if (st?.isDirectory()) { file = path.join(file, 'index.html'); try { st = fs.statSync(file); } catch { st = null; } }
      if (!st?.isFile()) return send(404, 'Not found');
      const delay = Math.max(0, Math.min(60000, delays.find(d => typeof d.match === 'string' ? url.includes(d.match) : d.match.test(url))?.ms || 0));
      setTimeout(() => {
        res.writeHead(200, { 'content-type': TYPES[path.extname(file).toLowerCase()] || 'application/octet-stream', 'cache-control': 'no-store', 'content-length': st.size });
        if (req.method === 'HEAD') return res.end();
        fs.createReadStream(file).on('error', () => res.destroy()).pipe(res);
      }, delay);
    } catch { send(500, 'Server error'); }
  });
  server.on('connection', s => { sockets.add(s); s.on('close', () => sockets.delete(s)); });
  server.on('clientError', (_e, socket) => { try { socket.end('HTTP/1.1 400 Bad Request\r\n\r\n'); } catch { } });
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', () => {
      const { port: p } = server.address();
      // close() also drops keep-alive connections, so it never waits on an idle browser socket.
      resolve({ url: `http://127.0.0.1:${p}`, close: () => new Promise(r => { server.close(() => r()); for (const s of sockets) s.destroy(); }) });
    });
  });
}

// Parse "--delay /img/:800,banner.js:500" into delay rules.
export const parseDelays = s => !s || s === true ? [] : String(s).split(',').map(x => {
  const i = x.lastIndexOf(':'), ms = Number(x.slice(i + 1));
  if (i <= 0 || !Number.isFinite(ms) || ms < 0) throw new UsageError(`--delay "${x}" must look like /path/part:800 (milliseconds).`);
  return { match: x.slice(0, i), ms };
});

// Resolve a --url that may be a path relative to a --serve dir.
export async function withTarget(args, fn) {
  if (args.serve === true) throw new UsageError('--serve needs a folder.');
  if (!args.serve) return fn(args.url, null);
  const srv = await serve(args.serve, { delays: parseDelays(args.delay) });
  try { return await fn(new URL(String(args.url || '/').replace(/^\/?/, '/'), srv.url).href, srv); }
  finally { await srv.close(); }
}
