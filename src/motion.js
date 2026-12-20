// Motion Inspector: drive a page through a list of actions and catch every
// animation that runs. For each one: duration, easing, animated properties,
// and Emil Kowalski's motion rules (MO-1, MO-3 to MO-6). Then three checks a
// code read cannot do: interrupt each animation halfway and see whether it
// jumps, turn on reduced motion and see what still moves, and record a video
// at quarter speed so a person can judge the feel.
import fs from 'node:fs';
import path from 'node:path';
import { withTarget } from './serve.js';
import { loadConfig } from './scan.js';
import { UsageError, fail, str, num, urlList } from './args.js';
import { launch, open, contextDefaults, isHtml } from './browser.js';

const MAX_ACTIONS = 30, MAX_WAIT = 30000;
const LAYOUT = /^(width|height|top|left|right|bottom|inset.*|margin.*|padding.*|min-.*|max-.*|flex-basis|gap|grid-template.*)$/;
const MOVES = /^(transform|translate|scale|rotate|offset.*)$/;

// "click:#open~press:Escape" = click #open, and to undo it press Escape.
// Write \, or \~ for a literal comma or tilde inside a selector.
export function parseActions(s) {
  const split = (text, sep) => { const out = []; let cur = ''; for (let i = 0; i < text.length; i++) { if (text[i] === '\\' && (text[i + 1] === ',' || text[i + 1] === '~' || text[i + 1] === '\\')) { cur += '\\' + text[++i]; continue; } if (text[i] === sep) { out.push(cur); cur = ''; } else cur += text[i]; } out.push(cur); return out; };
  const unescape = t => t.replace(/\\([,~\\])/g, '$1');
  const list = split(String(s || ''), ',').map(x => x.trim()).filter(Boolean);
  if (!list.length) throw new UsageError('--actions is empty. Example: "click:#menu-btn,hover:.card".');
  if (list.length > MAX_ACTIONS) throw new UsageError(`--actions takes at most ${MAX_ACTIONS} actions.`);
  return list.map(raw => {
    const parts = split(raw, '~');
    if (parts.length > 2) throw new UsageError(`"${unescape(raw)}" has more than one ~. Use one: action~undo (write \\~ for a literal tilde).`);
    const step = (str, undo) => {
      const i = str.indexOf(':');
      const type = (i < 0 ? str : str.slice(0, i)).trim(), arg = i < 0 ? '' : unescape(str.slice(i + 1).trim());
      const allowed = undo ? ['click', 'hover', 'press', 'focus', 'wait', 'unhover', 'blur'] : ['click', 'hover', 'press', 'focus', 'wait'];
      if (!allowed.includes(type)) throw new UsageError(`Unknown action "${unescape(str)}". Use click:, hover:, press:, focus: or wait:${undo ? ' (or unhover / blur to undo)' : ''}.`);
      if (['click', 'hover', 'press', 'focus'].includes(type) && !arg) throw new UsageError(`"${unescape(str)}" needs a ${type === 'press' ? 'key, e.g. press:Escape' : `selector, e.g. ${type}:#menu-btn`}.`);
      if (type === 'wait') { const ms = Number(arg); if (!arg || !Number.isFinite(ms) || ms < 0 || ms > MAX_WAIT) throw new UsageError(`"${unescape(str)}": wait takes milliseconds from 0 to ${MAX_WAIT}.`); }
      return { type, arg };
    };
    const a = step(parts[0], false);
    return { raw: unescape(raw), ...a, reverse: parts[1] !== undefined ? step(parts[1], true) : null };
  });
}

// Classify an easing string. Returns 'ease-in' when the curve starts slow and ends fast.
export function easingKind(e) {
  e = String(e || '').trim();
  if (/^ease-in$/.test(e)) return 'ease-in';
  const m = e.match(/cubic-bezier\(\s*([-\d.]+)\s*,\s*([-\d.]+)\s*,\s*([-\d.]+)\s*,\s*([-\d.]+)\s*\)/);
  if (!m) return e.startsWith('ease-out') ? 'ease-out' : e || 'linear';
  const [x1, y1, x2, y2] = m.slice(1).map(Number);
  const startSlope = x1 ? y1 / x1 : Infinity;
  const endSlope = x2 >= 1 ? Infinity : (1 - y2) / (1 - x2);
  if (startSlope < 0.5 && endSlope > 1.2) return 'ease-in';
  if (startSlope > 1.2 && endSlope < 0.8) return 'ease-out';
  return 'custom';
}

// Runs in the page: remember every animation that starts.
const INIT = () => {
  const m = window.__motion = { seen: new WeakSet(), list: [] };
  const describe = el => {
    if (!el || el.nodeType !== 1) return 'unknown';
    const parts = [];
    for (let e = el, n = 0; e && e.nodeType === 1 && n < 3; e = e.parentElement, n++) {
      parts.unshift(e.tagName.toLowerCase() + (e.id ? '#' + e.id : '') + (e.classList.length ? '.' + [...e.classList].slice(0, 2).join('.') : ''));
      if (e.id) break;
    }
    return parts.join(' > ');
  };
  m.describe = describe;
  m.add = a => {
    if (!a || m.seen.has(a)) return;
    m.seen.add(a);
    m.list.push(a);
  };
  m.sweep = () => document.getAnimations().forEach(m.add);
  for (const ev of ['transitionrun', 'animationstart']) addEventListener(ev, e => e.target.getAnimations?.().forEach(m.add), true);
  const animate = Element.prototype.animate;
  Element.prototype.animate = function (...args) { const a = animate.apply(this, args); m.add(a); return a; };
  m.info = a => {
    const eff = a.effect, t = eff?.getTiming?.() || {}, kf = eff?.getKeyframes?.() || [];
    const skip = new Set(['offset', 'computedOffset', 'easing', 'composite']);
    const props = a.transitionProperty ? [a.transitionProperty] : [...new Set(kf.flatMap(k => Object.keys(k).filter(p => !skip.has(p))))];
    const css = p => p.replace(/[A-Z]/g, c => '-' + c.toLowerCase());
    return {
      target: describe(eff?.target),
      kind: a.constructor.name === 'CSSTransition' ? 'transition' : a.constructor.name === 'CSSAnimation' ? 'keyframes' : 'script',
      name: a.animationName || a.transitionProperty || a.id || '',
      duration: typeof t.duration === 'number' ? Math.round(t.duration) : 0,
      delay: Math.round(t.delay || 0),
      iterations: t.iterations === Infinity ? 'infinite' : t.iterations,
      easing: [t.easing, ...kf.map(k => k.easing)].filter(e => e && e !== 'linear')[0] || t.easing || 'linear',
      props: props.map(css),
      keyframes: kf.map(k => Object.fromEntries(Object.entries(k).filter(([p]) => !skip.has(p)).map(([p, v]) => [css(p), String(v)]))),
    };
  };
};

function rulesFor(a, maxMs) {
  const out = [];
  const once = a.iterations !== 'infinite';
  if (once && a.duration > maxMs) out.push({ id: 'MO-1', severity: 'warning', message: `${a.duration} ms is over the ${maxMs} ms cap for UI motion (modals, drawers, sheets and toasts may run up to 500 ms).` });
  if (easingKind(a.easing) === 'ease-in') out.push({ id: 'MO-3', severity: 'warning', message: `Eases in (${a.easing}): it starts slow, so it feels late. Use an ease-out curve.` });
  if (a.keyframes.some(k => /scale\(\s*0(\s*[,)])|scale\(\s*0\s*\)|^0$/.test(k.transform || '') || /^0(\s|$)/.test(k.scale || '') || /matrix\(\s*0\s*,\s*0\s*,\s*0\s*,\s*0/.test(k.transform || '')))
    out.push({ id: 'MO-4', severity: 'error', message: 'Animates from scale(0). Start from about 0.95 with opacity 0.' });
  const layout = a.props.filter(p => LAYOUT.test(p));
  if (layout.length) out.push({ id: 'MO-6', severity: 'warning', message: `Animates ${layout.join(', ')}, which runs layout every frame. Animate transform or opacity.` });
  return out;
}

async function runAction(page, a, { reverse = false } = {}) {
  const step = reverse ? (a.reverse || defaultReverse(a)) : a;
  if (!step) return;
  const label = `${step.type}${step.arg ? ':' + step.arg : ''}`;
  try {
    switch (step.type) {
      case 'click': await page.evaluate(sel => {
        let el; try { el = document.querySelector(sel); } catch { throw new Error(`BADSEL`); }
        if (!el) throw new Error('NOMATCH');
        el.click();
      }, step.arg); break;
      case 'hover': await page.hover(step.arg, { force: true, timeout: 5000 }); break;
      case 'unhover': await page.mouse.move(1, 1); break;
      case 'press': await page.keyboard.press(step.arg); break;
      case 'focus': await page.focus(step.arg, { timeout: 5000 }); break;
      case 'blur': await page.evaluate(() => document.activeElement?.blur()); break;
      case 'wait': await page.waitForTimeout(Math.min(MAX_WAIT, +step.arg || 0)); break;
    }
  } catch (e) {
    const m = e.message || '';
    if (/BADSEL|is not a valid selector|Unexpected token|SyntaxError/.test(m)) throw new UsageError(`"${label}": not a valid CSS selector.`);
    if (/NOMATCH|Timeout|waiting for/i.test(m)) throw new UsageError(`"${label}": no element matches ${step.arg} (or it never became visible).`);
    if (/Unknown key/i.test(m)) throw new UsageError(`"${label}": unknown key. Use names like Escape, Enter, Tab, ArrowDown or a single character.`);
    throw e;
  }
}
const defaultReverse = a => ({ click: a, press: a, hover: { type: 'unhover', arg: '' }, focus: { type: 'blur', arg: '' } })[a.type] || null;

const settle = page => page.evaluate(() => Promise.race([
  Promise.all(document.getAnimations().filter(a => a.effect?.getTiming().iterations !== Infinity).map(a => a.finished.catch(() => {}))),
  new Promise(r => setTimeout(r, 3000)),
]));
const twoFrames = page => page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))));

// Animations that start after one action, as plain data.
async function capture(page, a) {
  const before = await page.evaluate(() => window.__motion.list.length);
  await runAction(page, a);
  await twoFrames(page);
  await page.waitForTimeout(60);
  return page.evaluate(n => { window.__motion.sweep(); return window.__motion.list.slice(n).map(window.__motion.info); }, before);
}

async function fresh(browser, url, opts = {}) {
  const ctx = await browser.newContext({ ...contextDefaults, viewport: { width: 1280, height: 800 }, ...opts });
  const page = await ctx.newPage();
  await page.addInitScript(INIT);
  await page.addInitScript(SAMPLE);
  try {
    await open(page, url, { idleMs: 2000 });
    if (!(await isHtml(page))) throw new UsageError(`${url} is not an HTML page, so there is nothing to animate.`);
  } catch (e) { await ctx.close().catch(() => {}); throw e; }
  await settle(page);
  return { ctx, page };
}

// Interrupt: start the action, freeze every animation at its halfway point,
// undo the action, and see how far things jump in the first frame.
async function interrupt(browser, url, actions, i) {
  const { ctx, page } = await fresh(browser, url);
  try {
    for (const a of actions.slice(0, i)) { await runAction(page, a); await settle(page); }
    const a = actions[i];
    if (!(a.reverse || defaultReverse(a))) return null;
    const n0 = await page.evaluate(() => window.__motion.list.length);
    await runAction(page, a);
    await twoFrames(page);
    const before = await page.evaluate(n0 => {
      const m = window.__motion; m.sweep();
      const anims = m.list.slice(n0).filter(x => x.playState !== 'finished' && x.effect?.target && x.effect.getTiming().iterations !== Infinity);
      const els = new Set();
      for (const x of anims) { const d = x.effect.getTiming().duration; x.pause(); x.currentTime = (x.effect.getTiming().delay || 0) + d / 2; els.add(x.effect.target); }
      window.__motionEls = [...els];
      return window.__motionSample();
    }, n0).catch(() => null);
    if (!before || !before.length) return { tested: false };
    await runAction(page, a, { reverse: true });
    const after = await page.evaluate(() => window.__motionSample());
    const jumps = [];
    before.forEach((b, k) => {
      const c = after[k];
      const d = {
        opacity: Math.abs(b.opacity - c.opacity),
        move: Math.hypot(b.tx - c.tx, b.ty - c.ty),
        scale: Math.abs(b.sx - c.sx),
        size: Math.max(Math.abs(b.w - c.w), Math.abs(b.h - c.h)),
      };
      const why = [];
      if (d.opacity > 0.2) why.push(`opacity ${b.opacity.toFixed(2)} → ${c.opacity.toFixed(2)}`);
      if (d.move > 12) why.push(`moves ${Math.round(d.move)}px`);
      if (d.scale > 0.1) why.push(`scale ${b.sx.toFixed(2)} → ${c.sx.toFixed(2)}`);
      if (d.size > 24) why.push(`size changes ${Math.round(d.size)}px`);
      if (why.length) jumps.push({ target: b.target, change: c.hidden && !b.hidden ? 'disappears at once' : why.join(', '), vanished: c.hidden && !b.hidden });
    });
    return { tested: true, jumps };
  } finally { await ctx.close(); }
}

const SAMPLE = () => {
  window.__motionSample = () => (window.__motionEls || []).map(el => {
    const cs = getComputedStyle(el);
    const hidden = cs.display === 'none' || cs.visibility === 'hidden' || !el.isConnected;
    const mx = new DOMMatrixReadOnly(cs.transform === 'none' ? undefined : cs.transform);
    const r = el.getBoundingClientRect();
    return { target: window.__motion.describe(el), hidden, opacity: hidden ? 0 : +cs.opacity, tx: mx.m41, ty: mx.m42, sx: Math.hypot(mx.a, mx.b), w: r.width, h: r.height };
  });
};

// Reduced motion: which animations still move things?
async function reduced(browser, url, actions) {
  const { ctx, page } = await fresh(browser, url, { reducedMotion: 'reduce' });
  const out = [];
  try {
    for (const a of actions) {
      const anims = await capture(page, a);
      for (const x of anims) {
        const moving = x.props.filter(p => MOVES.test(p) || LAYOUT.test(p));
        if (moving.length && x.duration > 0) out.push({ action: a.raw, target: x.target, props: moving, duration: x.duration });
      }
      await settle(page);
    }
  } finally { await ctx.close(); }
  return out;
}

// Frame timing with the CPU slowed 4x.
async function frames(browser, url, actions, cpu) {
  const { ctx, page } = await fresh(browser, url);
  const cdp = await ctx.newCDPSession(page);
  await cdp.send('Emulation.setCPUThrottlingRate', { rate: cpu });
  const out = [];
  try {
    for (const a of actions) {
      await page.evaluate(() => { const f = window.__frames = []; const tick = t => { f.push(t); if (f.length < 400) window.__raf = requestAnimationFrame(tick); }; window.__raf = requestAnimationFrame(tick); });
      await runAction(page, a);
      await page.waitForTimeout(60);
      await settle(page);
      const ts = await page.evaluate(() => { cancelAnimationFrame(window.__raf); return window.__frames; });
      const gaps = ts.slice(1).map((t, i) => t - ts[i]);
      out.push({ action: a.raw, frames: gaps.length, longest: Math.round(Math.max(0, ...gaps)), long: gaps.filter(g => g > 50).length });
    }
  } finally { await ctx.close(); }
  return out;
}

// One video of every action and its undo, at quarter speed.
async function video(browser, url, actions, out) {
  const ctx = await browser.newContext({ ...contextDefaults, viewport: { width: 1280, height: 800 }, recordVideo: { dir: out, size: { width: 1280, height: 800 } } });
  const page = await ctx.newPage();
  await page.addInitScript(INIT);
  await open(page, url, { idleMs: 2000 });
  const cdp = await ctx.newCDPSession(page);
  await cdp.send('Animation.enable');
  await cdp.send('Animation.setPlaybackRate', { playbackRate: 0.25 });
  for (const a of actions) {
    await page.waitForTimeout(300);
    await runAction(page, a);
    await page.waitForTimeout(150);
    await settle(page);
    await page.waitForTimeout(300);
  }
  for (const a of [...actions].reverse()) { if (a.reverse || defaultReverse(a)) { await runAction(page, a, { reverse: true }); await page.waitForTimeout(150); await settle(page); await page.waitForTimeout(300); } }
  const v = page.video();
  await ctx.close();
  if (!v) return null;
  const file = 'slow-motion.webm';
  fs.renameSync(await v.path(), path.join(out, file));
  return file;
}

export async function run({ url, actions, maxMs = 300, out = '.design/motion', cpu = 4, record = true }) {
  fs.mkdirSync(out, { recursive: true });
  const browser = await launch();
  const steps = [];
  let reducedMotion = [], frameTiming = [], file = null;
  try {
    await passes();
  } catch (e) {
    // An action that loads another page destroys what was being measured.
    if (/context was destroyed|navigat|Target page, context or browser has been closed|frame was detached/i.test(e.message)) throw new UsageError('An action navigated to another page (a link or form submit). Motion Inspector measures animations on one page: pick actions that stay on it.');
    throw e;
  } finally { await browser.close(); }
  async function passes() {
    // Pass 1: what runs, and does it follow the rules.
    const { ctx, page } = await fresh(browser, url);
    try {
      for (const a of actions) {
        const anims = (await capture(page, a)).map(x => ({ ...x, issues: rulesFor(x, maxMs) }));
        steps.push({ action: a.raw, animations: anims });
        await settle(page);
      }
    } finally { await ctx.close(); }
    // Pass 2: interrupt each action halfway.
    for (let i = 0; i < actions.length; i++) {
      if (!steps[i].animations.some(x => x.iterations !== 'infinite' && x.duration > 0)) continue;
      const r = await interrupt(browser, url, actions, i);
      steps[i].interrupt = r;
      for (const j of r?.jumps || []) {
        const anim = steps[i].animations.find(x => x.target === j.target) || steps[i].animations[0];
        anim.issues.push({ id: 'INT', severity: 'error', message: `Jumps when undone halfway (${j.change}). ${j.vanished ? 'It is removed with no exit, so a half-open state snaps away. Keep it mounted and transition it out from its current value.' : anim.kind === 'keyframes' ? 'Keyframe animations restart instead of reversing: use a transition, or a spring that retargets.' : 'Animate the exit from the current value instead of resetting.'}` });
      }
    }
    // Pass 3 and 4: reduced motion, frame timing.
    reducedMotion = await reduced(browser, url, actions);
    frameTiming = await frames(browser, url, actions, cpu);
    if (record) file = await video(browser, url, actions, out);
  }

  for (const r of reducedMotion) {
    const step = steps.find(s => s.action === r.action);
    const anim = step?.animations.find(x => x.target === r.target && x.props.some(p => r.props.includes(p))) || step?.animations.find(x => x.target === r.target);
    if (!step) continue;
    if (!anim) step.animations.push({ target: r.target, kind: 'reduced motion only', name: '', duration: r.duration, delay: 0, iterations: 1, easing: '', props: r.props, keyframes: [], issues: [] });
    (anim || step.animations.at(-1)).issues.push({ id: 'MO-5', severity: 'warning', message: `Still animates ${r.props.join(', ')} with reduced motion on. Keep a fade, or no motion.` });
  }
  const all = steps.flatMap(s => s.animations.flatMap(a => a.issues));
  const report = {
    createdAt: new Date().toISOString(), url, maxMs, cpu,
    errors: all.filter(i => i.severity === 'error').length,
    warnings: all.filter(i => i.severity === 'warning').length,
    steps, reducedMotion, frameTiming, video: file,
  };
  report.passed = report.errors === 0;
  fs.writeFileSync(path.join(out, 'report.json'), JSON.stringify(report, null, 2) + '\n');
  fs.writeFileSync(path.join(out, 'report.html'), html(report));
  return report;
}

function html(r) {
  const esc = s => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const sev = s => `<span class="pill ${s === 'error' ? 'bad' : 'warn'}">${s}</span>`;
  return `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Motion Inspector report</title>
<style>:root{color-scheme:light dark;--bg:light-dark(#f7f6f3,#121212);--paper:light-dark(#fff,#1b1b1b);--ink2:light-dark(#5c5a56,#a9a7a2);--line:light-dark(rgb(0 0 0/.09),rgb(255 255 255/.1));--bad:light-dark(#c4281c,#ff6b5e);--warn:light-dark(#8a5a00,#f0b44c);--good:light-dark(#18794e,#4cc38a)}
body{margin:0;background:var(--bg);font:15px/1.5 system-ui,sans-serif}main{max-width:1100px;margin:0 auto;padding:32px 20px}h1{margin:0 0 4px;font-size:28px}h2{font-size:17px;margin:0 0 12px}.sum{color:var(--ink2);margin:0 0 24px}
.p{background:var(--paper);border:1px solid var(--line);border-radius:16px;padding:20px;margin-bottom:20px}video{width:100%;border-radius:10px;border:1px solid var(--line);background:#000}
.pill{font-size:12px;font-weight:600;padding:2px 9px;border-radius:999px;white-space:nowrap}.good{color:var(--good);background:color-mix(in srgb,var(--good) 14%,transparent)}.bad{color:var(--bad);background:color-mix(in srgb,var(--bad) 14%,transparent)}.warn{color:var(--warn);background:color-mix(in srgb,var(--warn) 14%,transparent)}
table{width:100%;border-collapse:collapse;font-size:13px}th,td{text-align:left;padding:7px 8px;border-bottom:1px solid var(--line);vertical-align:top}th{color:var(--ink2);font-weight:600}code{font-size:12px;overflow-wrap:anywhere}ul{margin:4px 0 0;padding-left:18px}</style></head><body><main>
<h1>Motion Inspector</h1><p class="sum">${esc(r.url)} · ${r.errors} errors, ${r.warnings} warnings · cap ${r.maxMs} ms · ${r.passed ? 'passed' : 'failed'}</p>
${r.video ? `<section class="p"><h2>Quarter speed</h2><video src="${r.video}" controls muted playsinline></video></section>` : ''}
${r.steps.map(s => `<section class="p"><h2><code>${esc(s.action)}</code> ${s.interrupt?.tested ? (s.interrupt.jumps.length ? '<span class="pill bad">jumps when interrupted</span>' : '<span class="pill good">smooth when interrupted</span>') : ''}</h2>
${s.animations.length ? `<table><thead><tr><th>Element</th><th>Kind</th><th>Properties</th><th>Duration</th><th>Easing</th><th>Issues</th></tr></thead><tbody>${s.animations.map(a => `<tr><td><code>${esc(a.target)}</code></td><td>${a.kind}${a.name && a.kind === 'keyframes' ? ` <code>${esc(a.name)}</code>` : ''}</td><td>${esc(a.props.join(', '))}</td><td>${a.duration} ms${a.iterations === 'infinite' ? ' ∞' : ''}</td><td><code>${esc(a.easing)}</code></td><td>${a.issues.length ? `<ul>${a.issues.map(i => `<li>${sev(i.severity)} <b>${i.id}</b> ${esc(i.message)}</li>`).join('')}</ul>` : '<span class="pill good">ok</span>'}</td></tr>`).join('')}</tbody></table>` : '<p class="sum">No animation ran.</p>'}</section>`).join('')}
<section class="p"><h2>Frames with the CPU ${r.cpu}x slower</h2><table><thead><tr><th>Action</th><th>Frames</th><th>Longest</th><th>Over 50 ms</th></tr></thead><tbody>${r.frameTiming.map(f => `<tr><td><code>${esc(f.action)}</code></td><td>${f.frames}</td><td>${f.longest} ms</td><td>${f.long}</td></tr>`).join('')}</tbody></table></section>
</main></body></html>`;
}

export async function main(args) {
  const urls = urlList(args, { serve: !!args.serve });
  if (urls.length > 1) fail('motion takes one --url at a time.');
  const actions = parseActions(str(args, 'actions', { required: true, hint: '"click:#menu-btn,hover:.card" (add ~ for a custom undo: "click:#open~press:Escape")' }));
  const root = str(args, 'root') || '.';
  if (!fs.existsSync(root)) fail(`Project folder not found: ${root}`);
  const config = loadConfig(root);
  const opts = {
    maxMs: num(args, 'max-ms', { def: config.maxDurationMs, min: 1, max: 10000 }),
    out: str(args, 'out'),
    cpu: num(args, 'cpu', { min: 1, max: 20 }),
    record: !args['no-video'],
  };
  const report = await withTarget({ ...args, url: urls[0] }, url => run({ url, actions, ...opts }));
  if (args.json) { console.log(JSON.stringify(report, null, 2)); return report.passed ? 0 : 1; }
  for (const s of report.steps) {
    const it = s.interrupt?.tested ? (s.interrupt.jumps.length ? '  [jumps when interrupted]' : '  [smooth when interrupted]') : '';
    console.log(`\n${s.action}${it}`);
    if (!s.animations.length) console.log('  no animation ran');
    for (const a of s.animations) {
      console.log(`  ${a.target}  ${a.kind}  ${a.props.join(', ')}  ${a.duration} ms  ${a.easing}`);
      for (const i of a.issues) console.log(`    ${i.severity === 'error' ? 'x' : '!'} ${i.id} ${i.message}`);
    }
  }
  const slow = report.frameTiming.filter(f => f.long);
  if (slow.length) console.log(`\nLong frames with the CPU ${report.cpu}x slower: ${slow.map(f => `${f.action} (${f.long}, longest ${f.longest} ms)`).join('; ')}`);
  console.log(`\n${report.errors} errors, ${report.warnings} warnings. ${report.passed ? 'Passed' : 'Failed'}. Report${report.video ? ' and quarter-speed video' : ''}: ${args.out || '.design/motion'}/`);
  return report.passed ? 0 : 1;
}
