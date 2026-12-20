// Eyes Loop: render the build, compare it with a reference at each breakpoint,
// and write evidence an agent (or person) can act on.
//  - Reference can be a PNG (use {w} for per-breakpoint files), an HTML file or a URL.
//  - Pixel diff runs in the browser (canvas), so no image libraries are needed.
//  - When the reference is a page, elements marked data-eyes="name" in both are
//    compared by computed style, giving exact deltas like "padding 20px, reference 16px".
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { UsageError, fail, str, num, nums } from './args.js';
import { launch, open, contextDefaults, isHtml } from './browser.js';

// Taller pages are compared over their first MAX_H pixels: canvases have size
// limits, and a diff over a 70,000px page would take minutes and say little.
const MAX_H = 12000, MAX_W = 4000;
const STYLE_PROPS = ['paddingTop', 'paddingRight', 'paddingBottom', 'paddingLeft', 'borderTopLeftRadius', 'backgroundColor', 'color', 'fontSize', 'fontWeight', 'lineHeight', 'gap', 'borderTopWidth', 'borderTopColor', 'boxShadow'];

const toUrl = s => /^[a-z]+:\/\//i.test(s) ? s : pathToFileURL(path.resolve(s)).href;
const isImage = s => /\.(png|jpe?g|webp)$/i.test(s);

async function snapshot(page, url, width, height) {
  await page.setViewportSize({ width, height });
  await open(page, url);
  if (!(await isHtml(page))) throw new UsageError(`${url} is not an HTML page, so it cannot be compared.`);
  try {
    await page.addStyleTag({ content: '*,*::before,*::after{animation:none!important;transition:none!important;caret-color:transparent!important}' });
    await Promise.race([page.evaluate(() => document.fonts?.ready.then(() => 0)), new Promise(r => setTimeout(r, 5000))]);
  } catch (e) {
    if (/context was destroyed|navigat/i.test(e.message)) throw new UsageError(`${url} navigated away after loading (a redirect or reload). Point at the final page.`);
    throw e;
  }
  const full = await page.evaluate(() => Math.max(document.documentElement.scrollHeight, document.body?.scrollHeight || 0)).catch(() => height);
  const png = full > MAX_H
    ? await page.screenshot({ clip: { x: 0, y: 0, width, height: MAX_H }, fullPage: true })
    : await page.screenshot({ fullPage: true });
  const styles = await page.evaluate((props) => [...document.querySelectorAll('[data-eyes]')].map(el => {
    const cs = getComputedStyle(el), r = el.getBoundingClientRect();
    return { name: el.dataset.eyes, box: { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) }, style: Object.fromEntries(props.map(p => [p, cs[p]])) };
  }), STYLE_PROPS);
  return { png, styles };
}

// Pixel diff in a blank page's canvas. Returns mismatch %, diff PNG and region boxes.
async function pixelDiff(page, a, b, tolerance) {
  await page.setContent('<html><body></body></html>');
  const res = await page.evaluate(async ({ a, b, tolerance, maxW, maxH }) => {
    const load = (src, which) => new Promise((ok, no) => { const i = new Image(); i.onload = () => ok(i); i.onerror = () => no(new Error(`BADIMAGE:${which}`)); i.src = src; });
    const [ia, ib] = await Promise.all([load(a, 'reference'), load(b, 'build')]);
    const w = Math.max(1, Math.min(maxW, Math.max(ia.width, ib.width))), h = Math.max(1, Math.min(maxH, Math.max(ia.height, ib.height)));
    const get = img => { const c = new OffscreenCanvas(w, h), x = c.getContext('2d'); x.fillStyle = '#fff'; x.fillRect(0, 0, w, h); x.drawImage(img, 0, 0); return x.getImageData(0, 0, w, h); };
    const da = get(ia), db = get(ib);
    const out = new OffscreenCanvas(w, h), ox = out.getContext('2d'), od = ox.createImageData(w, h);
    const CELL = 16, cw = Math.ceil(w / CELL), ch = Math.ceil(h / CELL), cells = new Uint32Array(cw * ch);
    let diff = 0;
    for (let i = 0; i < da.data.length; i += 4) {
      const d = Math.max(Math.abs(da.data[i] - db.data[i]), Math.abs(da.data[i + 1] - db.data[i + 1]), Math.abs(da.data[i + 2] - db.data[i + 2]));
      const p = i / 4, x = p % w, y = (p / w) | 0;
      const g = (da.data[i] * 0.3 + da.data[i + 1] * 0.59 + da.data[i + 2] * 0.11) * 0.25 + 190;
      if (d > tolerance) { diff++; cells[((y / CELL) | 0) * cw + ((x / CELL) | 0)]++; od.data.set([255, 40, 40, 255], i); }
      else od.data.set([g, g, g, 255], i);
    }
    // Merge flagged cells into regions (flood fill), so agents get a few boxes, not noise.
    const flag = cells.map(n => n > CELL * CELL * 0.04 ? 1 : 0), seen = new Uint8Array(cw * ch), regions = [];
    for (let s = 0; s < flag.length; s++) {
      if (!flag[s] || seen[s]) continue;
      let x0 = 1e9, y0 = 1e9, x1 = -1, y1 = -1, px = 0; const st = [s]; seen[s] = 1;
      while (st.length) {
        const c = st.pop(), cx = c % cw, cy = (c / cw) | 0;
        x0 = Math.min(x0, cx); y0 = Math.min(y0, cy); x1 = Math.max(x1, cx); y1 = Math.max(y1, cy); px += cells[c];
        for (const [nx, ny] of [[cx + 1, cy], [cx - 1, cy], [cx, cy + 1], [cx, cy - 1]]) {
          const n = ny * cw + nx; if (nx >= 0 && ny >= 0 && nx < cw && ny < ch && flag[n] && !seen[n]) { seen[n] = 1; st.push(n); }
        }
      }
      regions.push({ x: x0 * CELL, y: y0 * CELL, w: (x1 - x0 + 1) * CELL, h: (y1 - y0 + 1) * CELL, pixels: px });
    }
    ox.putImageData(od, 0, 0);
    ox.strokeStyle = '#ff5b24'; ox.lineWidth = 3;
    for (const r of regions) ox.strokeRect(r.x, r.y, r.w, r.h);
    const blob = await out.convertToBlob({ type: 'image/png' });
    const buf = new Uint8Array(await blob.arrayBuffer());
    let bin = ''; for (let i = 0; i < buf.length; i += 32768) bin += String.fromCharCode(...buf.subarray(i, i + 32768));
    return { width: w, height: h, sizeA: [ia.width, ia.height], sizeB: [ib.width, ib.height], mismatch: diff / (w * h) * 100, regions: regions.sort((p, q) => q.pixels - p.pixels).slice(0, 12), diffPng: btoa(bin) };
  }, { a, b, tolerance, maxW: MAX_W, maxH: MAX_H }).catch(e => {
    const which = e.message.match(/BADIMAGE:(\w+)/)?.[1];
    if (which) throw new UsageError(`The ${which} image could not be decoded. Is it a valid PNG, JPEG or WebP file?`);
    throw e;
  });
  return { ...res, diffPng: Buffer.from(res.diffPng, 'base64') };
}

const LABEL = { paddingTop: 'padding-top', paddingRight: 'padding-right', paddingBottom: 'padding-bottom', paddingLeft: 'padding-left', borderTopLeftRadius: 'border-radius', backgroundColor: 'background', color: 'text colour', fontSize: 'font-size', fontWeight: 'font-weight', lineHeight: 'line-height', gap: 'gap', borderTopWidth: 'border width', borderTopColor: 'border colour', boxShadow: 'shadow' };

function compareStyles(build, ref) {
  const out = [];
  const refBy = new Map(ref.map(e => [e.name, e]));
  for (const b of build) {
    const r = refBy.get(b.name);
    if (!r) { out.push({ element: b.name, issue: 'only in build' }); continue; }
    for (const p of STYLE_PROPS) if (b.style[p] !== r.style[p]) out.push({ element: b.name, property: LABEL[p], build: b.style[p], reference: r.style[p] });
    for (const k of ['w', 'h']) if (Math.abs(b.box[k] - r.box[k]) > 2) out.push({ element: b.name, property: k === 'w' ? 'width' : 'height', build: `${b.box[k]}px`, reference: `${r.box[k]}px` });
    refBy.delete(b.name);
  }
  for (const name of refBy.keys()) out.push({ element: name, issue: 'missing from build' });
  // Collapse four equal padding sides into one line.
  const merged = [];
  for (const d of out) {
    if (/^padding-/.test(d.property || '')) {
      const sides = out.filter(x => x.element === d.element && /^padding-/.test(x.property || ''));
      if (sides.length === 4 && sides.every(x => x.build === d.build && x.reference === d.reference)) {
        if (d.property === 'padding-top') merged.push({ ...d, property: 'padding' });
        continue;
      }
    }
    merged.push(d);
  }
  return merged;
}

// Name the token behind each reference value, so the fix is "use space.4", not "use 16px".
async function annotateTokens(deltas, root) {
  const p = path.join(root, '.design/context.json');
  let ctx;
  try { ctx = JSON.parse(fs.readFileSync(p, 'utf8')); } catch { return deltas; }
  if (!ctx || !Array.isArray(ctx.tokens)) return deltas;
  const { resolveToken } = await import('./mcp-server.js');
  const kind = prop => /padding|gap/.test(prop) ? 'space|spacing|gap' : /radius/.test(prop) ? 'radius' : undefined;
  for (const d of deltas) {
    if (!d.reference) continue;
    const v = d.reference.replace(/^rgba?\((\d+), (\d+), (\d+)\)$/, (_, r, g, b) => '#' + [r, g, b].map(n => (+n).toString(16).padStart(2, '0')).join(''));
    let t;
    try { t = resolveToken(ctx, v, kind(d.property || ''))[0]; } catch { continue; }
    if (t?.exact) d.token = t.token;
  }
  return deltas;
}

function reportHtml(report) {
  const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  return `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Eyes Loop report</title>
<style>:root{color-scheme:light dark;--bg:light-dark(#f7f6f3,#121212);--paper:light-dark(#fff,#1b1b1b);--ink:light-dark(#141414,#f2f1ee);--ink2:light-dark(#5c5a56,#a9a7a2);--line:light-dark(rgb(0 0 0/.09),rgb(255 255 255/.1));--bad:light-dark(#c4281c,#ff6b5e);--good:light-dark(#18794e,#4cc38a)}
body{margin:0;background:var(--bg);color:var(--ink);font:15px/1.5 ui-sans-serif,system-ui,sans-serif}main{max-width:1200px;margin:0 auto;padding:32px 20px}h1{font-size:28px;margin:0 0 4px}h2{font-size:20px;margin:0}
.sum{color:var(--ink2);margin-bottom:24px}.bp{background:var(--paper);border:1px solid var(--line);border-radius:16px;padding:20px;margin-bottom:20px}.head{display:flex;justify-content:space-between;align-items:center;gap:12px;margin-bottom:14px}
.pill{font-size:12px;font-weight:600;padding:3px 10px;border-radius:999px}.pass{color:var(--good);background:color-mix(in srgb,var(--good) 14%,transparent)}.fail{color:var(--bad);background:color-mix(in srgb,var(--bad) 14%,transparent)}
.imgs{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:12px}.imgs figure{margin:0}.imgs img{width:100%;border:1px solid var(--line);border-radius:10px;background:#fff}figcaption{font-size:12px;color:var(--ink2);margin-top:4px}
table{width:100%;border-collapse:collapse;font-size:13.5px;margin-top:14px}th,td{text-align:left;padding:8px 10px;border-bottom:1px solid var(--line)}th{color:var(--ink2);font-weight:600}code{font-size:12.5px}
@media(max-width:800px){.imgs{grid-template-columns:minmax(0,1fr)}}</style></head><body><main>
<h1>Eyes Loop</h1><p class="sum">${esc(report.url)} vs ${esc(report.ref)} · ${report.passed ? 'passed' : 'failed'} at threshold ${report.threshold}% · ${esc(report.createdAt)}</p>
${report.breakpoints.map(b => `<section class="bp"><div class="head"><h2>${b.width}px</h2><span class="pill ${b.passed ? 'pass' : 'fail'}">${b.mismatch.toFixed(2)}% pixels differ · ${b.styleDeltas.length} style deltas</span></div>
<div class="imgs"><figure><img src="${b.files.reference}" alt="Reference at ${b.width}px"><figcaption>Reference</figcaption></figure><figure><img src="${b.files.build}" alt="Build at ${b.width}px"><figcaption>Build</figcaption></figure><figure><img src="${b.files.diff}" alt="Differences at ${b.width}px, marked in red"><figcaption>Diff: red pixels differ, orange boxes are regions</figcaption></figure></div>
${b.sizeNote ? `<p class="sum" style="margin:10px 0 0">${esc(b.sizeNote)}</p>` : ''}
${b.styleDeltas.length ? `<table><thead><tr><th>Element</th><th>Property</th><th>Build</th><th>Reference</th></tr></thead><tbody>${b.styleDeltas.map(d => `<tr><td><code>${esc(d.element)}</code></td><td>${esc(d.property || d.issue)}</td><td><code>${esc(d.build ?? '')}</code></td><td><code>${esc(d.reference ?? '')}</code>${d.token ? ` <small>= ${esc(d.token)}</small>` : ''}</td></tr>`).join('')}</tbody></table>` : ''}
${b.regions.length ? `<table><thead><tr><th>Region</th><th>Box (x, y, w, h)</th><th>Differing pixels</th></tr></thead><tbody>${b.regions.map((r, i) => `<tr><td>${i + 1}</td><td><code>${r.x}, ${r.y}, ${r.w}, ${r.h}</code></td><td>${r.pixels}</td></tr>`).join('')}</tbody></table>` : ''}
</section>`).join('')}</main></body></html>`;
}

export async function run({ url, ref, breakpoints = [375, 768, 1280], height = 900, threshold = 0.5, tolerance = 24, out = '.design/eyes', root = '.' }) {
  if (!url || !ref) fail('Need --url <page> and --ref <png|html|url>.');
  fs.mkdirSync(out, { recursive: true });
  const browser = await launch();
  const report = { url, ref, threshold, createdAt: new Date().toISOString(), breakpoints: [] };
  try {
    const ctx = await browser.newContext({ ...contextDefaults, deviceScaleFactor: 1, reducedMotion: 'reduce' });
    const page = await ctx.newPage();
    for (const width of breakpoints) {
      const build = await snapshot(page, toUrl(url), width, height);
      let refPng, refStyles = null;
      if (isImage(ref)) {
        const p = ref.replaceAll('{w}', width);
        if (/^https?:\/\//i.test(p)) {
          const r = await ctx.request.get(p, { timeout: 30000 }).catch(e => fail(`Could not download the reference image ${p}: ${e.message.split('\n')[0]}`));
          if (!r.ok()) fail(`Reference image ${p} returned HTTP ${r.status()}.`);
          refPng = await r.body();
        } else {
          let st; try { st = fs.statSync(p); } catch { fail(`Reference image not found: ${p}`); }
          if (!st.isFile()) fail(`Reference image is not a file: ${p}`);
          if (st.size > 50e6) fail(`Reference image is larger than 50 MB: ${p}`);
          refPng = fs.readFileSync(p);
        }
      } else {
        const r = await snapshot(page, toUrl(ref.replaceAll('{w}', width)), width, height);
        refPng = r.png; refStyles = r.styles;
      }
      const d = await pixelDiff(page, `data:image/png;base64,${refPng.toString('base64')}`, `data:image/png;base64,${build.png.toString('base64')}`, tolerance);
      const files = { reference: `ref-${width}.png`, build: `build-${width}.png`, diff: `diff-${width}.png` };
      fs.writeFileSync(path.join(out, files.reference), refPng);
      fs.writeFileSync(path.join(out, files.build), build.png);
      fs.writeFileSync(path.join(out, files.diff), d.diffPng);
      const styleDeltas = refStyles ? await annotateTokens(compareStyles(build.styles, refStyles), root) : [];
      const sizeNote = d.sizeA.join() !== d.sizeB.join() ? `Page size differs: reference ${d.sizeA.join('×')}, build ${d.sizeB.join('×')}.` : '';
      report.breakpoints.push({ width, mismatch: +d.mismatch.toFixed(3), passed: d.mismatch <= threshold && !styleDeltas.length, regions: d.regions, styleDeltas, sizeNote, files });
    }
  } finally { await browser.close(); }
  report.passed = report.breakpoints.every(b => b.passed);
  fs.writeFileSync(path.join(out, 'report.json'), JSON.stringify(report, null, 2) + '\n');
  fs.writeFileSync(path.join(out, 'report.html'), reportHtml(report));
  return report;
}

export async function main(args) {
  const url = str(args, 'url', { required: true, hint: '<page: URL or local .html file>' });
  const ref = str(args, 'ref', { required: true, hint: '<reference: .png (use {w} per breakpoint), .html or URL>' });
  for (const [flag, v] of [['url', url], ['ref', ref]]) {
    if (/^[a-z][a-z0-9+.-]*:\/\//i.test(v)) {
      let ok = false; try { ok = ['http:', 'https:', 'file:'].includes(new URL(v.replaceAll('{w}', '0')).protocol); } catch { }
      if (!ok) fail(`--${flag} "${v}" is not a valid http, https or file URL.`);
    } else if (!(flag === 'ref' && v.includes('{w}')) && !fs.existsSync(path.resolve(v))) fail(`--${flag}: file not found: ${v}`);
  }
  const root = str(args, 'root') || '.';
  if (!fs.existsSync(root)) fail(`Project folder not found: ${root}`);
  const report = await run({
    url, ref,
    breakpoints: nums(args, 'breakpoints', { min: 200, max: MAX_W, maxItems: 10 }),
    threshold: num(args, 'threshold', { min: 0, max: 100 }),
    tolerance: num(args, 'tolerance', { min: 0, max: 255 }),
    height: num(args, 'height', { min: 200, max: 4000, int: true }),
    out: str(args, 'out'),
    root,
  });
  if (args.json) console.log(JSON.stringify(report, null, 2));
  else {
    for (const b of report.breakpoints) {
      console.log(`${String(b.width).padStart(5)}px  ${b.passed ? 'pass' : 'FAIL'}  ${b.mismatch.toFixed(2)}% pixels differ, ${b.regions.length} regions, ${b.styleDeltas.length} style deltas`);
      for (const s of b.styleDeltas) console.log(`         ${s.element}: ${s.property ? `${s.property} ${s.build}, reference ${s.reference}${s.token ? ` (${s.token})` : ''}` : s.issue}`);
    }
    console.log(`\n${report.passed ? 'Passed' : 'Failed'}. Report: ${path.join(args.out || '.design/eyes', 'report.html')}`);
  }
  return report.passed ? 0 : 1;
}
