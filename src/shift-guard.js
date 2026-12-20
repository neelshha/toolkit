// Shift Guard: load pages on a slow network with the cache off, record every
// layout shift, name the element and the likely cause, and save a video.
// Based on Emil Kowalski's fix-layout-shift skill: fix the cause, never fade
// content in to hide a shift, and keep before-and-after video as evidence.
import fs from 'node:fs';
import path from 'node:path';
import { withTarget } from './serve.js';
import { fail, str, num, nums, urlList } from './args.js';
import { launch, open, contextDefaults } from './browser.js';

// Roughly a weak mobile connection. Applies to http(s) pages only.
export const SLOW = { latency: 400, downloadThroughput: (400 * 1024) / 8, uploadThroughput: (200 * 1024) / 8 };

const FIX = {
  media: 'Give the image or video width and height attributes (or CSS aspect-ratio) so the browser reserves its space before it loads.',
  inserted: 'Reserve the space before the content arrives (a min-height or a same-size placeholder), or show it as an overlay instead of pushing content down.',
  font: 'Match the fallback font metrics (size-adjust, ascent-override) or use font-display: optional, so text does not reflow when the web font arrives.',
  other: 'Something changes size after first paint (late CSS, or a script that measures and resizes). Set the final size up front.',
};

// Runs in the page before any of its scripts.
const INIT = () => {
  const log = window.__shiftGuard = { shifts: [], inserts: [], fonts: [] };
  const describe = el => {
    if (!el || el.nodeType !== 1) return el?.nodeType === 3 ? 'text' : 'unknown';
    const parts = [];
    for (let e = el, n = 0; e && e.nodeType === 1 && n < 3; e = e.parentElement, n++) {
      parts.unshift(e.tagName.toLowerCase() + (e.id ? '#' + e.id : '') + (e.classList.length ? '.' + [...e.classList].slice(0, 2).join('.') : ''));
      if (e.id) break;
    }
    return parts.join(' > ');
  };
  new MutationObserver(muts => {
    const t = performance.now();
    for (const m of muts) for (const n of m.addedNodes) if (n.nodeType === 1 && !['SCRIPT', 'STYLE', 'LINK'].includes(n.tagName)) log.inserts.push({ t, desc: describe(n), el: n });
  }).observe(document, { childList: true, subtree: true });
  document.fonts?.addEventListener?.('loadingdone', () => log.fonts.push(performance.now()));
  const mediaWithoutSize = el => {
    const media = el.matches?.('img,video,iframe') ? [el] : [...(el.querySelectorAll?.('img,video,iframe') || [])];
    return media.find(m => !(m.getAttribute('width') && m.getAttribute('height')) && getComputedStyle(m).aspectRatio === 'auto');
  };
  new PerformanceObserver(list => {
    for (const e of list.getEntries()) {
      if (e.hadRecentInput) continue;
      const sources = (e.sources || []).map(s => {
        const el = s.node?.nodeType === 1 ? s.node : s.node?.parentElement;
        let cause = 'other', culprit = null;
        // A media element that got its size late, at or above the moved element.
        const media = [...document.querySelectorAll('img,video,iframe')].find(m => !(m.getAttribute('width') && m.getAttribute('height')) && getComputedStyle(m).aspectRatio === 'auto' && m.complete !== false && el && (m.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING) && m.getBoundingClientRect().top <= s.previousRect.top);
        const ins = [...log.inserts].reverse().find(i => e.startTime - i.t < 300 && i.el.isConnected && el && i.el !== el && !i.el.contains(el) && i.el.getBoundingClientRect().top <= s.previousRect.top);
        const font = log.fonts.some(t => Math.abs(e.startTime - t) < 200);
        const own = el && mediaWithoutSize(el);
        if (own) { cause = 'media'; culprit = describe(own); }
        else if (ins) { cause = 'inserted'; culprit = ins.desc; }
        else if (media) { cause = 'media'; culprit = describe(media); }
        else if (font) cause = 'font';
        const r = s.currentRect, p = s.previousRect;
        return { element: describe(el), cause, culprit, moved: { dx: Math.round(r.x - p.x), dy: Math.round(r.y - p.y), dw: Math.round(r.width - p.width), dh: Math.round(r.height - p.height) } };
      });
      log.shifts.push({ t: Math.round(e.startTime), value: e.value, sources });
    }
  }).observe({ type: 'layout-shift', buffered: true });
};

// CLS: largest session window (gap < 1 s, window < 5 s).
export function cls(shifts) {
  let best = 0, cur = 0, start = -Infinity, last = -Infinity;
  for (const s of shifts) {
    if (s.t - last > 1000 || s.t - start > 5000) { cur = 0; start = s.t; }
    cur += s.value; last = s.t; best = Math.max(best, cur);
  }
  return +best.toFixed(4);
}
const verdict = v => v <= 0.1 ? 'good' : v <= 0.25 ? 'needs work' : 'poor';

async function measure(browser, url, width, { slow = true, cpu = 4, out, name, settle = 1500, maxWait = 12000 }) {
  const ctx = await browser.newContext({ ...contextDefaults, viewport: { width, height: 900 }, recordVideo: { dir: out, size: { width, height: 900 } } });
  const page = await ctx.newPage();
  const cdp = await ctx.newCDPSession(page);
  await cdp.send('Network.enable');
  await cdp.send('Network.setCacheDisabled', { cacheDisabled: true });
  if (slow) await cdp.send('Network.emulateNetworkConditions', { offline: false, ...SLOW });
  if (cpu > 1) await cdp.send('Emulation.setCPUThrottlingRate', { rate: cpu });
  await page.addInitScript(INIT);
  const t0 = Date.now();
  try { await open(page, url, { timeout: 60000, idleMs: 0 }); } catch (e) { await ctx.close().catch(() => {}); throw e; }
  // Read the log; a page that navigates mid-measure (redirect, reload) returns
  // what the new document has recorded instead of crashing.
  const read = () => page.evaluate(() => window.__shiftGuard?.shifts || []).catch(() => null);
  // Wait until no new shift for `settle` ms (bounded).
  let n = -1, quietSince = Date.now(), last = [];
  while (Date.now() - t0 < maxWait) {
    const got = await read(); if (got) last = got;
    const c = last.length;
    if (c !== n) { n = c; quietSince = Date.now(); }
    if (Date.now() - quietSince > settle) break;
    await page.waitForTimeout(200);
  }
  const shifts = (await read()) || last;
  const video = page.video();
  await ctx.close();
  let file = null;
  if (video) { const src = await video.path(); file = `${name}.webm`; fs.renameSync(src, path.join(out, file)); }
  return { width, loadMs: Date.now() - t0, cls: cls(shifts), verdict: verdict(cls(shifts)), shifts: shifts.map(s => ({ ...s, value: +s.value.toFixed(4), sources: s.sources.map(x => ({ ...x, fix: FIX[x.cause] })) })), video: file };
}

export async function run({ urls, widths = [390, 1440], threshold = 0.1, out = '.design/shifts', slow = true, cpu = 4 }) {
  fs.mkdirSync(out, { recursive: true });
  const browser = await launch();
  const pages = [], used = new Set();
  try {
    for (const url of urls) {
      const base = (new URL(url).pathname.replace(/^\/|\.html?$/g, '').replace(/[^\w]+/g, '-').slice(0, 80) || 'index');
      let slug = base; for (let k = 2; used.has(slug); k++) slug = `${base}-${k}`; used.add(slug);
      const runs = [];
      for (const w of widths) runs.push(await measure(browser, url, w, { slow, cpu, out, name: `${slug}-${w}` }));
      pages.push({ url, runs });
    }
  } finally { await browser.close(); }
  const worst = Math.max(0, ...pages.flatMap(p => p.runs.map(r => r.cls)));
  const report = { createdAt: new Date().toISOString(), network: slow ? `slow (${SLOW.latency} ms latency, 400 kbps), cache off, CPU ${cpu}x slower` : 'unthrottled', threshold, worst, passed: worst <= threshold, pages };
  fs.writeFileSync(path.join(out, 'report.json'), JSON.stringify(report, null, 2) + '\n');
  fs.writeFileSync(path.join(out, 'report.html'), html(report));
  return report;
}

function html(rep) {
  const esc = s => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const pill = v => `<span class="pill ${v === 'good' ? 'good' : v === 'poor' ? 'bad' : 'warn'}">${v}</span>`;
  return `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Shift Guard report</title>
<style>:root{color-scheme:light dark;--bg:light-dark(#f7f6f3,#121212);--paper:light-dark(#fff,#1b1b1b);--ink2:light-dark(#5c5a56,#a9a7a2);--line:light-dark(rgb(0 0 0/.09),rgb(255 255 255/.1));--bad:light-dark(#c4281c,#ff6b5e);--warn:light-dark(#8a5a00,#f0b44c);--good:light-dark(#18794e,#4cc38a)}
body{margin:0;background:var(--bg);font:15px/1.5 system-ui,sans-serif}main{max-width:1200px;margin:0 auto;padding:32px 20px}h1{margin:0 0 4px;font-size:28px}h2{font-size:18px;margin:0 0 12px;overflow-wrap:anywhere}.sum{color:var(--ink2);margin:0 0 24px}
.p{background:var(--paper);border:1px solid var(--line);border-radius:16px;padding:20px;margin-bottom:20px}.runs{display:grid;grid-template-columns:repeat(auto-fit,minmax(320px,1fr));gap:16px}
.r{display:grid;gap:10px;align-content:start}.r h3{margin:0;font-size:15px;display:flex;justify-content:space-between;gap:8px}video{width:100%;max-height:420px;border-radius:10px;border:1px solid var(--line);background:#000}
.pill{font-size:12px;font-weight:600;padding:2px 9px;border-radius:999px}.good{color:var(--good);background:color-mix(in srgb,var(--good) 14%,transparent)}.bad{color:var(--bad);background:color-mix(in srgb,var(--bad) 14%,transparent)}.warn{color:var(--warn);background:color-mix(in srgb,var(--warn) 14%,transparent)}
table{width:100%;border-collapse:collapse;font-size:13px}th,td{text-align:left;padding:7px 8px;border-bottom:1px solid var(--line);vertical-align:top}th{color:var(--ink2);font-weight:600}code{font-size:12px;overflow-wrap:anywhere}</style></head><body><main>
<h1>Shift Guard</h1><p class="sum">${esc(rep.network)} · worst score ${rep.worst} · ${rep.passed ? 'passed' : 'failed'} at ${rep.threshold}. Rule: fix the cause; never fade content in to hide a shift.</p>
${rep.pages.map(p => `<section class="p"><h2>${esc(p.url)}</h2><div class="runs">${p.runs.map(r => `<div class="r"><h3>${r.width}px <span>score ${r.cls} ${pill(r.verdict)}</span></h3>${r.video ? `<video src="${r.video}" controls muted playsinline></video>` : ''}
${r.shifts.length ? `<table><thead><tr><th>At</th><th>Score</th><th>What moved, and why</th></tr></thead><tbody>${r.shifts.map(s => s.sources.map((x, i) => `<tr>${i ? '<td></td><td></td>' : `<td>${s.t} ms</td><td>${s.value}</td>`}<td><code>${esc(x.element)}</code> moved ${x.moved.dy ? `${x.moved.dy}px down` : x.moved.dx ? `${x.moved.dx}px across` : 'size'}${x.culprit ? `, caused by <code>${esc(x.culprit)}</code>` : ''}<br><b>${esc(x.cause)}</b>: ${esc(x.fix)}</td></tr>`).join('')).join('')}</tbody></table>` : '<p class="sum">No layout shifts.</p>'}</div>`).join('')}</div></section>`).join('')}
</main></body></html>`;
}

export async function main(args) {
  const list = urlList(args, { serve: !!args.serve });
  if (list.length > 50) fail('--url takes at most 50 pages per run.');
  const opts = {
    widths: nums(args, 'widths', { min: 200, max: 4000, maxItems: 6 }),
    threshold: num(args, 'threshold', { min: 0, max: 10 }),
    out: str(args, 'out'),
    slow: !args['no-throttle'],
    cpu: num(args, 'cpu', { min: 1, max: 20 }),
  };
  const report = await withTarget({ ...args, url: '/' }, async (_u, srv) => {
    const urls = list.map(u => srv ? new URL(u.replace(/^\/?/, '/'), srv.url).href : u);
    return run({ urls, ...opts });
  });
  if (args.json) console.log(JSON.stringify(report, null, 2));
  else {
    console.log(`Network: ${report.network}`);
    for (const p of report.pages) {
      console.log(`\n${p.url}`);
      for (const r of p.runs) {
        console.log(`  ${String(r.width).padStart(5)}px  score ${r.cls.toFixed(3)}  ${r.verdict}`);
        const seen = new Set();
        for (const s of r.shifts) for (const x of s.sources) {
          const key = `${x.cause}|${x.culprit || x.element}`; if (seen.has(key)) continue; seen.add(key);
          console.log(`           +${s.value.toFixed(3)} at ${s.t} ms: ${x.element} moved${x.culprit ? `, caused by ${x.culprit}` : ''} [${x.cause}]`);
          console.log(`             fix: ${x.fix}`);
        }
      }
    }
    console.log(`\n${report.passed ? 'Passed' : 'Failed'} (worst ${report.worst}, threshold ${report.threshold}). Report and videos: ${args.out || '.design/shifts'}/`);
  }
  return report.passed ? 0 : 1;
}
