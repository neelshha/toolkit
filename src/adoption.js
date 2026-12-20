// Adoption Map: how much of each screen is built from design-system components,
// and which hand-built patterns repeat often enough to become components.
// Works on JSX/TSX, Vue, Svelte and HTML templates with a small tag tokenizer.
import fs from 'node:fs';
import path from 'node:path';
import { walk, rel, loadConfig, readText, globToRe, lineCounter } from './scan.js';
import { num, existingDir } from './args.js';
import { buildContext } from './context-pack.js';

const EXTS = ['.tsx', '.jsx', '.vue', '.svelte', '.html'];
// Raw elements that usually have a system equivalent.
const RAW = { button: ['Button', 'IconButton'], input: ['Input', 'TextField'], select: ['Select'], textarea: ['Textarea', 'TextArea'], dialog: ['Dialog', 'Modal'], a: ['Link'], img: ['Image', 'Avatar'], table: ['Table'], h1: ['Heading'], h2: ['Heading'], h3: ['Heading'], p: ['Text'], label: ['Label', 'Field'] };
const STRUCTURAL = new Set(['div', 'span', 'section', 'li', 'ul', 'ol', 'article', 'header', 'footer', 'nav', 'main', 'aside', 'form', 'fieldset']);

// Tokenise tags into a tree: [{ tag, classes, children, line }]
export function parseTags(text) {
  const src = text.replace(/<!--[\s\S]*?-->/g, m => m.replace(/[^\n]/g, ' ')).replace(/<(script|style)\b[\s\S]*?<\/\1>/gi, m => m.replace(/[^\n]/g, ' '));
  const root = { tag: '#root', children: [] }, stack = [root];
  const lineAt = lineCounter(src);
  const MAX_DEPTH = 400; // deeper nesting is attached to the deepest kept parent
  const re = /<\/?([A-Za-z][\w.:-]*)((?:[^>"'{]|"[^"]*"|'[^']*'|\{(?:[^{}]|\{(?:[^{}]|\{[^{}]*\})*\})*\})*?)(\/?)>/g;
  let m;
  while ((m = re.exec(src))) {
    const [all, tag, attrs, selfClose] = m;
    if (all.startsWith('</')) {
      let i = stack.length - 1;
      while (i > 0 && stack[i].tag !== tag) i--;
      if (i > 0) stack.length = i;
      continue;
    }
    const cls = (attrs.match(/(?:class|className)\s*=\s*(?:"([^"]*)"|'([^']*)'|\{\s*[`'"]([^`'"]*)[`'"]\s*\})/) || []).slice(1).find(Boolean) || '';
    const node = { tag, classes: cls.split(/\s+/).filter(c => c && !c.includes('$')), children: [], line: lineAt(m.index), styled: /style\s*=|class(Name)?\s*=/.test(attrs) };
    stack[stack.length - 1].children.push(node);
    if (!selfClose && stack.length < MAX_DEPTH && !/^(img|input|br|hr|meta|link|source|area|col|embed|wbr)$/i.test(tag)) stack.push(node);
  }
  return root;
}

const isComponent = t => /^[A-Z]/.test(t) || t.includes('.');
const sig = (n, depth = 2) => `${n.tag}${n.classes.length ? '.' + [...n.classes].slice(0, 2).sort().join('.') : ''}${depth && n.children.length ? `(${n.children.map(c => sig(c, depth - 1)).join(',')})` : ''}`;

function pascal(s) { return s.replace(/(^|[-_\s]+)(\w)/g, (_, __, c) => c.toUpperCase()).replace(/[^\w]/g, ''); }
function nameFor(n) {
  const c = n.classes.find(x => !/^(flex|grid|p[xytrbl]?-|m[xytrbl]?-|gap-|text-|bg-|rounded|border|w-|h-|items-|justify-|font-|shadow)/.test(x));
  if (c) return pascal(c);
  const kids = n.children.map(k => k.tag);
  if (kids.includes('img') && kids.some(k => /^(span|p|h\d|strong)$/.test(k))) return 'MediaRow';
  if (kids.filter(k => /^(h\d|strong|b)$/.test(k)).length && kids.includes('p')) return 'InfoTile';
  return 'Pattern';
}

export function analyse(root, opts = {}) {
  const config = loadConfig(root);
  const ctx = opts.ctx || buildContext(root);
  const compNames = new Set(ctx.components.map(c => c.name));
  const compFiles = new Set(ctx.components.map(c => c.file));
  const ignore = config.ignore.map(globToRe);
  const files = walk(root, EXTS).filter(f => {
    const r = rel(root, f);
    return !compFiles.has(r) && !/(^|\/)(test|tests|__tests__|\.design|examples?|stories|evals)\//.test(r) && !/\.(test|spec|stories)\./.test(r) && !ignore.some(re => re.test(r));
  });
  const perFile = [], patterns = new Map();
  for (const f of files) {
    const r = rel(root, f);
    const text = readText(f);
    if (text === null) continue;
    const tree = parseTags(text);
    let system = 0, raw = 0;
    const rawList = {};
    (function go(n) {
      for (const c of n.children) {
        if (isComponent(c.tag)) { if (compNames.has(c.tag.split('.')[0])) system++; }
        else if (RAW[c.tag.toLowerCase()]) {
          const eq = RAW[c.tag.toLowerCase()].find(x => compNames.has(x));
          if (eq) { raw++; rawList[`<${c.tag}> → <${eq}>`] = (rawList[`<${c.tag}> → <${eq}>`] || 0) + 1; }
        }
        // Candidate one-off: a styled structural element with 2+ children, no system components inside.
        if (STRUCTURAL.has(c.tag) && c.styled && c.children.length >= 2 && !c.children.some(k => compNames.has(k.tag))) {
          const s = sig(c);
          const p = patterns.get(s) || { signature: s, name: nameFor(c), count: 0, files: new Map() };
          p.count++; p.files.set(r, (p.files.get(r) || []).concat(c.line));
          patterns.set(s, p);
        }
        go(c);
      }
    })(tree);
    if (system + raw > 0) perFile.push({ file: r, system, raw, coverage: Math.round(system / (system + raw) * 100), rawList });
  }
  const minCount = opts.minCount ?? 3;
  const oneOffs = [...patterns.values()].filter(p => p.count >= minCount)
    // Keep the outermost of nested matches: drop patterns whose signature sits inside a bigger one with the same count.
    .filter((p, _, all) => !all.some(q => q !== p && q.count >= p.count && q.signature.includes(p.signature) && q.signature.length > p.signature.length))
    .sort((a, b) => b.count - a.count).slice(0, 15)
    .map(p => ({ name: p.name, count: p.count, signature: p.signature, places: [...p.files].map(([file, lines]) => ({ file, lines })) }));
  const system = perFile.reduce((a, f) => a + f.system, 0), raw = perFile.reduce((a, f) => a + f.raw, 0);
  return { createdAt: new Date().toISOString(), components: ctx.components.length, files: perFile.sort((a, b) => a.coverage - b.coverage || b.raw - a.raw), totals: { system, raw, coverage: system + raw ? Math.round(system / (system + raw) * 100) : 100 }, oneOffs, unused: ctx.components.filter(c => c.usages === 0).map(c => c.name) };
}

function html(r) {
  const esc = s => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const tone = p => p >= 75 ? 'good' : p >= 55 ? 'neu' : 'bad';
  return `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Adoption Map</title>
<style>:root{color-scheme:light dark;--bg:light-dark(#f7f6f3,#121212);--paper:light-dark(#fff,#1b1b1b);--ink:light-dark(#141414,#f2f1ee);--ink2:light-dark(#5c5a56,#a9a7a2);--line:light-dark(rgb(0 0 0/.09),rgb(255 255 255/.1));--bad:light-dark(#c4281c,#ff6b5e);--good:light-dark(#18794e,#4cc38a);--acc:#ff5b24}
body{margin:0;background:var(--bg);color:var(--ink);font:15px/1.5 system-ui,sans-serif}main{max-width:1100px;margin:0 auto;padding:32px 20px}h1{margin:0 0 4px;font-size:28px}h2{font-size:18px;margin:28px 0 10px}.sum{color:var(--ink2);margin:0 0 20px}
.big{font-size:44px;font-weight:700;letter-spacing:-.02em}.meter{height:10px;border-radius:999px;background:light-dark(#f1efeb,#232323);overflow:hidden;margin:8px 0 20px}.meter i{display:block;height:100%;background:var(--acc)}
.card{background:var(--paper);border:1px solid var(--line);border-radius:16px;padding:6px 16px;overflow-x:auto}table{width:100%;border-collapse:collapse;font-size:14px}th,td{text-align:left;padding:9px 8px;border-bottom:1px solid var(--line);vertical-align:top}th{color:var(--ink2);font-weight:600}code{font-size:12.5px;overflow-wrap:anywhere}small{color:var(--ink2)}
.pill{font-size:12px;font-weight:600;padding:2px 9px;border-radius:999px}.good{color:var(--good);background:color-mix(in srgb,var(--good) 14%,transparent)}.bad{color:var(--bad);background:color-mix(in srgb,var(--bad) 14%,transparent)}.neu{color:var(--ink2);background:color-mix(in srgb,var(--ink2) 14%,transparent)}</style></head><body><main>
<h1>Adoption Map</h1><p class="sum">${r.components} system components · ${r.files.length} files with UI</p>
<div class="big">${r.totals.coverage}%</div><div class="sum">of countable UI elements are system components (${r.totals.system} system, ${r.totals.raw} raw elements that have a system equivalent)</div><div class="meter"><i style="width:${r.totals.coverage}%"></i></div>
<h2>By file, lowest first</h2><div class="card"><table><thead><tr><th>File</th><th>System</th><th>Raw</th><th>Coverage</th><th>Swap</th></tr></thead><tbody>${r.files.map(f => `<tr><td><code>${esc(f.file)}</code></td><td>${f.system}</td><td>${f.raw}</td><td><span class="pill ${tone(f.coverage)}">${f.coverage}%</span></td><td><small>${Object.entries(f.rawList).map(([k, v]) => `${esc(k)} ×${v}`).join('<br>')}</small></td></tr>`).join('')}</tbody></table></div>
<h2>Repeated one-offs worth promoting</h2>${r.oneOffs.length ? `<div class="card"><table><thead><tr><th>Suggested name</th><th>Copies</th><th>Where</th><th>Shape</th></tr></thead><tbody>${r.oneOffs.map(o => `<tr><td><b>&lt;${esc(o.name)}&gt;</b></td><td>${o.count}</td><td><small>${o.places.map(p => `${esc(p.file)}:${p.lines.join(',')}`).join('<br>')}</small></td><td><code>${esc(o.signature.slice(0, 140))}</code></td></tr>`).join('')}</tbody></table></div>` : '<p class="sum">No hand-built pattern repeats 3 or more times.</p>'}
${r.unused.length ? `<h2>Components nobody uses</h2><p class="sum">${r.unused.map(u => `&lt;${esc(u)}&gt;`).join(', ')}: check whether they are needed, or whether people rebuild them instead.</p>` : ''}
</main></body></html>`;
}

export async function main(args) {
  const root = existingDir(args.root && args.root !== true ? args.root : args._[0] || '.', 'Project folder');
  const min = num(args, 'min', { min: 0, max: 100 });
  const r = analyse(root, { minCount: num(args, 'min-copies', { def: 3, min: 2, max: 1000, int: true }) });
  const out = args.out || path.join(root, '.design/adoption');
  fs.mkdirSync(out, { recursive: true });
  fs.writeFileSync(path.join(out, 'report.json'), JSON.stringify(r, null, 2) + '\n');
  fs.writeFileSync(path.join(out, 'report.html'), html(r));
  if (args.json) console.log(JSON.stringify(r, null, 2));
  else {
    console.log(`Design-system adoption: ${r.totals.coverage}% (${r.totals.system} system components, ${r.totals.raw} raw elements with a system equivalent)\n`);
    for (const f of r.files) console.log(`  ${String(f.coverage + '%').padStart(4)}  ${f.file}${f.raw ? `  · swap ${Object.entries(f.rawList).map(([k, v]) => `${k} ×${v}`).join(', ')}` : ''}`);
    if (r.oneOffs.length) {
      console.log('\nRepeated one-offs worth promoting:');
      for (const o of r.oneOffs) console.log(`  <${o.name}> ×${o.count} in ${o.places.length} file${o.places.length === 1 ? '' : 's'}: ${o.places.map(p => `${p.file}:${p.lines[0]}`).join(', ')}`);
    }
    if (r.unused.length) console.log(`\nUnused components: ${r.unused.join(', ')}`);
    console.log(`\nReport: ${path.join(out, 'report.html')}`);
  }
  return min !== undefined && r.totals.coverage < min ? 1 : 0;
}
