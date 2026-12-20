// A11y Gate: axe-core scan plus a keyboard pass, compared with a saved baseline
// so only NEW issues fail (old debt is listed, not blocking). Contrast failures
// get a fix from your own colour tokens. Automated checks find a minority of
// accessibility problems, so every report ends with what still needs a person.
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { withTarget } from './serve.js';
import { UsageError, fail, str, nums, urlList, existingDir, readJson } from './args.js';
import { launch, open, contextDefaults, isHtml } from './browser.js';
import { parseColor, contrast, deltaE } from './color.js';

const require = createRequire(import.meta.url);
const TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa', 'best-practice'];

export const MANUAL = [
  'Focus order follows the visual order, including inside dialogs and menus.',
  'Every action works with the keyboard alone, and Escape closes overlays.',
  'Alt text says what an image means in context, not just what it is.',
  'Errors say how to recover, and do not rely on colour alone.',
  'The reduced-motion path was checked by hand (system setting on).',
  'Content still works at 200% zoom and with large system text.',
  'A screen reader announces changes that matter (toasts, loading, results).',
];

const FIX = {
  'button-name': 'Give the button an accessible name: visible text, or aria-label for icon-only buttons.',
  'link-name': 'Give the link text that says where it goes, or aria-label for icon links.',
  'image-alt': 'Add alt text that says what the image means here, or alt="" if it is decorative.',
  'label': 'Connect a visible <label for> to the field (placeholders are not labels).',
  'html-has-lang': 'Add lang to <html>, e.g. <html lang="en">.',
  'document-title': 'Give the page a <title> that says what it is.',
  'heading-order': 'Do not skip heading levels; use CSS for size.',
  'landmark-one-main': 'Wrap the main content in <main>.',
  'region': 'Put content inside landmarks (header, nav, main, footer).',
  'aria-allowed-attr': 'Remove ARIA attributes the role does not support.',
  'nested-interactive': 'Do not put a button or link inside another interactive element.',
  'target-size': 'Make touch targets at least 24×24 px (44×44 is better).',
};

function suggestContrast(node, tokens) {
  const d = node.any?.find(a => a.id === 'color-contrast')?.data || node.all?.find(a => a.id === 'color-contrast')?.data;
  if (!d?.fgColor || !d?.bgColor) return null;
  const fg = parseColor(d.fgColor), bg = parseColor(d.bgColor), need = d.expectedContrastRatio ? parseFloat(d.expectedContrastRatio) : 4.5;
  if (!fg || !bg) return null;
  const cands = tokens.filter(t => t.type === 'color' && !t.aliasOf && typeof t.value === 'string' && parseColor(t.value))
    .map(t => ({ t, c: contrast(parseColor(t.value), bg), d: deltaE(parseColor(t.value), fg) }))
    .filter(x => x.c >= need).sort((a, b) => a.d - b.d);
  const base = `Contrast ${(+d.contrastRatio).toFixed(2)}:1, needs ${need}:1 (text ${d.fgColor} on ${d.bgColor}).`;
  return cands[0] ? `${base} Closest passing token: ${cands[0].t.name} (${cands[0].t.value}, ${cands[0].c.toFixed(1)}:1) → var(${cands[0].t.cssVar}).` : `${base} No colour token passes on this background; add one.`;
}

// Tab through the page; flag elements with no visible focus indicator and focus traps.
async function keyboardPass(page, maxTabs = 60) {
  await page.evaluate(() => { document.activeElement?.blur?.(); window.scrollTo(0, 0); });
  const seen = [], issues = [];
  for (let i = 0; i < maxTabs; i++) {
    await page.keyboard.press('Tab');
    const info = await page.evaluate(() => {
      const el = document.activeElement;
      if (!el || el === document.body) return null;
      const describe = e => e.tagName.toLowerCase() + (e.id ? '#' + e.id : '') + (e.classList.length ? '.' + [...e.classList].slice(0, 2).join('.') : '') + (e.innerText ? ` "${e.innerText.trim().slice(0, 30)}"` : e.getAttribute('aria-label') ? ` [${e.getAttribute('aria-label')}]` : '');
      const cs = getComputedStyle(el);
      // Compare the focused look with the unfocused look: a ring, shadow, border, fill or underline
      // must appear or change. A shadow or outline that is always there does not count.
      const look = s => [s.outlineStyle === 'none' || parseFloat(s.outlineWidth) === 0 ? 'none' : `${s.outlineStyle} ${s.outlineWidth} ${s.outlineColor}`, s.boxShadow, s.borderColor, s.backgroundColor, s.color, s.textDecorationLine].join('|');
      const focused = look(cs);
      el.blur(); const changed = focused !== look(getComputedStyle(el));
      el.focus({ preventScroll: true });
      return { id: describe(el), visible: changed, rect: el.getBoundingClientRect().toJSON() };
    });
    if (!info) { if (seen.length) break; else continue; }
    if (seen.length && info.id === seen[0]) break; // wrapped around
    if (seen.length >= 3 && seen.slice(-3).every(s => s === info.id)) { issues.push({ kind: 'focus-trap', element: info.id, message: 'Focus is stuck on this element.' }); break; }
    if (!info.visible) issues.push({ kind: 'focus-not-visible', element: info.id, message: 'No visible focus indicator. Add a :focus-visible outline (e.g. 2px solid var(--color-accent)).' });
    seen.push(info.id);
  }
  return { order: seen, issues };
}

const fingerprint = (url, rule, target) => `${new URL(url).pathname}|${rule}|${target}`;

export async function scan({ urls, widths = [1280], baseline, tokens = [], keyboard = true }) {
  // Wrapped so a page's AMD loader (define.amd) or CommonJS globals cannot capture axe.
  const axeSource = `(function(define, module, exports){${fs.readFileSync(require.resolve('axe-core/axe.min.js'), 'utf8')}\n}).call(window);`;
  const browser = await launch();
  const found = [], keyboardResults = [];
  try {
    for (const url of urls) for (const width of widths) {
      const ctx = await browser.newContext({ ...contextDefaults, viewport: { width, height: 900 } });
      const page = await ctx.newPage();
      await open(page, url);
      if (!(await isHtml(page))) throw new UsageError(`${url} is not an HTML page, so there is nothing to audit.`);
      let res;
      try {
        await page.evaluate(src => { (0, eval)(src); }, axeSource);
        res = await page.evaluate(tags => window.axe.run(document, { runOnly: { type: 'tag', values: tags }, resultTypes: ['violations'] }), TAGS);
      } catch (e) {
        if (/context was destroyed|navigat/i.test(e.message)) throw new UsageError(`${url} navigated away while it was being checked (a redirect or reload after load). Point --url at the final page.`);
        throw e;
      }
      for (const v of res.violations) for (const n of v.nodes) {
        const target = n.target.join(' ');
        found.push({ url, width, rule: v.id, impact: n.impact || v.impact, help: v.help, helpUrl: v.helpUrl, target, html: n.html.slice(0, 200), fix: v.id === 'color-contrast' ? suggestContrast(n, tokens) : FIX[v.id] || n.failureSummary?.split('\n').slice(1).join(' ').trim(), fp: fingerprint(url, v.id, target) });
      }
      if (keyboard && width === widths[widths.length - 1]) {
        const k = await keyboardPass(page);
        keyboardResults.push({ url, ...k });
        for (const i of k.issues) found.push({ url, width, rule: i.kind, impact: 'serious', help: i.message, target: i.element, html: '', fix: i.message, fp: fingerprint(url, i.kind, i.element) });
      }
      await ctx.close();
    }
  } finally { await browser.close(); }
  // Same issue at several widths counts once.
  const uniq = [...new Map(found.map(f => [f.fp, f])).values()];
  const base = new Set(baseline?.issues || []);
  const issues = uniq.map(f => ({ ...f, status: baseline ? (base.has(f.fp) ? 'existing' : 'new') : 'new' }));
  const fixed = baseline ? [...base].filter(fp => urls.some(u => fp.startsWith(new URL(u).pathname + '|')) && !uniq.some(f => f.fp === fp)) : [];
  return { createdAt: new Date().toISOString(), urls, widths, hasBaseline: !!baseline, issues, fixed, keyboard: keyboardResults, manual: MANUAL, counts: { new: issues.filter(i => i.status === 'new').length, existing: issues.filter(i => i.status === 'existing').length, fixed: fixed.length } };
}

function html(r) {
  const esc = s => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const rows = list => list.map(i => `<tr><td><span class="pill ${i.status === 'new' ? 'bad' : 'neu'}">${i.status}</span></td><td><b>${esc(i.rule)}</b><br><small>${esc(i.impact)}</small></td><td><code>${esc(i.target)}</code><br><small>${esc(new URL(i.url).pathname)}</small></td><td>${esc(i.fix || i.help)}${i.helpUrl ? ` <a href="${esc(i.helpUrl)}">Rule</a>` : ''}</td></tr>`).join('');
  return `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>A11y Gate report</title>
<style>:root{color-scheme:light dark;--bg:light-dark(#f7f6f3,#121212);--paper:light-dark(#fff,#1b1b1b);--ink:light-dark(#141414,#f2f1ee);--ink2:light-dark(#5c5a56,#a9a7a2);--line:light-dark(rgb(0 0 0/.09),rgb(255 255 255/.1));--bad:light-dark(#c4281c,#ff6b5e);--good:light-dark(#18794e,#4cc38a)}
body{margin:0;background:var(--bg);color:var(--ink);font:15px/1.5 system-ui,sans-serif}main{max-width:1100px;margin:0 auto;padding:32px 20px}h1{margin:0 0 4px;font-size:28px}h2{font-size:18px;margin:28px 0 10px}.sum{color:var(--ink2);margin:0 0 20px}
.card{background:var(--paper);border:1px solid var(--line);border-radius:16px;padding:6px 16px;overflow-x:auto}.stats{display:flex;gap:12px;flex-wrap:wrap}.stats div{flex:1 1 140px;background:var(--paper);border:1px solid var(--line);border-radius:12px;padding:12px}.stats b{display:block;font-size:26px}
table{width:100%;border-collapse:collapse;font-size:14px}th,td{text-align:left;padding:9px 8px;border-bottom:1px solid var(--line);vertical-align:top}th{color:var(--ink2);font-weight:600}small{color:var(--ink2)}code{font-size:12.5px;overflow-wrap:anywhere}
.pill{font-size:12px;font-weight:600;padding:2px 9px;border-radius:999px}.bad{color:var(--bad);background:color-mix(in srgb,var(--bad) 14%,transparent)}.neu{color:var(--ink2);background:color-mix(in srgb,var(--ink2) 14%,transparent)}
li{margin:6px 0}a{color:inherit}</style></head><body><main>
<h1>A11y Gate</h1><p class="sum">${r.urls.map(esc).join(', ')} · axe-core rules for WCAG 2.2 AA plus a keyboard pass${r.hasBaseline ? ' · compared with baseline' : ' · no baseline yet: everything counts as new'}</p>
<div class="stats"><div><b>${r.counts.new}</b>new issues (blocking)</div><div><b>${r.counts.existing}</b>existing (baseline)</div><div><b>${r.counts.fixed}</b>fixed since baseline</div></div>
${r.issues.length ? `<h2>Issues</h2><div class="card"><table><thead><tr><th></th><th>Rule</th><th>Element</th><th>Fix</th></tr></thead><tbody>${rows([...r.issues].sort((a, b) => (a.status === 'new' ? 0 : 1) - (b.status === 'new' ? 0 : 1)))}</tbody></table></div>` : ''}
${r.keyboard.map(k => `<h2>Keyboard order: ${esc(new URL(k.url).pathname)}</h2><div class="card"><ol>${k.order.map(o => `<li><code>${esc(o)}</code></li>`).join('') || '<li>Nothing could be reached with Tab.</li>'}</ol></div>`).join('')}
<h2>Still needs a person</h2><p class="sum">Automated rules catch only part of what matters. Check these by hand before shipping:</p><div class="card"><ul>${r.manual.map(m => `<li>${esc(m)}</li>`).join('')}</ul></div>
</main></body></html>`;
}

export async function main(args) {
  const list = urlList(args, { serve: !!args.serve });
  if (list.length > 50) fail('--url takes at most 50 pages per run.');
  const root = args.root !== undefined ? existingDir(str(args, 'root'), 'Project folder') : path.resolve('.');
  const out = str(args, 'out') || path.join(root, '.design/a11y');
  const baselineFile = str(args, 'baseline') || path.join(out, 'baseline.json');
  const widths = nums(args, 'widths', { min: 200, max: 4000, maxItems: 6 });
  let baseline = null;
  if (!args['update-baseline'] && fs.existsSync(baselineFile)) {
    baseline = readJson(baselineFile, 'Baseline file');
    if (!baseline || !Array.isArray(baseline.issues) || baseline.issues.some(x => typeof x !== 'string')) fail(`${baselineFile} is not an a11y baseline (it needs an "issues" list). Delete it or run with --update-baseline.`);
  }
  const ctxFile = path.join(root, '.design/context.json');
  let tokens = [];
  try { const t = JSON.parse(fs.readFileSync(ctxFile, 'utf8')).tokens; if (Array.isArray(t)) tokens = t.filter(x => x && typeof x === 'object'); } catch { }
  const report = await withTarget({ ...args, url: '/' }, (_u, srv) => scan({
    urls: list.map(u => srv ? new URL(u.replace(/^\/?/, '/'), srv.url).href : u),
    widths, baseline, tokens, keyboard: !args['no-keyboard'],
  }));
  fs.mkdirSync(out, { recursive: true });
  fs.writeFileSync(path.join(out, 'report.json'), JSON.stringify(report, null, 2) + '\n');
  fs.writeFileSync(path.join(out, 'report.html'), html(report));
  if (args['update-baseline']) {
    fs.writeFileSync(baselineFile, JSON.stringify({ createdAt: report.createdAt, issues: report.issues.map(i => i.fp) }, null, 2) + '\n');
    console.log(`Baseline saved with ${report.issues.length} known issues: ${baselineFile}. Future runs fail only on new ones.`);
  }
  if (args.json) console.log(JSON.stringify(report, null, 2));
  else if (!args['update-baseline']) {
    for (const i of report.issues.filter(x => x.status === 'new')) console.log(`new       ${i.rule.padEnd(20)} ${i.target}\n          ${i.fix || i.help}`);
    if (report.counts.existing) console.log(`\n${report.counts.existing} existing issues are in the baseline (not blocking).`);
    if (report.counts.fixed) console.log(`${report.counts.fixed} baseline issues are now fixed. Run with --update-baseline to lock that in.`);
    console.log(`\nStill needs a person: ${MANUAL.length} checks automation cannot do (see report).`);
    console.log(`${report.counts.new ? `${report.counts.new} new issues` : 'No new issues'}. Report: ${path.join(out, 'report.html')}`);
  }
  return report.counts.new && !args['update-baseline'] ? 1 : 0;
}
