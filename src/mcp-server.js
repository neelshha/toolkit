// Design-system MCP server over stdio (JSON-RPC 2.0, newline-delimited).
// Reads .design/context.json written by `det context-pack`; rebuilds it in memory if missing.
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import { parseColor, toLab } from './color.js';
import { UsageError } from './args.js';

// Returns null when missing or unreadable (e.g. mid-write by `det context-pack`).
function loadContext(root) {
  const p = path.join(root, '.design/context.json');
  try {
    const c = JSON.parse(fs.readFileSync(p, 'utf8'));
    return c && Array.isArray(c.tokens) && Array.isArray(c.components) && Array.isArray(c.rules) ? c : null;
  } catch { return null; }
}

const num = s => { const n = Number(s); return Number.isFinite(n) ? n : null; };
const px = v => { const m = String(v).match(/^(-?\d*\.?\d+)(px|rem)?$/); return m ? num(m[1]) * (m[2] === 'rem' ? 16 : 1) : null; };
const ms = v => { const m = String(v).match(/^(-?\d*\.?\d+)(ms|s)$/); return m ? num(m[1]) * (m[2] === 's' ? 1000 : 1) : null; };

// Parsed token values, computed once per context (lint calls this for every literal).
const INDEX = new WeakMap();
function index(ctx) {
  let ix = INDEX.get(ctx);
  if (ix) return ix;
  const tokens = Array.isArray(ctx?.tokens) ? ctx.tokens.filter(t => t && typeof t.name === 'string') : [];
  ix = {
    colors: tokens.filter(t => t.type === 'color' && !t.aliasOf).map(t => ({ t, c: parseColor(t.value) })).filter(x => x.c).map(x => ({ t: x.t, lab: toLab(x.c) })),
    durations: tokens.filter(t => t.type === 'duration').map(t => ({ t, n: ms(t.value) })).filter(x => x.n !== null),
    dims: tokens.filter(t => t.type === 'dimension').map(t => ({ t, n: px(t.value) })).filter(x => x.n !== null),
    tokens, kinds: new Map(), results: new Map(),
  };
  INDEX.set(ctx, ix);
  return ix;
}
// "space|spacing|gap" → a literal, case-insensitive name filter (never a user-supplied regex).
const kindFilter = kind => kind ? new RegExp(String(kind).slice(0, 200).split('|').map(k => k.trim()).filter(Boolean).map(k => k.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|') || '(?:)', 'i') : null;
const top3 = (list, dist, exactAt) => {
  const best = [];
  for (const x of list) {
    const d = dist(x);
    if (!Number.isFinite(d)) continue;
    if (best.length < 3 || d < best[best.length - 1].d) { best.push({ t: x.t, d }); best.sort((a, b) => a.d - b.d); if (best.length > 3) best.pop(); }
  }
  return best.map(({ t, d }) => ({ token: t.name, cssVar: t.cssVar, value: t.value, distance: +d.toFixed(2), exact: exactAt(d) }));
};

// Tight loop over packed Lab values: the hot path when linting big stylesheets.
function nearestColors(ix, q) {
  if (!ix.packed) { ix.packed = new Float64Array(ix.colors.length * 4); ix.colors.forEach((x, i) => ix.packed.set(x.lab, i * 4)); }
  const P = ix.packed, best = [];
  let worst = Infinity;
  for (let i = 0; i < ix.colors.length; i++) {
    const o = i * 4, dl = P[o] - q[0], da = P[o + 1] - q[1], db = P[o + 2] - q[2];
    const d = Math.sqrt(dl * dl + da * da + db * db) * 100 + Math.abs(P[o + 3] - q[3]) * 50;
    if (best.length < 3 || d < worst) { best.push({ t: ix.colors[i].t, d }); best.sort((a, b) => a.d - b.d); if (best.length > 3) best.pop(); worst = best[best.length - 1].d; }
  }
  return best.map(({ t, d }) => ({ token: t.name, cssVar: t.cssVar, value: t.value, distance: +d.toFixed(2), exact: d < 0.5 }));
}

export function resolveToken(ctx, value, kind) {
  const v = String(value ?? '').trim().slice(0, 200);
  const ix = index(ctx);
  const key = `${kind || ''}\u0000${v}`;
  if (ix.results.has(key)) return ix.results.get(key);
  let out;
  const color = parseColor(v);
  const n = color ? null : ms(v), p = color || n !== null ? null : px(v);
  if (color) out = nearestColors(ix, toLab(color));
  else if (n !== null) out = top3(ix.durations, x => Math.abs(x.n - n), d => d === 0);
  else if (p !== null) {
    if (!ix.kinds.has(kind || '')) ix.kinds.set(kind || '', kindFilter(kind));
    const re = ix.kinds.get(kind || '');
    out = top3(re ? ix.dims.filter(x => re.test(x.t.name)) : ix.dims, x => Math.abs(x.n - p), d => d === 0);
  } else out = ix.tokens.filter(t => t.value === v).slice(0, 20).map(t => ({ token: t.name, cssVar: t.cssVar, value: t.value, distance: 0, exact: true }));
  if (ix.results.size < 50000) ix.results.set(key, out);
  return out;
}

function score(c, q) {
  const words = String(q ?? '').toLowerCase().split(/\s+/).filter(Boolean).slice(0, 50);
  const hay = `${c.name} ${c.description || ''} ${c.props.map(p => p.name).join(' ')} ${c.file}`.toLowerCase();
  return words.reduce((s, w) => s + (c.name.toLowerCase() === w ? 5 : c.name.toLowerCase().includes(w) ? 3 : hay.includes(w) ? 1 : 0), 0);
}

export const TOOLS = [
  { name: 'list_components', description: 'List every design-system component with its file, usage count and props.', inputSchema: { type: 'object', properties: {} } },
  { name: 'search_components', description: 'Find components for a UI need before writing markup, e.g. "confirmation dialog" or "status badge".', inputSchema: { type: 'object', properties: { query: { type: 'string' } }, required: ['query'] } },
  { name: 'get_component', description: 'Get one component: props, description, file and usage count.', inputSchema: { type: 'object', properties: { name: { type: 'string' } }, required: ['name'] } },
  { name: 'resolve_token', description: 'Map a raw value (hex/rgb colour, px/rem size, ms duration) to the nearest design tokens, with distance. Use before writing any literal value.', inputSchema: { type: 'object', properties: { value: { type: 'string' }, kind: { type: 'string', description: 'Optional token-name filter for sizes, e.g. "space" or "radius".' } }, required: ['value'] } },
  { name: 'list_tokens', description: 'List tokens, optionally filtered by type (color, dimension, duration, cubicBezier, fontFamily) or name prefix.', inputSchema: { type: 'object', properties: { type: { type: 'string' }, prefix: { type: 'string' } } } },
  { name: 'get_rules', description: 'Get the design rules with IDs and reasons, optionally for one area (components, tokens, motion, verification, process, avoid).', inputSchema: { type: 'object', properties: { area: { type: 'string' } } } },
];

const text = v => v === undefined || v === null ? '' : typeof v === 'object' ? '' : String(v);

export function callTool(ctx, name, a = {}) {
  if (!a || typeof a !== 'object' || Array.isArray(a)) a = {};
  switch (name) {
    case 'list_components': return ctx.components.map(c => ({ name: c.name, file: c.file, usages: c.usages, props: c.props.map(p => p.name) }));
    case 'search_components': {
      const hits = ctx.components.map(c => ({ c, s: score(c, text(a.query)) })).filter(x => x.s > 0).sort((x, y) => y.s - x.s).slice(0, 8);
      return hits.length ? hits.map(({ c }) => ({ name: c.name, file: c.file, description: c.description, props: c.props.map(p => p.name) }))
        : { results: [], note: 'No match. Check list_components before creating a new component, and ask if unsure.' };
    }
    case 'get_component': {
      const q = text(a.name).toLowerCase();
      if (!q) throw Object.assign(new Error('get_component needs a "name" string.'), { code: -32602 });
      const c = ctx.components.find(x => x.name.toLowerCase() === q);
      return c || { error: `No component named ${text(a.name)}.`, suggestions: ctx.components.map(c => c.name).filter(n => n.toLowerCase().includes(q.slice(0, 3))) };
    }
    case 'resolve_token': {
      const v = text(a.value);
      if (!v) throw Object.assign(new Error('resolve_token needs a "value" string, e.g. "#ff5b24" or "16px".'), { code: -32602 });
      const res = resolveToken(ctx, v, text(a.kind) || undefined);
      return res.length ? { value: v, candidates: res } : { value: v, candidates: [], note: 'No token of this kind. Ask before introducing a new value (DS-2).' };
    }
    case 'list_tokens': return ctx.tokens.filter(t => (!a.type || t.type === text(a.type)) && (!a.prefix || String(t.name).startsWith(text(a.prefix))))
      .map(t => ({ name: t.name, cssVar: t.cssVar, value: t.value, type: t.type, description: t.description }));
    case 'get_rules': return ctx.rules.filter(r => !a.area || r.area === text(a.area));
    default: throw Object.assign(new Error(`Unknown tool ${text(name) || '(none)'}`), { code: -32602 });
  }
}

export async function main(args) {
  const root = path.resolve(args.root || args._[0] || '.');
  if (!fs.existsSync(root) || !fs.statSync(root).isDirectory()) throw new UsageError(`Folder not found: ${args.root || args._[0]}`);
  let ctx = loadContext(root);
  if (!ctx) ctx = (await import('./context-pack.js')).buildContext(root);
  // stdout is the protocol channel: if the client goes away, exit quietly.
  process.stdout.on('error', () => process.exit(0));
  const send = msg => { try { process.stdout.write(JSON.stringify(msg) + '\n'); } catch { process.exit(0); } };
  const err = (id, code, message) => send({ jsonrpc: '2.0', id: id ?? null, error: { code, message } });
  const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
  rl.on('line', line => {
    try {
      if (!line.trim()) return;
      if (line.length > 1_000_000) return err(null, -32600, 'Request too large');
      let req;
      try { req = JSON.parse(line); } catch { return err(null, -32700, 'Parse error'); }
      if (!req || typeof req !== 'object' || Array.isArray(req)) return err(null, -32600, 'Invalid request: expected one JSON-RPC object per line');
      const { id, method } = req;
      const params = req.params && typeof req.params === 'object' && !Array.isArray(req.params) ? req.params : {};
      if (id === undefined) return; // notification
      if (typeof id !== 'string' && typeof id !== 'number' && id !== null) return err(null, -32600, 'Invalid request: id must be a string or number');
      if (typeof method !== 'string') return err(id, -32600, 'Invalid request: method must be a string');
      let result;
      if (method === 'initialize') result = { protocolVersion: typeof params.protocolVersion === 'string' ? params.protocolVersion : '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'design-system', version: '0.1.0' }, instructions: `Design system for ${ctx.name}. Search components and resolve tokens before writing UI code.` };
      else if (method === 'ping') result = {};
      else if (method === 'tools/list') result = { tools: TOOLS };
      else if (method === 'tools/call') {
        const fresh = loadContext(root); if (fresh) ctx = fresh; // pick up regenerated packs without restart
        try {
          result = { content: [{ type: 'text', text: JSON.stringify(callTool(ctx, params.name, params.arguments), null, 2) }] };
        } catch (e) {
          if (e.code === -32602 && /^Unknown tool/.test(e.message)) return err(id, -32602, e.message);
          result = { content: [{ type: 'text', text: e.message }], isError: true };
        }
      } else return err(id, -32601, `Method not found: ${method}`);
      send({ jsonrpc: '2.0', id, result });
    } catch (e) {
      err(null, -32603, `Internal error: ${e.message}`);
    }
  });
  await new Promise(r => rl.on('close', r));
  return 0;
}
