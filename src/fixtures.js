// Worst-case Fixtures: realistic extreme data from your schema, plus a browser
// check that loads a page with each data set and reports what breaks.
// Follows Emil Kowalski's break-ui rule: worst cases must be plausible or sit
// exactly on the schema's limits, never random garbage.
import fs from 'node:fs';
import path from 'node:path';
import { withTarget } from './serve.js';
import { readText } from './scan.js';
import { UsageError, fail, num, nums, words, str, readJson, existingFile, urlList } from './args.js';
import { launch, open, contextDefaults, isHtml } from './browser.js';

export const SETS = ['empty', 'one', 'long', 'many', 'rtl', 'sparse'];

/* ---------------- schema parsing ---------------- */
// Field: { name, type, optional, min, max, values, items, format, ref }

const MAX_STR = 10000;    // longest generated string, whatever the schema allows
const MAX_ITEMS = 100;    // longest generated array in the "long" set
const MAX_DEPTH = 6;

function tsType(raw, note = '') {
  const t = raw.trim().replace(/;$/, '').replace(/^\|\s*/, '');
  const f = {};
  const max = note.match(/@?max(?:Length)?\s*[:=]?\s*(\d+)/i); if (max) f.max = +max[1];
  const min = note.match(/@?min(?:Length)?\s*[:=]?\s*(\d+)/i); if (min) f.min = +min[1];
  const fmt = note.match(/@?(email|url|uuid|datetime|date|phone|color)\b/i); if (fmt) f.format = fmt[1].toLowerCase();
  if (/\|\s*null$|\|\s*undefined$/.test(t)) f.nullable = true;
  const base = t.replace(/(\s*\|\s*(null|undefined))+$/, '').trim();
  const parts = splitTop(base, '|').map(x => x.trim());
  if (parts.length && parts.every(x => /^(['"])[^'"]*\1$/.test(x))) return { ...f, type: 'enum', values: parts.map(x => x.slice(1, -1)) };
  if (base.startsWith('{') && base.endsWith('}')) return { ...f, type: 'object', fields: tsFields(base.slice(1, -1)) };
  if (/\[\]$/.test(base) || /^(Readonly)?Array<[\s\S]+>$/.test(base)) return { ...f, type: 'array', items: tsType(base.replace(/\[\]$/, '').replace(/^(?:Readonly)?Array<([\s\S]+)>$/, '$1').replace(/^\(([\s\S]*)\)$/, '$1')) };
  if (base === 'string') return { ...f, type: 'string' };
  if (base === 'number' || base === 'bigint') return { ...f, type: 'number' };
  if (base === 'boolean' || base === 'true' || base === 'false') return { ...f, type: 'boolean' };
  if (base === 'Date') return { ...f, type: 'date' };
  if (/^[A-Z]\w*$/.test(base)) return { ...f, type: 'ref', ref: base };
  return { ...f, type: 'string' };
}

// Split a type body into members, keeping each member's comments (for @max etc.).
// Handles one-line bodies, nested object types, strings and both comment styles.
function tsMembers(body) {
  const out = [];
  let cur = '', doc = '', pending = null, depth = 0;
  const end = () => { if (cur.trim()) { if (pending) out.push(pending); pending = { text: cur, doc }; doc = ''; } cur = ''; };
  for (let i = 0; i < body.length; i++) {
    const ch = body[i], nx = body[i + 1];
    if (ch === '/' && nx === '*') { const j = body.indexOf('*/', i + 2); const c = body.slice(i + 2, j < 0 ? body.length : j); i = j < 0 ? body.length : j + 1; if (depth) cur += `/*${c}*/`; else if (pending && !cur.trim()) pending.doc += ' ' + c; else doc += ' ' + c; continue; }
    if (ch === '/' && nx === '/') { const j = body.indexOf('\n', i); const c = body.slice(i + 2, j < 0 ? body.length : j); i = (j < 0 ? body.length : j) - 1; if (depth) continue; if (pending && !cur.trim()) pending.doc += ' ' + c; else doc += ' ' + c; continue; }
    if (ch === '"' || ch === "'" || ch === '`') { const j = body.indexOf(ch, i + 1); const k = j < 0 ? body.length : j; cur += body.slice(i, k + 1); i = k; continue; }
    if ('{[(<'.includes(ch) && !(ch === '<' && body[i - 1] === '=')) depth++;
    if ('}])>'.includes(ch) && !(ch === '>' && body[i - 1] === '=')) depth = Math.max(0, depth - 1);
    if (!depth && (ch === ';' || ch === ',')) { end(); continue; }
    if (!depth && ch === '\n') { if (cur.trim()) end(); if (pending) { out.push(pending); pending = null; } continue; }
    cur += ch;
  }
  end(); if (pending) out.push(pending);
  return out;
}

function tsFields(body, depth = 0) {
  if (depth > MAX_DEPTH) return [];
  const fields = [];
  for (const m of tsMembers(body)) {
    const f = m.text.trim().match(/^(?:readonly\s+)?['"]?([\w$-]+)['"]?(\?)?\s*:\s*([\s\S]+)$/);
    if (!f) continue;
    fields.push({ name: f[1], optional: !!f[2], ...tsType(f[3], m.doc) });
  }
  return fields;
}

// Index of the bracket that closes the one at `open` (skips strings).
function matchClose(s, open) {
  const o = s[open], c = { '{': '}', '(': ')', '[': ']' }[o];
  let d = 0;
  for (let i = open; i < s.length; i++) {
    const ch = s[i];
    if (ch === '"' || ch === "'" || ch === '`') { const j = s.indexOf(ch, i + 1); if (j < 0) return s.length; i = j; continue; }
    if (ch === o) d++; else if (ch === c && --d === 0) return i;
  }
  return s.length;
}

export function parseTs(text) {
  const types = {}, parents = {};
  const re = /(?:export\s+)?(?:interface\s+(\w+)\s*(?:<[^{>]*>)?\s*(?:extends\s+([^{]+?))?\s*\{|type\s+(\w+)\s*(?:<[^=>]*>)?\s*=\s*\{)/g;
  let m;
  while ((m = re.exec(text))) {
    const name = m[1] || m[3];
    const open = m.index + m[0].length - 1;
    const close = matchClose(text, open);
    types[name] = tsFields(text.slice(open + 1, close));
    if (m[2]) parents[name] = m[2].split(',').map(x => x.trim().replace(/<.*$/, ''));
    re.lastIndex = Math.max(re.lastIndex, Math.min(close, text.length));
  }
  // interface B extends A: B gets A's fields first (own fields win).
  const merged = (n, seen = new Set()) => {
    if (seen.has(n) || !types[n]) return [];
    seen.add(n);
    const inherited = (parents[n] || []).flatMap(p => merged(p, seen));
    const own = types[n];
    return [...inherited.filter(f => !own.some(o => o.name === f.name)), ...own];
  };
  return Object.fromEntries(Object.keys(types).map(n => [n, merged(n)]));
}

function zodField(expr) {
  const f = {};
  const e = expr.trim();
  if (/\.optional\(\)|\.nullish\(\)/.test(e)) f.optional = true;
  if (/\.nullable\(\)/.test(e)) f.nullable = true;
  const max = e.match(/\.max\((\d+)/); if (max) f.max = +max[1];
  const min = e.match(/\.min\((\d+)/); if (min) f.min = +min[1];
  const len = e.match(/\.length\((\d+)/); if (len) f.min = f.max = +len[1];
  for (const fmt of ['email', 'url', 'uuid', 'datetime']) if (e.includes(`.${fmt}(`)) f.format = fmt;
  if (/^z\.enum\(\s*\[/.test(e)) { const vals = [...(e.match(/\[([^\]]*)\]/)?.[1] || '').matchAll(/['"]([^'"]+)['"]/g)].map(x => x[1]); return vals.length ? { ...f, type: 'enum', values: vals } : { ...f, type: 'string' }; }
  if (/^z\.array\(/.test(e)) {
    const inner = e.slice(8, matchParen(e, 7));
    const arr = { ...f, type: 'array', items: zodField(inner) };
    const tail = e.slice(matchParen(e, 7) + 1);
    const amax = tail.match(/\.max\((\d+)/); arr.max = amax ? +amax[1] : undefined;
    const amin = tail.match(/\.min\((\d+)/); arr.min = amin ? +amin[1] : undefined;
    if (arr.items.max === arr.max) delete arr.items.max;
    return arr;
  }
  if (/^z\.(string|coerce\.string)\(/.test(e)) return { ...f, type: 'string' };
  if (/^z\.(number|coerce\.number|bigint)\(/.test(e)) return { ...f, type: 'number', int: /\.int\(\)/.test(e) };
  if (/^z\.boolean\(/.test(e)) return { ...f, type: 'boolean' };
  if (/^z\.(date|coerce\.date)\(/.test(e)) return { ...f, type: 'date' };
  if (/^z\.object\(/.test(e)) return { ...f, type: 'object', fields: parseZodObject(e.slice(e.indexOf('{'))) };
  if (/^[A-Z]\w*Schema\b/.test(e)) return { ...f, type: 'ref', ref: e.match(/^(\w+?)Schema/)[1] };
  return { ...f, type: 'string' };
}
function matchParen(s, open) { let d = 0; for (let i = open; i < s.length; i++) { if (s[i] === '(') d++; else if (s[i] === ')' && --d === 0) return i; } return s.length; }
function splitTop(s, sep = ',') { const out = []; let d = 0, cur = '', q = null; for (const ch of s) { if (q) { if (ch === q) q = null; cur += ch; continue; } if (ch === '"' || ch === "'" || ch === '`') { q = ch; cur += ch; continue; } if ('([{<'.includes(ch)) d++; if (')]}>'.includes(ch)) d = Math.max(0, d - 1); if (ch === sep && d === 0) { out.push(cur); cur = ''; } else cur += ch; } if (cur.trim()) out.push(cur); return out; }
function parseZodObject(body) {
  const inner = body.slice(body.indexOf('{') + 1, body.lastIndexOf('}'));
  return splitTop(inner).map(p => p.match(/^\s*['"]?(\w+)['"]?\s*:\s*([\s\S]+)$/)).filter(Boolean).map(m => ({ name: m[1], ...zodField(m[2].replace(/\/\/.*$/gm, '').trim()) }));
}
export function parseZod(text) {
  const types = {};
  for (const m of text.matchAll(/(?:export\s+)?const\s+(\w+?)(?:Schema)?\s*=\s*z\.object\(/g)) {
    const start = m.index + m[0].length - 1;
    const body = text.slice(start + 1, matchParen(text, start));
    types[m[1]] = parseZodObject(body);
  }
  return types;
}

export function parseJsonSchema(obj, name) {
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) throw new UsageError('A JSON Schema file must contain an object.');
  const defs = { ...(obj.definitions || {}), ...(obj.$defs || {}) };
  const deref = (s, seen) => {
    for (let n = 0; s && typeof s.$ref === 'string' && n < 20; n++) {
      const key = s.$ref.match(/^#\/(?:definitions|\$defs)\/(.+)$/)?.[1];
      if (!key || seen.has(key) || !defs[key]) return {};
      seen = new Set(seen).add(key);
      s = defs[key];
    }
    return { s: s && typeof s === 'object' ? s : {}, seen };
  };
  const conv = (raw, depth, seen0 = new Set()) => {
    const { s = {}, seen = seen0 } = deref(raw, seen0) || {};
    const f = { optional: false };
    const n = v => typeof v === 'number' && Number.isFinite(v) ? v : undefined;
    if (n(s.maxLength) !== undefined) f.max = n(s.maxLength); if (n(s.minLength) !== undefined) f.min = n(s.minLength);
    if (n(s.maximum) !== undefined) f.max = n(s.maximum); if (n(s.minimum) !== undefined) f.min = n(s.minimum);
    if (typeof s.format === 'string') f.format = s.format === 'date-time' ? 'datetime' : s.format;
    if (Array.isArray(s.enum) && s.enum.length) return { ...f, type: 'enum', values: s.enum.map(v => typeof v === 'string' ? v : JSON.stringify(v)) };
    if (s.const !== undefined) return { ...f, type: 'enum', values: [typeof s.const === 'string' ? s.const : JSON.stringify(s.const)] };
    const variants = s.anyOf || s.oneOf;
    if (Array.isArray(variants) && variants.length) { const v = variants.find(x => x && x.type !== 'null') || variants[0]; return { ...conv(v, depth + 1, seen), nullable: variants.some(x => x?.type === 'null') || undefined }; }
    const t = Array.isArray(s.type) ? s.type.find(x => x !== 'null') : s.type;
    if (Array.isArray(s.type) && s.type.includes('null')) f.nullable = true;
    if (depth > MAX_DEPTH) return { ...f, type: 'string' };
    if (t === 'array') return { ...f, type: 'array', items: conv(Array.isArray(s.items) ? s.items[0] : s.items || {}, depth + 1, seen), max: n(s.maxItems), min: n(s.minItems) };
    if (t === 'object' || (!t && s.properties)) return { ...f, type: 'object', fields: objFields(s, depth + 1, seen) };
    if (t === 'integer' || t === 'number') return { ...f, type: 'number', int: t === 'integer' };
    if (t === 'boolean') return { ...f, type: 'boolean' };
    return { ...f, type: 'string' };
  };
  const objFields = (s, depth, seen) => {
    const props = s.properties && typeof s.properties === 'object' && !Array.isArray(s.properties) ? s.properties : {};
    const req = Array.isArray(s.required) ? s.required : [];
    return Object.entries(props).map(([k, v]) => ({ name: k, ...conv(v, depth, seen), optional: !req.includes(k) }));
  };
  const types = {};
  const root = deref(obj, new Set())?.s || {};
  if (root.properties) types[name || (typeof obj.title === 'string' && obj.title) || 'Item'] = objFields(root, 0, new Set());
  for (const [k, v] of Object.entries(defs)) if (v && typeof v === 'object' && v.properties && !types[k]) types[k] = objFields(v, 0, new Set([k]));
  return types;
}

export function parseSchemaFile(file) {
  const text = readText(file);
  if (text === null) throw new UsageError(`${path.basename(file)} is binary or larger than 5 MB.`);
  if (file.endsWith('.json')) return parseJsonSchema(readJson(file), path.basename(file).replace(/\.(schema\.)?json$/, ''));
  const zod = /\bz\.object\(/.test(text) ? parseZod(text) : {};
  return { ...parseTs(text), ...zod };
}

/* ---------------- value generation ---------------- */

const PEOPLE = ['Ana Lima', 'Sam Ortiz', 'Kai Chen', 'Priya Nair', 'Jonas Berg', 'Amara Okafor', 'Luis Pérez', 'Mei Tanaka', 'Noah Fischer', 'Zara Ahmed'];
const LONG_NAME = 'Maximiliana Alexandra Wolfeschlegel-Steinhausen-Ortiz de la Fuente';
const AR_NAMES = ['ليلى حسن', 'عمر خالد', 'نور الهدى عبد الرحمن'];
const AR_TEXT = 'تم حفظ التغييرات في مساحة العمل الخاصة بك بنجاح';
const HE_TEXT = 'השינויים נשמרו בהצלחה';
const WORDS = 'design system review update launch billing invite member project report settings dashboard onboarding analytics'.split(' ');
const UNBROKEN = 'Supercalifragilisticexpialidocious-internationalization-configuration';

function rng(seed) { let s = seed >>> 0 || 1; return () => (s = (s * 1664525 + 1013904223) >>> 0) / 2 ** 32; }

const cap = n => Math.max(0, Math.min(MAX_STR, Math.floor(n)));
function fit(s, f, pad = ' ') {
  if (f.max !== undefined && s.length > f.max) return s.slice(0, cap(f.max));
  if (f.min !== undefined && s.length < f.min) return s.padEnd(cap(f.min), pad);
  return s;
}
const fillTo = (seed, n) => { n = cap(n); if (!n) return ''; return seed.padEnd(n, ' ' + seed).slice(0, n); };

function hint(name) {
  const n = name.toLowerCase();
  if (/email/.test(n)) return 'email';
  if (/url|href|link|website|avatar|image|photo/.test(n)) return 'url';
  if (/phone|tel/.test(n)) return 'phone';
  if (/^(id|uuid)$|_id$|Id$/.test(name) || /uuid/.test(n)) return 'id';
  if (/colou?r/.test(n)) return 'color';
  if (/first|last|full|^name$|author|owner|assignee|user(name)?$|member/.test(n)) return 'person';
  if (/title|label|subject|heading|project|team|company|org/.test(n)) return 'title';
  if (/desc|bio|note|body|message|comment|summary|content|text/.test(n)) return 'text';
  if (/city|country|location|address/.test(n)) return 'place';
  if (/role|job|position/.test(n)) return 'role';
  if (/date|at$|time|since|until/.test(n)) return 'date';
  if (/price|amount|total|cost|balance|revenue/.test(n)) return 'money';
  if (/count|qty|quantity|seats|views|num/.test(n)) return 'count';
  if (/percent|ratio|rate|progress/.test(n)) return 'percent';
  return 'generic';
}

function plainString(f, i, r) {
  const h = f.format || hint(f.name);
  const pick = a => a[Math.floor(r() * a.length)];
  switch (h) {
    case 'email': return `${PEOPLE[i % PEOPLE.length].split(' ')[0].toLowerCase()}@example.com`;
    case 'url': return `https://example.com/${f.name.toLowerCase()}/${i + 1}`;
    case 'phone': return `+1 415 555 ${String(1000 + i).slice(-4)}`;
    case 'id': case 'uuid': return `00000000-0000-4000-8000-${String(i + 1).padStart(12, '0')}`;
    case 'color': return ['#ff5b24', '#141414', '#18794e'][i % 3];
    case 'person': return PEOPLE[i % PEOPLE.length];
    case 'title': return `${pick(WORDS)[0].toUpperCase()}${pick(WORDS).slice(1)} ${pick(WORDS)}`;
    case 'text': return `Updated the ${pick(WORDS)} for the ${pick(WORDS)} team.`;
    case 'place': return ['Lisbon', 'Seoul', 'Lagos', 'Austin'][i % 4];
    case 'role': return ['Designer', 'Engineer', 'PM', 'Researcher'][i % 4];
    case 'date': case 'datetime': return new Date(Date.UTC(2026, 10, 1 + (i % 28))).toISOString();
    default: return `${pick(WORDS)} ${i + 1}`;
  }
}

function longString(f, i) {
  const h = f.format || hint(f.name);
  const n = cap(f.max ?? ({ email: 64, url: 160, phone: 22, id: 36, color: 9, person: 64, title: 120, text: 600, place: 60, role: 60 }[h] ?? 120));
  switch (h) {
    case 'email': { const local = 'maximiliana.alexandra.wolfeschlegel-steinhausen'; const dom = n - '@subdomain.example-company.co.uk'.length >= 8 ? '@subdomain.example-company.co.uk' : '@example.com'; return local.slice(0, Math.max(1, n - dom.length)) + dom; }
    case 'url': return fit(`https://example.com/${UNBROKEN}/${'a'.repeat(n)}`, { max: n });
    case 'phone': return fit('+44 (0) 20 7946 0958 ext. 12345', { max: n });
    case 'id': case 'uuid': return '00000000-0000-4000-8000-000000000000'.slice(0, n);
    case 'color': return '#ff5b24';
    case 'person': return i % 2 ? fit('李明 · Lǐ Míng 🌏', f) : LONG_NAME.slice(0, n);
    case 'date': case 'datetime': return new Date(Date.UTC(2099, 11, 31, 23, 59)).toISOString();
    default: return i % 2 ? fillTo(`${UNBROKEN} ${WORDS.join(' ')}`, n) : fillTo(`${WORDS.join(' ')} ${UNBROKEN}`, n);
  }
}

function rtlString(f, i) {
  const h = f.format || hint(f.name);
  if (['email', 'url', 'id', 'uuid', 'color', 'phone', 'date', 'datetime'].includes(h)) return plainString(f, i, rng(i + 1));
  if (h === 'person') return fit(AR_NAMES[i % AR_NAMES.length], f);
  return fit(i % 3 === 2 ? `${HE_TEXT} 2026` : `${AR_TEXT} (${i + 3})`, f);
}

function value(f, set, i, types, depth = 0) {
  const r = rng(i * 31 + f.name.length);
  if (set === 'sparse' && f.optional) return undefined;
  if (set === 'sparse' && f.nullable) return null;
  switch (f.type) {
    case 'string':
      if (set === 'long') return longString(f, i);
      if (set === 'rtl') return rtlString(f, i);
      if (set === 'sparse') return ['email', 'url', 'uuid', 'id'].includes(f.format || hint(f.name)) ? fit(plainString(f, i, r), f) : fit(f.min ? 'a'.repeat(cap(f.min)) : '', f);
      return fit(plainString(f, i, r), f);
    case 'number': {
      const h = hint(f.name);
      if (set === 'long') return Number.isFinite(f.max) ? f.max : (h === 'percent' ? 100 : h === 'money' ? 9999999.99 : 9999999);
      if (set === 'sparse') return f.min ?? 0;
      const base = h === 'money' ? +(r() * 900 + 10).toFixed(2) : h === 'percent' ? Math.round(r() * 100) : Math.round(r() * 40 + 1);
      return Math.min(f.max ?? Infinity, Math.max(f.min ?? -Infinity, f.int ? Math.round(base) : base));
    }
    case 'boolean': return set === 'sparse' ? false : i % 2 === 0;
    case 'date': return set === 'long' ? '2099-12-31T23:59:00.000Z' : set === 'sparse' ? '1970-01-01T00:00:00.000Z' : new Date(Date.UTC(2026, 10, 1 + (i % 28))).toISOString();
    case 'enum': {
      const vals = f.values || [];
      if (!vals.length) return null;
      if (set === 'long') return vals.reduce((a, b) => (b.length > a.length ? b : a), vals[0]);
      return vals[i % vals.length];
    }
    case 'array': {
      if (depth > MAX_DEPTH || !f.items) return [];
      // Nested lists stay short so a recursive schema cannot explode the file.
      const limit = depth ? 5 : MAX_ITEMS;
      const want = set === 'long' ? (f.max ?? 50) : set === 'sparse' ? (f.min ?? 0) : Math.min(f.max ?? 3, 3);
      const n = Math.max(0, Math.min(limit, Math.floor(Number(want) || 0)));
      return Array.from({ length: n }, (_, j) => value({ ...f.items, name: f.items.name || f.name.replace(/s$/, '') }, set, i * 7 + j, types, depth + 1));
    }
    case 'object': return depth > 3 ? {} : record(f.fields, set, i, types, depth + 1);
    case 'ref': return types[f.ref] && depth < 3 ? record(types[f.ref], set, i, types, depth + 1) : {};
    default: return null;
  }
}

function record(fields, set, i, types, depth = 0) {
  const o = {};
  // defineProperty: a field named __proto__ must stay an ordinary key.
  for (const f of fields || []) { const v = value(f, set, i, types, depth); if (v !== undefined) Object.defineProperty(o, f.name, { value: v, enumerable: true, writable: true, configurable: true }); }
  return o;
}

export function generate(fields, types = {}, { many = 1000 } = {}) {
  return {
    empty: [],
    one: [record(fields, 'one', 0, types)],
    long: [0, 1, 2].map(i => record(fields, 'long', i, types)),
    many: Array.from({ length: many }, (_, i) => record(fields, 'many', i, types)),
    rtl: [0, 1, 2].map(i => record(fields, 'rtl', i, types)),
    sparse: [0, 1, 2].map(i => record(fields, 'sparse', i, types)),
  };
}

/* ---------------- dev toolbar ---------------- */

export const TOOLBAR = `// det fixtures toolbar: include in development only.
// Adds a floating switcher that reloads the page with ?fixture=<set>.
// Read the set in your app: new URLSearchParams(location.search).get('fixture')
(() => {
  if (window.__detFixtures) return; window.__detFixtures = true;
  const sets = ['off', ${SETS.map(s => `'${s}'`).join(', ')}];
  const cur = new URLSearchParams(location.search).get('fixture') || 'off';
  const bar = document.createElement('div');
  bar.setAttribute('role', 'toolbar'); bar.setAttribute('aria-label', 'Fixture data');
  bar.style.cssText = 'position:fixed;inset-inline-end:12px;inset-block-end:12px;z-index:2147483647;display:flex;gap:2px;padding:3px;border-radius:999px;background:#141414;font:500 12px/1 system-ui;box-shadow:0 4px 16px rgb(0 0 0/.2)';
  for (const s of sets) {
    const b = document.createElement('button');
    b.textContent = s; b.setAttribute('aria-pressed', String(s === cur));
    b.style.cssText = 'border:0;border-radius:999px;padding:7px 10px;cursor:pointer;color:' + (s === cur ? '#141414;background:#fff' : '#fff;background:transparent');
    b.onclick = () => { const u = new URL(location.href); s === 'off' ? u.searchParams.delete('fixture') : u.searchParams.set('fixture', s); location.href = u.href; };
    bar.append(b);
  }
  (document.body ? Promise.resolve() : new Promise(r => addEventListener('DOMContentLoaded', r))).then(() => document.body.append(bar));
})();
`;

/* ---------------- browser check ---------------- */

async function checkPage(page) {
  return page.evaluate(() => {
    const issues = [];
    const vw = innerWidth;
    const describe = el => {
      const id = el.id ? '#' + el.id : '';
      const cls = [...el.classList].slice(0, 2).map(c => '.' + c).join('');
      const text = (el.innerText || '').trim().replace(/\s+/g, ' ').slice(0, 40);
      return `${el.tagName.toLowerCase()}${id}${cls}${text ? ` "${text}"` : ''}`;
    };
    if (document.documentElement.scrollWidth > vw + 1) issues.push({ severity: 'error', kind: 'page-overflow', message: `Page scrolls sideways: content is ${document.documentElement.scrollWidth}px wide in a ${vw}px viewport.` });
    const seen = new Set();
    const all = document.body ? [...document.body.querySelectorAll('*')].slice(0, 20000) : [];
    for (const el of all) {
      const cs = getComputedStyle(el);
      if (cs.display === 'none' || cs.visibility === 'hidden' || el.closest('[role=toolbar][aria-label="Fixture data"]')) continue;
      const hasText = [...el.childNodes].some(n => n.nodeType === 3 && n.textContent.trim());
      if (!hasText) continue;
      const over = el.scrollWidth > el.clientWidth + 1 && el.clientWidth > 0;
      if (over && !(cs.textOverflow === 'ellipsis' && cs.overflowX !== 'visible')) {
        if ([...seen].some(s => s.contains(el))) continue;
        seen.add(el);
        issues.push({ severity: cs.overflowX === 'visible' ? 'error' : 'warning', kind: cs.overflowX === 'visible' ? 'text-spills' : 'text-clipped', element: describe(el), message: cs.overflowX === 'visible' ? `Text spills out of its box (${el.scrollWidth}px in ${el.clientWidth}px).` : `Text is cut off without an ellipsis (${el.scrollWidth}px in ${el.clientWidth}px).` });
      }
      const r = el.getBoundingClientRect();
      if (r.right > vw + 1 && r.width > 0 && ![...seen].some(s => s.contains(el))) { seen.add(el); issues.push({ severity: 'error', kind: 'off-screen', element: describe(el), message: `Runs ${Math.round(r.right - vw)}px past the right edge.` }); }
    }
    const nodes = document.getElementsByTagName('*').length;
    // One line per problem and element type, with a count, instead of one per row.
    const grouped = new Map();
    for (const i of issues) {
      const key = `${i.kind}|${(i.element || '').replace(/ ".*$/, '')}`;
      const g = grouped.get(key);
      if (g) g.count++; else grouped.set(key, { ...i, count: 1 });
    }
    const out = [...grouped.values()].map(i => i.count > 1 ? { ...i, message: `${i.message} (${i.count} places)` } : i);
    return { issues: out, nodes, hasEmptyState: !!document.querySelector('[data-empty-state]') };
  });
}

export async function check({ url, sets = SETS, widths = [320, 640], out = '.design/fixtures/check' }) {
  fs.mkdirSync(out, { recursive: true });
  const browser = await launch();
  const results = [];
  try {
    const page = await (await browser.newContext(contextDefaults)).newPage();
    for (const set of sets) for (const width of widths) {
      await page.setViewportSize({ width, height: 800 });
      const u = new URL(url); u.searchParams.set('fixture', set);
      const t0 = Date.now();
      await open(page, u.href, { idleMs: 2000 });
      const ms = Date.now() - t0;
      if (!(await isHtml(page))) throw new UsageError(`${url} is not an HTML page, so there is no layout to check.`);
      const r = await checkPage(page);
      if (set === 'empty' && !r.hasEmptyState) r.issues.push({ severity: 'warning', kind: 'no-empty-state', message: 'No element marked data-empty-state. Check the screenshot: does the empty page say what to do next?' });
      if (set === 'many' && r.nodes > 3000) r.issues.push({ severity: 'warning', kind: 'heavy-dom', message: `${r.nodes} DOM nodes after load (${ms} ms). Consider virtualizing the list.` });
      const shot = `${set}-${width}.png`;
      const h = await page.evaluate(() => document.documentElement.scrollHeight).catch(() => 800);
      await page.screenshot({ path: path.join(out, shot), fullPage: set !== 'many' && h <= 16000 });
      results.push({ set, width, label: width === 640 ? '1280 at 200% zoom' : `${width}px`, loadMs: ms, issues: r.issues, screenshot: shot });
    }
  } finally { await browser.close(); }
  const report = { url, createdAt: new Date().toISOString(), results, errors: results.reduce((n, r) => n + r.issues.filter(i => i.severity === 'error').length, 0), warnings: results.reduce((n, r) => n + r.issues.filter(i => i.severity === 'warning').length, 0) };
  fs.writeFileSync(path.join(out, 'report.json'), JSON.stringify(report, null, 2) + '\n');
  fs.writeFileSync(path.join(out, 'report.html'), checkHtml(report));
  return report;
}

function checkHtml(rep) {
  const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  return `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Worst-case Fixtures report</title>
<style>:root{color-scheme:light dark;--bg:light-dark(#f7f6f3,#121212);--paper:light-dark(#fff,#1b1b1b);--ink2:light-dark(#5c5a56,#a9a7a2);--line:light-dark(rgb(0 0 0/.09),rgb(255 255 255/.1));--bad:light-dark(#c4281c,#ff6b5e);--warn:light-dark(#8a5a00,#f0b44c);--good:light-dark(#18794e,#4cc38a)}
body{margin:0;background:var(--bg);font:15px/1.5 system-ui,sans-serif}main{max-width:1200px;margin:0 auto;padding:32px 20px}h1{margin:0 0 4px;font-size:28px}.sum{color:var(--ink2);margin:0 0 24px}
.grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(260px,1fr));gap:16px}.c{background:var(--paper);border:1px solid var(--line);border-radius:14px;padding:14px;display:grid;gap:10px;align-content:start}
.c h2{font-size:15px;margin:0;display:flex;justify-content:space-between;gap:8px}.c img{width:100%;max-height:360px;object-fit:cover;object-position:top;border-radius:8px;border:1px solid var(--line);background:#fff}
ul{margin:0;padding-left:18px;font-size:13px}li.error{color:var(--bad)}li.warning{color:var(--warn)}.ok{color:var(--good);font-size:13px}small{color:var(--ink2);font-weight:400}</style></head><body><main>
<h1>Worst-case Fixtures</h1><p class="sum">${esc(rep.url)} · ${rep.errors} errors, ${rep.warnings} warnings</p><div class="grid">
${rep.results.map(r => `<section class="c"><h2>${esc(r.set)} <small>${esc(r.label)}</small></h2><img src="${r.screenshot}" alt="${esc(r.set)} data at ${esc(r.label)}">${r.issues.length ? `<ul>${r.issues.map(i => `<li class="${i.severity}">${esc(i.element ? i.element + ': ' : '')}${esc(i.message)}</li>`).join('')}</ul>` : '<p class="ok">No layout problems found.</p>'}</section>`).join('')}
</div></main></body></html>`;
}

/* ---------------- CLI ---------------- */

export async function main(args) {
  const sub = args._[0];
  if (sub === 'check') {
    const urls = urlList(args, { serve: !!args.serve });
    if (urls.length > 1) fail('fixtures check takes one --url at a time.');
    const opts = {
      sets: words(args, 'sets', { allowed: SETS }),
      widths: nums(args, 'widths', { min: 200, max: 4000, maxItems: 6 }),
      out: str(args, 'out'),
    };
    const report = await withTarget({ ...args, url: urls[0] }, (url) => check({ url, ...opts }));
    if (args.json) console.log(JSON.stringify(report, null, 2));
    else {
      for (const r of report.results) {
        console.log(`${r.set.padEnd(7)} ${r.label.padEnd(18)} ${r.issues.length ? `${r.issues.length} issue${r.issues.length === 1 ? '' : 's'}` : 'ok'}`);
        for (const i of r.issues) console.log(`          ${i.severity === 'error' ? 'error  ' : 'warning'} ${i.element ? i.element + ': ' : ''}${i.message}`);
      }
      console.log(`\n${report.errors} errors, ${report.warnings} warnings. Report: ${path.join(args.out || '.design/fixtures/check', 'report.html')}`);
    }
    return report.errors ? 1 : 0;
  }
  const file = sub;
  if (!file) fail('Usage: det fixtures <schema file> [--type Name] [--many 1000]  |  det fixtures check --url <page>');
  const many = num(args, 'many', { def: 1000, min: 0, max: 100000, int: true });
  const types = parseSchemaFile(existingFile(file, 'Schema file'));
  const only = words(args, 'type');
  const names = only || Object.keys(types);
  if (!Object.keys(types).length) fail(`No interfaces, types, Zod objects or JSON Schema found in ${file}.`);
  for (const name of names) if (!types[name]) fail(`No type ${name} in ${file}. Found: ${Object.keys(types).join(', ')}`);
  const out = str(args, 'out') || '.design/fixtures';
  fs.mkdirSync(out, { recursive: true });
  for (const name of names) {
    const sets = generate(types[name], types, { many });
    fs.writeFileSync(path.join(out, `${name}.json`), JSON.stringify({ type: name, source: file, sets }, null, 2) + '\n');
    console.log(`${name}: ${types[name].length} fields → ${path.join(out, name + '.json')} (${SETS.join(', ')})`);
  }
  fs.writeFileSync(path.join(out, 'det-fixtures.js'), TOOLBAR);
  console.log(`Toolbar: ${path.join(out, 'det-fixtures.js')} (dev only; switches ?fixture=<set>)`);
  return 0;
}
