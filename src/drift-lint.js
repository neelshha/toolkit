// Drift Lint: deterministic checks over any web or app codebase, using the
// token map from the Context Pack. The "AI step" is limited to naming the
// nearest token, so findings are explainable and false alarms stay rare.
import fs from 'node:fs';
import path from 'node:path';
import { walk, rel, loadConfig, readText, globToRe } from './scan.js';
import { num, fail } from './args.js';
import { buildContext } from './context-pack.js';
import { resolveToken } from './mcp-server.js';

const EXTS = ['.css', '.scss', '.tsx', '.jsx', '.ts', '.js', '.vue', '.svelte', '.html'];
const MARKUP = ['.tsx', '.jsx', '.vue', '.svelte', '.html'];
const RAW = { button: ['Button'], input: ['Input', 'TextField'], select: ['Select'], textarea: ['Textarea', 'TextArea'], dialog: ['Dialog', 'Modal'], a: ['Link'], img: ['Image'], table: ['Table'] };
const SPACE_PROPS = 'padding|margin|gap|row-gap|column-gap|inset|padding-(?:top|right|bottom|left|inline|block)(?:-start|-end)?|margin-(?:top|right|bottom|left|inline|block)(?:-start|-end)?';
const TW_SPACE = 'p|px|py|pt|pr|pb|pl|ps|pe|m|mx|my|mt|mr|mb|ml|ms|me|gap|gap-x|gap-y|space-x|space-y';
// Files named for colours (spreadsheet-grid-colors.ts, chart-theme-utils.ts, editor-themes.ts) are palettes: literals are their job.
const PALETTE_FILE = /(^|[-_.])(colou?rs?|palettes?|themes?)([-_.]|$)/i;
const LOOPING_ANIMATION = /\binfinite\b|\bInfinity\b|(?<=["'`\s])animate-(?:pulse|spin|ping|bounce)\b/;
const MOTION_SETUP = /initial|exit|animate|variants|keyframes|\bfrom\b|transform|transition|motion/i;

function loadCtx(root) {
  const p = path.join(root, '.design/context.json');
  if (!fs.existsSync(p)) return buildContext(root);
  try {
    const c = JSON.parse(fs.readFileSync(p, 'utf8'));
    if (c && Array.isArray(c.tokens) && Array.isArray(c.components)) return c;
  } catch { }
  console.error('Note: .design/context.json is unreadable or out of date; rebuilding it in memory. Run det context-pack to refresh it.');
  return buildContext(root);
}

export function lintText(text, file, ctx, opts = {}) {
  const ext = path.extname(file);
  const isCss = ext === '.css' || ext === '.scss';
  const isMarkup = MARKUP.includes(ext);
  const isPaletteFile = !isMarkup && PALETTE_FILE.test(path.basename(file, ext));
  const grid = ctx.config?.grid ?? 4;
  const maxMs = ctx.config?.maxDurationMs ?? 300;
  const compNames = new Set(ctx.components.map(c => c.name));
  const compFiles = new Set(ctx.components.map(c => c.file));
  const isComponentFile = compFiles.has(file);
  const knownVars = new Set(ctx.tokens.map(t => t.cssVar));
  const findings = [];
  let good = 0;
  const lines = text.split('\n');
  const add = (f) => findings.push({ file, ...f });

  const nearest = (value, kind) => resolveToken(ctx, value, kind)[0];
  const fixFor = (t, raw, line, col, wrapQuotes) => t && { line, col, from: raw, to: wrapQuotes ? `'var(${t.cssVar})'` : `var(${t.cssVar})` };

  lines.forEach((ln, i) => {
    const line = i + 1;
    if (/det-ignore(?!-next)/.test(ln) || /det-ignore-next-line/.test(lines[i - 1] || '')) return;
    const trimmed = ln.trim();
    if (/^(\/\/|\*|\/\*)/.test(trimmed)) return;
    const isVarDef = /^\s*--[\w-]+\s*:/.test(ln);

    // good: token references and component usages
    for (const m of ln.matchAll(/var\((--[\w-]+)/g)) if (knownVars.has(m[1])) good++;
    if (isMarkup) for (const m of ln.matchAll(/<([A-Z]\w*)/g)) if (compNames.has(m[1])) good++;

    /* colour */
    if (!isVarDef && !isPaletteFile) {
      const colorRe = isCss
        ? /(#[0-9a-fA-F]{3,8}\b|rgba?\([^)]*\)|hsla?\([^)]*\))/g
        : /(?<=['"`[(:,\s])(#(?:[0-9a-fA-F]{8}|[0-9a-fA-F]{6}|[0-9a-fA-F]{3,4})|rgba?\([\d\s.,%/]+\)|hsla?\([\d\s.,%/deg]+\))(?=['"`\]);,\s]|$)/g;
      for (const m of ln.matchAll(colorRe)) {
        const raw = m[1];
        // hsl(var(--primary)) and rgb(var(--ink) / 0.5) wrap a token, they are not literals.
        if (/^\w+\(\s*var\(/.test(raw)) continue;
        // A custom-property definition is a token, even when several share one minified line.
        if (isCss && /--[\w-]+\s*:[^;{}]*$/.test(ln.slice(Math.max(0, m.index - 300), m.index))) continue;
        if (/^#/.test(raw) && ![4, 5, 7, 9].includes(raw.length)) continue;
        if (!isCss && /^#/.test(raw)) {
          const before = ln.slice(0, m.index);
          // Anchors and ids (href="#add", to='#top') are not colours.
          if (/(href|to|id|for|src|action|target|hash|xlinkHref|xlink:href)\s*[=:]\s*\{?\s*['"`]$/i.test(before)) continue;
          // Short hex outside a clear colour context is too ambiguous to flag.
          if (raw.length <= 5 && !/\[$/.test(before) && !/colou?r|bg|background|fill|stroke|border|shadow|outline|style|theme|tint/i.test(ln)) continue;
        }
        const t = nearest(raw);
        if (!t) { add({ line, col: m.index + 1, severity: 'warning', rule: 'color/hardcoded', ruleId: 'DS-2', message: `${raw} is hard-coded and there are no colour tokens to map it to.` }); continue; }
        if (t.exact) add({ line, col: m.index + 1, severity: 'error', rule: 'color/hardcoded', ruleId: 'DS-2', message: `${raw} is token ${t.token}.`, suggestion: `var(${t.cssVar})`, fix: fixFor(t, raw, line, m.index) });
        else if (t.distance < 6) add({ line, col: m.index + 1, severity: 'error', rule: 'color/hardcoded', ruleId: 'DS-2', message: `${raw} is not a token. Nearest is ${t.token} (${t.value}, ΔE ${t.distance}); likely meant that.`, suggestion: `var(${t.cssVar})` });
        else add({ line, col: m.index + 1, severity: 'warning', rule: 'color/hardcoded', ruleId: 'DS-2', message: `${raw} has no close token (nearest ${t.token}, ΔE ${t.distance}). Add a token or ask.` });
      }
    }

    /* spacing */
    const spaceVals = [];
    if (isCss && !isVarDef) {
      const m = ln.match(new RegExp(`(?:^|[\\s;{])(${SPACE_PROPS})\\s*:\\s*([^;]+)`));
      if (m) for (const v of m[2].matchAll(/(-?\d+(?:\.\d+)?)px/g)) spaceVals.push({ px: +v[1], raw: v[0], col: m.index + m[0].indexOf(m[2]) + v.index + 1 });
    }
    if (!isCss) {
      for (const m of ln.matchAll(/\b(padding|margin|gap|rowGap|columnGap)(?:Top|Right|Bottom|Left|Inline|Block|X|Y)?\s*:\s*(['"]?)(-?\d+(?:\.\d+)?)(px)?\2/g))
        spaceVals.push({ px: +m[3], raw: m[0].slice(m[0].indexOf(m[2] + m[3])), col: m.index + 1, js: true });
      for (const m of ln.matchAll(new RegExp(`(?<=["'\`\\s])-?(?:${TW_SPACE})-\\[(-?\\d+(?:\\.\\d+)?)px\\]`, 'g')))
        spaceVals.push({ px: +m[1], raw: `${m[1]}px`, col: m.index + 1, tw: true });
    }
    for (const s of spaceVals) {
      // 1px and below is a hairline: border overlap (margin: -1px) or sub-pixel nudges, never a spacing step.
      if (Math.abs(s.px) <= 1) continue;
      const t = nearest(`${Math.abs(s.px)}px`, 'space|spacing|gap');
      if (grid && Math.abs(s.px) % grid !== 0) {
        add({ line, col: s.col, severity: 'error', rule: 'space/off-grid', ruleId: 'DS-3', message: `${Math.abs(s.px)}px is off the ${grid}px grid${t ? `; nearest token ${t.token} (${t.value})` : ''}.`, suggestion: t && `var(${t.cssVar})` });
      } else if (t?.exact) {
        add({ line, col: s.col, severity: 'warning', rule: 'space/hardcoded', ruleId: 'DS-2', message: `${Math.abs(s.px)}px is token ${t.token}.`, suggestion: `var(${t.cssVar})`, fix: s.px > 0 && !s.js ? fixFor(t, s.raw, line, s.col - 1) : undefined });
      } else if (t) {
        add({ line, col: s.col, severity: 'warning', rule: 'space/hardcoded', ruleId: 'DS-2', message: `${Math.abs(s.px)}px is on the grid but not a spacing token; nearest ${t.token} (${t.value}). Use it, or add a token.`, suggestion: `var(${t.cssVar})` });
      }
    }

    /* radius */
    const radius = isCss ? ln.match(/border(?:-[a-z]+)*-radius\s*:\s*(\d+(?:\.\d+)?)px/) : ln.match(/borderRadius\s*:\s*['"]?(\d+(?:\.\d+)?)(?:px)?/) || ln.match(/\brounded(?:-[a-z]+)?-\[(\d+(?:\.\d+)?)px\]/);
    if (radius && !isVarDef && +radius[1] !== 0 && +radius[1] < 999) {
      const t = nearest(`${radius[1]}px`, 'radius|rounded|corner');
      const col = radius.index + 1;
      if (t?.exact) add({ line, col, severity: 'warning', rule: 'radius/hardcoded', ruleId: 'DS-2', message: `${radius[1]}px radius is token ${t.token}.`, suggestion: `var(${t.cssVar})`, fix: isCss ? fixFor(t, `${radius[1]}px`, line, ln.indexOf(`${radius[1]}px`, radius.index)) : undefined });
      else add({ line, col, severity: 'warning', rule: 'radius/hardcoded', ruleId: 'DS-2', message: `${radius[1]}px radius is not a token${t ? `; nearest ${t.token} (${t.value})` : ''}.`, suggestion: t && `var(${t.cssVar})` });
    }

    /* raw elements */
    if (isMarkup && !isComponentFile) {
      for (const m of ln.matchAll(/<(button|input|select|textarea|dialog|a|img|table)(?=[\s>/])/g)) {
        const comp = RAW[m[1]].find(n => compNames.has(n));
        if (comp) {
          const c = ctx.components.find(x => x.name === comp);
          add({ line, col: m.index + 1, severity: 'error', rule: 'component/raw-element', ruleId: 'DS-1', message: `Raw <${m[1]}> where <${comp}> exists (${c.file}).`, suggestion: `<${comp}>` });
        }
      }
    }

    /* motion */
    const motionCtx = /transition|animation|animate|duration|ease|keyframes|spring/i.test(ln);
    let m;
    if ((m = ln.match(/transition(?:-property)?\s*:\s*['"]?all\b/) || ln.match(/(?<=["'`\s])transition-all\b/)))
      add({ line, col: m.index + 1, severity: 'error', rule: 'motion/transition-all', ruleId: 'MO-2', message: 'transition: all animates everything, including layout. Name the properties (e.g. transform, opacity).' });
    m = ln.match(/scale\(\s*0\s*\)|\bscale\s*:\s*0(?![.\d])|(?<=["'`\s])scale-0\b/);
    // In script, `scale: 0` is only motion inside an animation setup (initial, variants, keyframes), not in plain data.
    const isPlainDataScale = m && !isCss && m[0].startsWith('scale') && m[0].includes(':') && !MOTION_SETUP.test(lines.slice(Math.max(0, i - 3), i + 1).join('\n'));
    if (m && !isPlainDataScale)
      add({ line, col: m.index + 1, severity: 'error', rule: 'motion/scale-zero', ruleId: 'MO-4', message: 'Animating from scale(0) pops instead of entering. Start from 0.95 with opacity 0.' });
    if (motionCtx && (m = ln.match(/\bease-in\b(?!-out)|easeIn\b(?!Out)/)))
      add({ line, col: m.index + 1, severity: 'warning', rule: 'motion/ease-in', ruleId: 'MO-3', message: 'ease-in starts slow, so UI feels late. Use ease-out (or a custom ease-out curve token).' });
    if (motionCtx && !LOOPING_ANIMATION.test(ln)) {
      for (const d of ln.matchAll(/(?<![\w-])(\d+(?:\.\d+)?)(ms|s)\b/g)) {
        const val = +d[1] * (d[2] === 's' ? 1000 : 1);
        if (val > maxMs && val < 60000) add({ line, col: d.index + 1, severity: 'warning', rule: 'motion/too-long', ruleId: 'MO-1', message: `${d[0]} is over the ${maxMs} ms UI motion cap. Modals, drawers, sheets and toasts may run up to 500 ms.` });
      }
      for (const d of ln.matchAll(/(?<=["'`\s])duration-(?:\[(\d+)ms\]|(\d+))\b/g)) {
        const val = +(d[1] || d[2]);
        if (val > maxMs) add({ line, col: d.index + 1, severity: 'warning', rule: 'motion/too-long', ruleId: 'MO-1', message: `duration ${val}ms is over the ${maxMs} ms UI motion cap. Modals, drawers, sheets and toasts may run up to 500 ms.` });
      }
      if ((m = ln.match(/transition(?:-property)?\s*:[^;]*(?<![\w-])(width|height|top|left|right|bottom|margin|padding)(?![\w-])/)))
        add({ line, col: m.index + 1, severity: 'warning', rule: 'motion/layout-property', ruleId: 'MO-6', message: `Animating ${m[1]} runs layout every frame. Animate transform or opacity instead.` });
    }
  });
  return { findings, good };
}

export function lintFiles(root, files, ctx) {
  const results = [];
  let good = 0, animates = null, hasReduced = false;
  for (const f of files) {
    const text = readText(f);
    if (text === null) continue; // binary or over the size limit
    const r = lintText(text, rel(root, f), ctx);
    results.push(...r.findings); good += r.good;
    if (/prefers-reduced-motion|useReducedMotion|reducedMotion/i.test(text)) hasReduced = true;
    if (!animates) { const i = text.search(/@keyframes|transition\s*:|animation\s*:|<motion\.|\banimate\s*=|withAnimation/); if (i >= 0) animates = { file: rel(root, f), line: text.slice(0, i).split('\n').length }; }
  }
  // Reduced motion may be handled globally in a CSS file outside the linted set.
  if (animates && !hasReduced) hasReduced = walk(root, ['.css', '.scss']).some(f => /prefers-reduced-motion/.test(readText(f) || ''));
  if (animates && !hasReduced) results.push({ file: animates.file, line: animates.line, col: 1, severity: 'warning', rule: 'motion/no-reduced-motion', ruleId: 'MO-5', message: 'This project animates but never checks prefers-reduced-motion.' });
  const bad = results.filter(r => /^(color|space|radius|component)\//.test(r.rule)).length;
  return { findings: results, summary: { files: files.length, errors: results.filter(r => r.severity === 'error').length, warnings: results.filter(r => r.severity === 'warning').length, fixable: results.filter(r => r.fix).length, adherence: good + bad ? Math.round(good / (good + bad) * 100) : 100 } };
}

export function applyFixes(root, findings) {
  const byFile = {};
  for (const f of findings) if (f.fix) (byFile[f.file] ??= []).push(f.fix);
  let n = 0;
  for (const [file, fixes] of Object.entries(byFile)) {
    const p = path.join(root, file);
    const lines = (readText(p) ?? '').split('\n');
    if (lines.length === 1 && !lines[0]) continue;
    fixes.sort((a, b) => b.line - a.line || b.col - a.col);
    for (const fx of fixes) {
      const ln = lines[fx.line - 1];
      if (ln === undefined) continue;
      const at = ln.indexOf(fx.from, Math.max(0, fx.col - 1));
      const idx = at >= 0 ? at : ln.indexOf(fx.from);
      if (idx < 0) continue;
      lines[fx.line - 1] = ln.slice(0, idx) + fx.to + ln.slice(idx + fx.from.length);
      n++;
    }
    fs.writeFileSync(p, lines.join('\n'));
  }
  return n;
}

const C = process.stdout.isTTY ? { red: s => `\x1b[31m${s}\x1b[0m`, yellow: s => `\x1b[33m${s}\x1b[0m`, dim: s => `\x1b[2m${s}\x1b[0m`, bold: s => `\x1b[1m${s}\x1b[0m`, green: s => `\x1b[32m${s}\x1b[0m` } : { red: s => s, yellow: s => s, dim: s => s, bold: s => s, green: s => s };

export async function main(args) {
  const maxW = num(args, 'max-warnings', { def: Infinity, min: 0, int: true });
  const positional = args._.map(String);
  for (const p of positional) if (!fs.existsSync(p)) fail(`Not found: ${p}`);
  const oneDir = positional.length === 1 && fs.statSync(positional[0]).isDirectory();
  if (positional.length > 1 && positional.some(p => fs.statSync(p).isDirectory())) fail('Give one folder, or a list of files, not both.');
  const rootArg = args.root === true ? fail('--root needs a folder.') : args.root;
  const root = path.resolve(rootArg || (oneDir ? positional[0] : '.'));
  if (!fs.existsSync(root) || !fs.statSync(root).isDirectory()) fail(`Folder not found: ${rootArg}`);
  const config = loadConfig(root);
  const ctx = loadCtx(root);
  const tokenSources = new Set(ctx.tokens.map(t => String(t.source || '').split(':')[0]));
  const ignore = config.ignore.map(globToRe);
  let files;
  if (positional.length && !oneDir) {
    files = positional.map(f => path.resolve(f));
    const skipped = files.filter(f => !EXTS.includes(path.extname(f)));
    if (skipped.length && !args.json) console.error(`Skipping ${skipped.length} file${skipped.length === 1 ? '' : 's'} drift-lint does not read (${EXTS.join(' ')}): ${skipped.map(f => path.relative('.', f)).join(', ')}`);
    files = files.filter(f => EXTS.includes(path.extname(f)));
  } else files = walk(root, EXTS);
  files = files.filter(f => { const r = rel(root, f); return !ignore.some(re => re.test(r)) && !/(^|\/)(\.design|test|tests|__tests__)\//.test(r) && !/\.(test|spec|config)\.[jt]sx?$/.test(r) && !/\.min\.(css|js)$/.test(r) && !(tokenSources.has(r) && /\.(css|scss)$/.test(r) && isTokenOnlyCss(f)); });
  let { findings, summary } = lintFiles(root, files, ctx);
  if (args.fix) {
    const n = applyFixes(root, findings);
    ({ findings, summary } = lintFiles(root, files, ctx));
    summary.fixed = n;
  }
  if (args.json) { console.log(JSON.stringify({ summary, findings }, null, 2)); }
  else {
    const byFile = {};
    for (const f of findings) (byFile[f.file] ??= []).push(f);
    for (const [file, list] of Object.entries(byFile)) {
      console.log(C.bold(file));
      for (const f of list.sort((a, b) => a.line - b.line || a.col - b.col)) {
        const sev = f.severity === 'error' ? C.red('error  ') : C.yellow('warning');
        console.log(`  ${String(f.line + ':' + f.col).padEnd(7)} ${sev}  ${f.message}${f.suggestion ? C.dim(`  → ${f.suggestion}`) : ''}  ${C.dim(`${f.rule} ${f.ruleId}${f.fix ? ' (fixable)' : ''}`)}`);
      }
      console.log('');
    }
    const s = summary;
    const line = `${s.errors} error${s.errors === 1 ? '' : 's'}, ${s.warnings} warning${s.warnings === 1 ? '' : 's'} in ${s.files} files · ${s.fixable} fixable with --fix · design-system adherence ${s.adherence}%${s.fixed ? ` · fixed ${s.fixed}` : ''}`;
    console.log(s.errors ? C.red(line) : s.warnings ? C.yellow(line) : C.green(line));
  }
  return summary.errors > 0 || summary.warnings > maxW ? 1 : 0;
}

// A CSS file that only defines custom properties is a token file: skip it.
function isTokenOnlyCss(f) {
  const t = (readText(f) ?? '').replace(/\/\*[\s\S]*?\*\//g, '');
  return t.split(/[;{}]/).map(s => s.trim()).filter(Boolean).every(s => /^--[\w-]+\s*:/.test(s) || /^(:root|@theme|\[data-[\w-]+.*\]|\.dark|html|@media[^{]*|@layer[^{]*)$/.test(s));
}
