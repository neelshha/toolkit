// Discovers tokens and components in any repo. No framework assumptions:
// tokens come from DTCG JSON and CSS custom properties; components from file
// names and exported functions in .tsx/.jsx/.vue/.svelte/.swift files.
import fs from 'node:fs';
import path from 'node:path';
import { parseColor, toHex } from './color.js';
import { readJson, fail } from './args.js';

// Files larger than this, or that look binary, are skipped: they are generated
// bundles or assets, not source a person wrote.
export const MAX_BYTES = 5_000_000;
export function readText(f) {
  let buf;
  try { if (fs.statSync(f).size > MAX_BYTES) return null; buf = fs.readFileSync(f); } catch { return null; }
  if (buf.subarray(0, 8000).includes(0)) return null;
  return buf.toString('utf8').replace(/^\uFEFF/, '');
}

// "src/**/*.css" → RegExp over forward-slash relative paths.
export const globToRe = g => new RegExp('^' + String(g).replace(/^\.\//, '').replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*\*\//g, '\u0001').replace(/\*\*/g, '\u0002').replace(/\*/g, '[^/]*').replace(/\?/g, '[^/]').replace(/\u0001/g, '(?:.*/)?').replace(/\u0002/g, '.*') + '$');

const IGNORE = new Set(['node_modules', '.git', 'dist', 'build', '.next', 'out', 'coverage', '.design', '.turbo', 'vendor', 'Pods']);

export function walk(root, exts) {
  const files = [];
  (function go(dir) {
    let entries;
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      if (e.name.startsWith('.') && e.name !== '.storybook') continue;
      if (IGNORE.has(e.name)) continue;
      const p = path.join(dir, e.name);
      if (e.isDirectory()) go(p);
      else if (!exts || exts.some(x => e.name.endsWith(x))) {
        // Only regular files (or links to them): never sockets or FIFOs, and never follow linked folders.
        let isFile = e.isFile();
        if (e.isSymbolicLink()) { try { isFile = fs.statSync(p).isFile(); } catch { isFile = false; } }
        if (isFile) files.push(p);
      }
    }
  })(root);
  return files.sort();
}

export const rel = (root, p) => path.relative(root, p).split(path.sep).join('/');

export function loadConfig(root) {
  const p = path.join(root, 'det.config.json');
  const defaults = { name: path.basename(path.resolve(root)) || 'project', grid: 4, maxDurationMs: 300, avoid: [], ignore: [], tokenFiles: [], componentDirs: [] };
  if (!fs.existsSync(p)) return defaults;
  const user = readJson(p, 'det.config.json');
  if (user === null) return defaults;
  if (typeof user !== 'object' || Array.isArray(user)) fail('det.config.json must be a JSON object, e.g. { "grid": 4 }.');
  const c = { ...defaults, ...user };
  const bad = (k, want) => fail(`det.config.json: "${k}" must be ${want}.`);
  if (typeof c.name !== 'string' || !c.name.trim()) bad('name', 'a non-empty string');
  if (c.grid === null || c.grid === false) c.grid = 0;
  if (typeof c.grid !== 'number' || !(c.grid >= 0) || c.grid > 1000) bad('grid', 'a number of pixels (0 for no grid)');
  if (typeof c.maxDurationMs !== 'number' || !(c.maxDurationMs > 0) || c.maxDurationMs > 60000) bad('maxDurationMs', 'a number of milliseconds above 0');
  for (const k of ['ignore', 'tokenFiles', 'componentDirs']) {
    if (typeof c[k] === 'string') c[k] = [c[k]];
    if (!Array.isArray(c[k]) || !c[k].every(x => typeof x === 'string')) bad(k, 'a list of strings');
  }
  if (!Array.isArray(c.avoid) || !c.avoid.every(a => typeof a === 'string' || (a && typeof a.rule === 'string'))) bad('avoid', 'a list of strings or { "rule": "...", "why": "..." } objects');
  return c;
}

/* ---------------- tokens ---------------- */

function inferType(value, name = '') {
  const v = String(value).trim();
  if (parseColor(v)) return 'color';
  if (/^-?[\d.]+m?s$/.test(v)) return 'duration';
  if (/^cubic-bezier\(|^linear\(|^ease/.test(v)) return 'cubicBezier';
  if (/^-?[\d.]+(px|rem|em)$/.test(v) || v === '0') return 'dimension';
  if (/font|family/i.test(name) && /[a-z]/i.test(v)) return 'fontFamily';
  if (/^-?[\d.]+$/.test(v)) return 'number';
  return 'other';
}

function stringifyValue(v) {
  if (v && typeof v === 'object') {
    if ('value' in v && 'unit' in v) return `${v.value}${v.unit}`; // DTCG 2025.10 dimension/duration objects
    if (Array.isArray(v) && v.length === 4 && v.every(n => typeof n === 'number')) return `cubic-bezier(${v.join(', ')})`;
    if ('colorSpace' in v && Array.isArray(v.components)) {
      if (v.hex) return v.hex;
      if (v.colorSpace === 'srgb') return toHex({ r: v.components[0] * 255, g: v.components[1] * 255, b: v.components[2] * 255, a: v.alpha ?? 1 });
    }
    return JSON.stringify(v);
  }
  return String(v);
}

function isDtcg(obj) {
  let found = false;
  (function go(o, d) { if (found || !o || typeof o !== 'object' || d > 64) return; if ('$value' in o) { found = true; return; } Object.values(o).forEach(v => go(v, d + 1)); })(obj, 0);
  return found;
}

function readDtcg(obj, source) {
  const out = [];
  (function go(o, trail, inheritedType) {
    if (trail.length > 64) return;
    const type = typeof o.$type === 'string' ? o.$type : inheritedType;
    if ('$value' in o) {
      out.push({ name: trail.join('.'), raw: o.$value, value: stringifyValue(o.$value), type, description: o.$description, source });
      return;
    }
    for (const [k, v] of Object.entries(o)) if (!k.startsWith('$') && v && typeof v === 'object') go(v, [...trail, k], type);
  })(obj, [], undefined);
  return out;
}

// Line number of each match, counted incrementally (no re-scanning from the top).
export function lineCounter(text) {
  let pos = 0, line = 1;
  return idx => { for (; pos < idx; pos++) if (text.charCodeAt(pos) === 10) line++; return line; };
}

function readCssVars(text, source) {
  const out = [];
  const re = /(--[\w-]+)\s*:\s*([^;}{]+)[;}]/g;
  const lineAt = lineCounter(text);
  let m;
  while ((m = re.exec(text))) {
    const line = lineAt(m.index);
    out.push({ name: m[1].slice(2).replace(/-/g, '.'), cssVar: m[1], value: m[2].trim(), source: `${source}:${line}` });
  }
  return out;
}

export function scanTokens(root, config = loadConfig(root)) {
  const tokens = [];
  const jsonFiles = config.tokenFiles.length
    ? config.tokenFiles.map(f => path.join(root, f))
    : walk(root, ['.json']).filter(f => /tokens?|design|theme/i.test(rel(root, f)) && !/package(-lock)?\.json$|tsconfig|\.design\//.test(f));
  for (const f of jsonFiles) {
    if (config.tokenFiles.length && !fs.existsSync(f)) fail(`det.config.json lists a token file that does not exist: ${rel(root, f)}`);
    const text = readText(f);
    if (text === null) continue;
    try {
      const obj = JSON.parse(text);
      if (isDtcg(obj)) tokens.push(...readDtcg(obj, rel(root, f)));
    } catch { /* not JSON tokens */ }
  }
  const cssFiles = walk(root, ['.css', '.scss']);
  const cssTokens = [];
  for (const f of cssFiles) { const t = readText(f); if (t !== null) cssTokens.push(...readCssVars(t, rel(root, f))); }

  // Merge: a CSS var with the same dotted name as a DTCG token gives that token its cssVar.
  const byName = new Map(tokens.map(t => [t.name, t]));
  const byDashed = new Map(tokens.map(t => [t.name.replace(/\./g, '-'), t]));
  for (const c of cssTokens) {
    const hit = byName.get(c.name) || byDashed.get(c.cssVar.slice(2));
    if (hit) { hit.cssVar ??= c.cssVar; continue; }
    if (!byName.has(c.name)) { byName.set(c.name, c); tokens.push(c); }
  }
  // Default CSS var name for DTCG tokens without one.
  for (const t of tokens) t.cssVar ??= '--' + t.name.replace(/\./g, '-').replace(/[^\w-]/g, '-');

  // Resolve aliases: {color.accent} in DTCG, var(--x) in CSS.
  const lookup = new Map();
  for (const t of tokens) { lookup.set(t.name, t); lookup.set(t.cssVar, t); }
  const resolve = (t, seen = new Set()) => {
    const v = String(t.value ?? '');
    const alias = v.match(/^\{([^}]+)\}$/)?.[1] ?? v.match(/^var\((--[\w-]+)\)$/)?.[1];
    if (!alias) return v;
    const target = lookup.get(alias);
    if (!target || seen.has(target)) return v;
    seen.add(t);
    t.aliasOf = target.name;
    return resolve(target, seen);
  };
  for (const t of tokens) { t.value = resolve(t); t.type ??= inferType(t.value, t.name); delete t.raw; }
  return tokens;
}

/* ---------------- components ---------------- */

const COMPONENT_EXTS = ['.tsx', '.jsx', '.vue', '.svelte', '.swift'];

function extractProps(text, name) {
  const props = [];
  const block = text.match(new RegExp(`(?:interface|type)\\s+${name}Props\\s*(?:=\\s*)?(?:[^{]*)\\{([\\s\\S]*?)\\n\\}`))?.[1];
  if (block) {
    for (const line of block.split('\n')) {
      const m = line.match(/^\s*(?:readonly\s+)?['"]?([\w-]+)['"]?(\?)?\s*:\s*([^;]+?);?\s*(?:\/\/\s*(.*))?$/);
      if (m) props.push({ name: m[1], optional: !!m[2], type: m[3].trim(), note: m[4]?.trim() });
    }
    return props;
  }
  const destr = text.match(new RegExp(`function\\s+${name}\\s*\\(\\s*\\{([^}]*)\\}`))?.[1]
    ?? text.match(new RegExp(`const\\s+${name}\\s*=\\s*\\(\\s*\\{([^}]*)\\}`))?.[1];
  if (destr) for (const p of destr.split(',')) {
    const m = p.trim().match(/^(\.\.\.)?(\w+)(?:\s*=\s*(.+))?$/);
    if (m && !m[1]) props.push({ name: m[2], optional: m[3] !== undefined, default: m[3]?.trim() });
  }
  const vueProps = text.match(/defineProps<\{([\s\S]*?)\}>/)?.[1];
  if (vueProps) for (const line of vueProps.split(/[;\n]/)) {
    const m = line.match(/^\s*(\w+)(\?)?\s*:\s*(.+?)\s*$/);
    if (m) props.push({ name: m[1], optional: !!m[2], type: m[3] });
  }
  const svelteProps = [...text.matchAll(/export\s+let\s+(\w+)(?:\s*:\s*([^=;]+))?(?:\s*=\s*([^;]+))?/g)];
  for (const m of svelteProps) props.push({ name: m[1], type: m[2]?.trim(), optional: m[3] !== undefined, default: m[3]?.trim() });
  return props;
}

function leadingDoc(text, name) {
  const idx = text.search(new RegExp(`(export\\s+(default\\s+)?(function|const)\\s+${name}\\b|struct\\s+${name}\\b)`));
  if (idx < 0) return undefined;
  const before = text.slice(0, idx).trimEnd();
  const m = before.match(/\/\*\*([\s\S]*?)\*\/$/) || before.match(/((?:\n\s*\/\/\/?[^\n]*)+)$/);
  if (!m) return undefined;
  return m[1].replace(/^\s*(\*|\/\/\/?)\s?/gm, '').trim().split('\n').join(' ') || undefined;
}

export function scanComponents(root, config = loadConfig(root)) {
  const files = walk(root, COMPONENT_EXTS);
  const comps = [];
  for (const f of files) {
    const r = rel(root, f);
    if (!/(^|\/)(components?|ui|design-system|ds)\//i.test(r) && !config.componentDirs.some(d => r.startsWith(d.replace(/^\.\//, '')))) continue;
    if (/\.(test|spec|stories)\./.test(r)) continue;
    const text = readText(f);
    if (text === null) continue;
    const base = path.basename(f).replace(/\.\w+$/, '');
    const names = new Set();
    for (const m of text.matchAll(/export\s+(?:default\s+)?(?:function|const)\s+([A-Z]\w*)/g)) names.add(m[1]);
    for (const m of text.matchAll(/struct\s+([A-Z]\w*)\s*:\s*View/g)) names.add(m[1]);
    if (!names.size && /^[A-Z]/.test(base)) names.add(base);
    for (const name of names) comps.push({ name, file: r, props: extractProps(text, name), description: leadingDoc(text, name), usages: 0 });
  }
  // Count usages in app code.
  const appFiles = walk(root, ['.tsx', '.jsx', '.vue', '.svelte', '.swift', '.html']);
  const texts = appFiles.map(f => [rel(root, f), readText(f) ?? '']);
  for (const c of comps) {
    const re = new RegExp(`<${c.name}[\\s/>]|\\b${c.name}\\s*\\(`, 'g');
    for (const [r, t] of texts) if (r !== c.file) c.usages += (t.match(re) || []).length;
  }
  return comps.sort((a, b) => b.usages - a.usages || a.name.localeCompare(b.name));
}

export function groupTokens(tokens) {
  const g = {};
  for (const t of tokens) (g[t.type] ??= []).push(t);
  return g;
}
