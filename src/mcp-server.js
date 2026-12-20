// Design-system MCP server over stdio (JSON-RPC 2.0, newline-delimited).
// Reads .design/context.json written by `det context-pack`; rebuilds it in memory if missing.
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import { parseColor, deltaE } from './color.js';

function loadContext(root) {
  const p = path.join(root, '.design/context.json');
  if (fs.existsSync(p)) return JSON.parse(fs.readFileSync(p, 'utf8'));
  return null;
}

const px = v => { const m = String(v).match(/^(-?[\d.]+)(px|rem)?$/); return m ? +m[1] * (m[2] === 'rem' ? 16 : 1) : null; };
const ms = v => { const m = String(v).match(/^(-?[\d.]+)(ms|s)$/); return m ? +m[1] * (m[2] === 's' ? 1000 : 1) : null; };

export function resolveToken(ctx, value, kind) {
  const v = String(value).trim();
  const color = parseColor(v);
  if (color) {
    const cands = ctx.tokens.filter(t => t.type === 'color' && parseColor(t.value) && !t.aliasOf)
      .map(t => ({ t, d: deltaE(color, parseColor(t.value)) })).sort((a, b) => a.d - b.d);
    return cands.slice(0, 3).map(({ t, d }) => ({ token: t.name, cssVar: t.cssVar, value: t.value, distance: +d.toFixed(2), exact: d < 0.5 }));
  }
  const n = ms(v);
  if (n !== null) {
    return ctx.tokens.filter(t => t.type === 'duration' && ms(t.value) !== null)
      .map(t => ({ t, d: Math.abs(ms(t.value) - n) })).sort((a, b) => a.d - b.d).slice(0, 3)
      .map(({ t, d }) => ({ token: t.name, cssVar: t.cssVar, value: t.value, distance: d, exact: d === 0 }));
  }
  const p = px(v);
  if (p !== null) {
    const re = kind ? new RegExp(kind, 'i') : null;
    return ctx.tokens.filter(t => t.type === 'dimension' && px(t.value) !== null && (!re || re.test(t.name)))
      .map(t => ({ t, d: Math.abs(px(t.value) - p) })).sort((a, b) => a.d - b.d).slice(0, 3)
      .map(({ t, d }) => ({ token: t.name, cssVar: t.cssVar, value: t.value, distance: d, exact: d === 0 }));
  }
  return ctx.tokens.filter(t => t.value === v).map(t => ({ token: t.name, cssVar: t.cssVar, value: t.value, distance: 0, exact: true }));
}

function score(c, q) {
  const words = q.toLowerCase().split(/\s+/).filter(Boolean);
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

export function callTool(ctx, name, a = {}) {
  switch (name) {
    case 'list_components': return ctx.components.map(c => ({ name: c.name, file: c.file, usages: c.usages, props: c.props.map(p => p.name) }));
    case 'search_components': {
      const hits = ctx.components.map(c => ({ c, s: score(c, a.query || '') })).filter(x => x.s > 0).sort((x, y) => y.s - x.s).slice(0, 8);
      return hits.length ? hits.map(({ c }) => ({ name: c.name, file: c.file, description: c.description, props: c.props.map(p => p.name) }))
        : { results: [], note: 'No match. Check list_components before creating a new component, and ask if unsure.' };
    }
    case 'get_component': {
      const c = ctx.components.find(x => x.name.toLowerCase() === String(a.name).toLowerCase());
      return c || { error: `No component named ${a.name}.`, suggestions: ctx.components.map(c => c.name).filter(n => n.toLowerCase().includes(String(a.name).toLowerCase().slice(0, 3))) };
    }
    case 'resolve_token': {
      const res = resolveToken(ctx, a.value, a.kind);
      return res.length ? { value: a.value, candidates: res } : { value: a.value, candidates: [], note: 'No token of this kind. Ask before introducing a new value (DS-2).' };
    }
    case 'list_tokens': return ctx.tokens.filter(t => (!a.type || t.type === a.type) && (!a.prefix || t.name.startsWith(a.prefix)))
      .map(t => ({ name: t.name, cssVar: t.cssVar, value: t.value, type: t.type, description: t.description }));
    case 'get_rules': return ctx.rules.filter(r => !a.area || r.area === a.area);
    default: throw Object.assign(new Error(`Unknown tool ${name}`), { code: -32602 });
  }
}

export async function main(args) {
  const root = path.resolve(args.root || args._[0] || '.');
  let ctx = loadContext(root);
  if (!ctx) ctx = (await import('./context-pack.js')).buildContext(root);
  const send = msg => process.stdout.write(JSON.stringify(msg) + '\n');
  const rl = readline.createInterface({ input: process.stdin });
  rl.on('line', line => {
    if (!line.trim()) return;
    let req;
    try { req = JSON.parse(line); } catch { return send({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } }); }
    const { id, method, params = {} } = req;
    if (id === undefined) return; // notification
    try {
      let result;
      if (method === 'initialize') result = { protocolVersion: params.protocolVersion || '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'design-system', version: '0.1.0' }, instructions: `Design system for ${ctx.name}. Search components and resolve tokens before writing UI code.` };
      else if (method === 'ping') result = {};
      else if (method === 'tools/list') result = { tools: TOOLS };
      else if (method === 'tools/call') {
        const fresh = loadContext(root); if (fresh) ctx = fresh; // pick up regenerated packs without restart
        result = { content: [{ type: 'text', text: JSON.stringify(callTool(ctx, params.name, params.arguments), null, 2) }] };
      } else return send({ jsonrpc: '2.0', id, error: { code: -32601, message: `Method not found: ${method}` } });
      send({ jsonrpc: '2.0', id, result });
    } catch (e) {
      send({ jsonrpc: '2.0', id, error: { code: e.code || -32603, message: e.message } });
    }
  });
  await new Promise(r => rl.on('close', r));
  return 0;
}
