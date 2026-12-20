// Skill Evals: does a skill (or rule) change what the agent writes?
// Runs each prompt in a fresh copy of the project, with and without the skill,
// grades the files the agent wrote with deterministic checks, and builds a blind
// A/B voting page. Inspired by Emil Kowalski's evals: compare with/without,
// grade the code itself, and cut rules the model already follows.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
export const DEFAULT_AGENT = 'claude -p {prompt} --permission-mode acceptEdits --output-format stream-json --verbose';

/* ---------------- helpers ---------------- */

export function splitCommand(cmd) {
  const out = []; let cur = '', q = null, any = false;
  for (const ch of cmd) {
    if (q) { if (ch === q) q = null; else cur += ch; continue; }
    if (ch === '"' || ch === "'") { q = ch; any = true; continue; }
    if (/\s/.test(ch)) { if (cur || any) { out.push(cur); cur = ''; any = false; } continue; }
    cur += ch;
  }
  if (cur || any) out.push(cur);
  return out;
}

function snapshotFiles(dir) {
  const map = new Map();
  (function go(d) {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      if (['node_modules', '.git', '.design'].includes(e.name)) continue;
      const p = path.join(d, e.name);
      if (e.isDirectory()) go(p);
      else if (e.isFile() && fs.statSync(p).size < 2_000_000) map.set(path.relative(dir, p).split(path.sep).join('/'), crypto.createHash('sha1').update(fs.readFileSync(p)).digest('hex'));
    }
  })(dir);
  return map;
}

function copyProject(src, dest) {
  fs.cpSync(src, dest, { recursive: true, filter: s => !/(^|[\\/])(node_modules|\.git|\.design)([\\/]|$)/.test(path.relative(src, s)) });
}

function runAgent(template, prompt, cwd, timeoutMs) {
  // The agent runs inside a temporary copy, so resolve relative script paths
  // (e.g. "node scripts/agent.js") against the folder det was started from.
  const argv = splitCommand(template).map(a => a.includes('{prompt}') ? a.replace('{prompt}', prompt)
    : a.includes('/') && !path.isAbsolute(a) && fs.existsSync(a) ? path.resolve(a) : a);
  return new Promise(resolve => {
    const t0 = Date.now();
    let out = '', err = '';
    const child = spawn(argv[0], argv.slice(1), { cwd, env: process.env, stdio: ['ignore', 'pipe', 'pipe'] });
    const timer = setTimeout(() => { child.kill('SIGTERM'); err += `\n[det] timed out after ${timeoutMs} ms`; }, timeoutMs);
    child.stdout.on('data', d => { out += d; });
    child.stderr.on('data', d => { err += d; });
    child.on('error', e => { clearTimeout(timer); resolve({ code: -1, out, err: err + e.message, ms: Date.now() - t0 }); });
    child.on('close', code => { clearTimeout(timer); resolve({ code, out, err, ms: Date.now() - t0 }); });
  });
}

function resolveSkill(spec, project, evalDir) {
  const asPath = [path.resolve(evalDir, spec), path.resolve(project, spec), path.resolve(project, '.claude/skills', spec)].find(p => fs.existsSync(path.join(p, 'SKILL.md')));
  if (!asPath) throw new Error(`Skill not found: ${spec}. Give a folder containing SKILL.md, or a name under .claude/skills.`);
  const md = fs.readFileSync(path.join(asPath, 'SKILL.md'), 'utf8');
  const name = md.match(/^name:\s*(.+)$/m)?.[1].trim() || path.basename(asPath);
  return { dir: asPath, name };
}

/* ---------------- grading ---------------- */

async function grade(checks, dir, changed) {
  const results = [];
  for (const c of checks) {
    const id = c.id || c.mustMatch || c.mustNotMatch || 'check';
    try {
      if (c.driftLint) {
        const { lintFiles } = await import('./drift-lint.js');
        const { buildContext } = await import('./context-pack.js');
        const files = changed.filter(f => /\.(css|scss|tsx|jsx|vue|svelte|html)$/.test(f)).map(f => path.join(dir, f));
        const { summary } = lintFiles(dir, files, buildContext(dir));
        const ok = summary.errors <= (c.maxErrors ?? 0) && summary.warnings <= (c.maxWarnings ?? Infinity);
        results.push({ id, pass: ok, detail: `${summary.errors} errors, ${summary.warnings} warnings in ${files.length} changed files` });
        continue;
      }
      if (c.changed) { const ok = changed.some(f => new RegExp(c.changed).test(f)); results.push({ id, pass: ok, detail: ok ? 'changed' : 'not changed' }); continue; }
      const files = c.file ? [c.file] : changed;
      const text = files.filter(f => fs.existsSync(path.join(dir, f))).map(f => fs.readFileSync(path.join(dir, f), 'utf8')).join('\n');
      let pass = true, detail = '';
      if (c.mustMatch) { const ok = new RegExp(c.mustMatch, c.flags || 'm').test(text); pass &&= ok; detail += ok ? '' : `missing /${c.mustMatch}/ `; }
      if (c.mustNotMatch) { const m = text.match(new RegExp(c.mustNotMatch, c.flags || 'm')); pass &&= !m; detail += m ? `found "${m[0]}" ` : ''; }
      results.push({ id, pass, detail: detail.trim() || 'ok' });
    } catch (e) { results.push({ id, pass: false, detail: `check error: ${e.message}` }); }
  }
  return results;
}

/* ---------------- run ---------------- */

export async function runEval(file, { agent = DEFAULT_AGENT, runs = 1, timeoutMs = 600000, out, log = () => { } } = {}) {
  const spec = JSON.parse(fs.readFileSync(file, 'utf8'));
  const evalDir = path.dirname(path.resolve(file));
  const project = path.resolve(evalDir, spec.project || '.');
  const skill = resolveSkill(spec.skill, project, evalDir);
  const outDir = path.resolve(out || path.join(project, '.design/evals', skill.name));
  fs.rmSync(outDir, { recursive: true, force: true });
  fs.mkdirSync(path.join(outDir, 'runs'), { recursive: true });
  const before = snapshotFiles(project);
  const rows = [];
  for (const p of spec.prompts) {
    for (let r = 0; r < runs; r++) {
      for (const variant of ['with', 'without']) {
        const work = fs.mkdtempSync(path.join(os.tmpdir(), `det-eval-${variant}-`));
        copyProject(project, work);
        const target = path.join(work, '.claude/skills', path.basename(skill.dir));
        fs.rmSync(target, { recursive: true, force: true });
        for (const d of fs.existsSync(path.join(work, '.claude/skills')) ? fs.readdirSync(path.join(work, '.claude/skills')) : []) {
          const md = path.join(work, '.claude/skills', d, 'SKILL.md');
          if (fs.existsSync(md) && fs.readFileSync(md, 'utf8').match(/^name:\s*(.+)$/m)?.[1].trim() === skill.name) fs.rmSync(path.dirname(md), { recursive: true, force: true });
        }
        if (variant === 'with') fs.cpSync(skill.dir, target, { recursive: true });
        log(`  ${p.id} · run ${r + 1} · ${variant} skill …`);
        const res = await runAgent(agent, p.prompt, work, timeoutMs);
        const after = snapshotFiles(work);
        const changed = [...after.keys()].filter(f => !f.startsWith('.claude/') && after.get(f) !== before.get(f));
        const checks = await grade(p.checks || [], work, changed);
        const triggered = variant === 'with' ? (res.out.includes(`skills/${path.basename(skill.dir)}/SKILL.md`) || new RegExp(`"skill"\\s*:\\s*"${skill.name}"`).test(res.out) || res.out.includes(`[skill:${skill.name}]`)) : null;
        const runId = `${p.id}-${r + 1}-${variant}`;
        const runDir = path.join(outDir, 'runs', runId);
        fs.mkdirSync(runDir, { recursive: true });
        fs.writeFileSync(path.join(runDir, 'transcript.txt'), res.out + (res.err ? `\n--- stderr ---\n${res.err}` : ''));
        for (const f of changed) { fs.mkdirSync(path.dirname(path.join(runDir, 'files', f)), { recursive: true }); fs.copyFileSync(path.join(work, f), path.join(runDir, 'files', f)); }
        let preview = null;
        if (p.preview && fs.existsSync(path.join(work, p.preview))) {
          try {
            const { chromium } = require('playwright');
            const b = await chromium.launch(); const pg = await b.newPage({ viewport: { width: 900, height: 700 } });
            await pg.goto('file://' + path.join(work, p.preview)); await pg.waitForTimeout(400);
            preview = `runs/${runId}/preview.png`; await pg.screenshot({ path: path.join(outDir, preview) }); await b.close();
          } catch { preview = null; }
        }
        rows.push({ prompt: p.id, run: r + 1, variant, exit: res.code, ms: res.ms, triggered, changed, checks, preview, runId });
        fs.rmSync(work, { recursive: true, force: true });
      }
    }
  }
  const report = summarise(spec, skill, rows, agent);
  fs.writeFileSync(path.join(outDir, 'report.json'), JSON.stringify(report, null, 2) + '\n');
  fs.writeFileSync(path.join(outDir, 'report.html'), reportHtml(report));
  writeVote(outDir, report);
  return { report, outDir };
}

export function summarise(spec, skill, rows, agent) {
  const rate = (variant, id) => { const xs = rows.filter(r => r.variant === variant).flatMap(r => r.checks.filter(c => c.id === id)); return xs.length ? xs.filter(c => c.pass).length / xs.length : null; };
  const ids = [...new Set(rows.flatMap(r => r.checks.map(c => c.id)))];
  const checks = ids.map(id => {
    const w = rate('with', id), wo = rate('without', id);
    const d = (w ?? 0) - (wo ?? 0);
    const verdict = d > 0 ? 'helps' : d < 0 ? 'hurts' : (wo ?? 0) >= 0.8 ? 'no effect: already default (cut candidate)' : 'no effect: fails either way';
    return { id, with: w, without: wo, delta: +d.toFixed(2), verdict };
  });
  const all = v => { const xs = rows.filter(r => r.variant === v).flatMap(r => r.checks); return xs.length ? xs.filter(c => c.pass).length / xs.length : null; };
  const withRuns = rows.filter(r => r.variant === 'with');
  const trig = withRuns.filter(r => r.triggered !== null);
  return { skill: skill.name, agent, createdAt: new Date().toISOString(), prompts: spec.prompts.length, runs: rows.length, passWith: all('with'), passWithout: all('without'), triggerRate: trig.length ? trig.filter(r => r.triggered).length / trig.length : null, agentErrors: rows.filter(r => r.exit !== 0).length, checks, rows };
}

/* ---------------- reports ---------------- */

const pct = v => v === null || v === undefined ? 'n/a' : `${Math.round(v * 100)}%`;
const escH = s => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const STYLE = `:root{color-scheme:light dark;--bg:light-dark(#f7f6f3,#121212);--paper:light-dark(#fff,#1b1b1b);--ink:light-dark(#141414,#f2f1ee);--ink2:light-dark(#5c5a56,#a9a7a2);--line:light-dark(rgb(0 0 0/.09),rgb(255 255 255/.1));--bad:light-dark(#c4281c,#ff6b5e);--good:light-dark(#18794e,#4cc38a);--acc:#ff5b24}
body{margin:0;background:var(--bg);color:var(--ink);font:15px/1.5 system-ui,sans-serif}main{max-width:1100px;margin:0 auto;padding:32px 20px}h1{margin:0 0 4px;font-size:28px}h2{font-size:18px;margin:28px 0 10px}.sum{color:var(--ink2);margin:0 0 20px}
.card{background:var(--paper);border:1px solid var(--line);border-radius:16px;padding:16px}.stats{display:flex;gap:12px;flex-wrap:wrap}.stats div{flex:1 1 150px;background:var(--paper);border:1px solid var(--line);border-radius:12px;padding:12px}.stats b{display:block;font-size:26px}
table{width:100%;border-collapse:collapse;font-size:14px}th,td{text-align:left;padding:8px 10px;border-bottom:1px solid var(--line);vertical-align:top}th{color:var(--ink2);font-weight:600}.good{color:var(--good)}.bad{color:var(--bad)}code,pre{font-size:12.5px}pre{white-space:pre-wrap;overflow-wrap:anywhere;margin:0;max-height:360px;overflow:auto;background:light-dark(#f1efeb,#232323);padding:10px;border-radius:10px}`;

function reportHtml(r) {
  return `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Skill Evals: ${escH(r.skill)}</title><style>${STYLE}</style></head><body><main>
<h1>Skill Evals: ${escH(r.skill)}</h1><p class="sum">${r.prompts} prompts, ${r.runs} runs · agent <code>${escH(r.agent)}</code>${r.agentErrors ? ` · <span class="bad">${r.agentErrors} runs exited with an error; see transcripts</span>` : ''}</p>
<div class="stats"><div><b>${pct(r.passWith)}</b>checks passed with the skill</div><div><b>${pct(r.passWithout)}</b>without it</div><div><b>${pct(r.triggerRate)}</b>runs where the skill was loaded</div></div>
<h2>Per check</h2><div class="card"><table><thead><tr><th>Check</th><th>With</th><th>Without</th><th>Verdict</th></tr></thead><tbody>${r.checks.map(c => `<tr><td><code>${escH(c.id)}</code></td><td>${pct(c.with)}</td><td>${pct(c.without)}</td><td class="${c.verdict === 'helps' ? 'good' : c.verdict === 'hurts' ? 'bad' : ''}">${escH(c.verdict)}</td></tr>`).join('')}</tbody></table></div>
<h2>Runs</h2><div class="card"><table><thead><tr><th>Prompt</th><th>Skill</th><th>Checks</th><th>Changed files</th></tr></thead><tbody>${r.rows.map(x => `<tr><td>${escH(x.prompt)} #${x.run}</td><td>${x.variant}${x.triggered === false ? ' <span class="bad">(not loaded)</span>' : ''}</td><td>${x.checks.map(c => `<div class="${c.pass ? 'good' : 'bad'}">${c.pass ? '✓' : '✗'} ${escH(c.id)}${c.pass ? '' : `: ${escH(c.detail)}`}</div>`).join('')}</td><td><code>${escH(x.changed.join(', ') || 'none')}</code></td></tr>`).join('')}</tbody></table></div>
<p class="sum" style="margin-top:20px">Blind comparison: open <code>vote.html</code>, pick the better side for each pair, download your votes, then run <code>det skill-evals tally votes.json</code>.</p>
</main></body></html>`;
}

function writeVote(outDir, report) {
  const pairs = [], key = {};
  const byPrompt = {};
  for (const row of report.rows) (byPrompt[`${row.prompt}#${row.run}`] ??= {})[row.variant] = row;
  for (const [id, v] of Object.entries(byPrompt)) {
    if (!v.with || !v.without) continue;
    const flip = crypto.randomInt(2) === 1;
    const [a, b] = flip ? [v.without, v.with] : [v.with, v.without];
    key[id] = { A: a.variant, B: b.variant };
    const side = row => row.preview ? { img: row.preview } : { files: row.changed.map(f => ({ f, text: safeRead(path.join(outDir, 'runs', row.runId, 'files', f)) })) };
    pairs.push({ id, A: side(a), B: side(b) });
  }
  fs.writeFileSync(path.join(outDir, 'key.json'), JSON.stringify(key, null, 2) + '\n');
  const sideHtml = s => s.img ? `<img src="${s.img}" alt="" style="width:100%;border-radius:10px;border:1px solid var(--line)">` : s.files.length ? s.files.map(x => `<p><code>${escH(x.f)}</code></p><pre>${escH(x.text)}</pre>`).join('') : '<p class="sum">No files changed.</p>';
  fs.writeFileSync(path.join(outDir, 'vote.html'), `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Blind vote: ${escH(report.skill)}</title><style>${STYLE}
.pair{display:grid;grid-template-columns:1fr 1fr;gap:12px}@media(max-width:800px){.pair{grid-template-columns:1fr}}button{font:inherit;font-weight:600;border:1px solid var(--line);background:var(--paper);color:var(--ink);border-radius:999px;padding:8px 16px;cursor:pointer}button[aria-pressed=true]{background:var(--acc);color:#141414;border-color:transparent}</style></head><body><main>
<h1>Which is better?</h1><p class="sum">Each pair is the same prompt run with and without a skill, in random order. Pick the one you would ship. The answer key stays in key.json until you tally.</p>
${pairs.map(p => `<section class="card" style="margin-bottom:16px" data-id="${escH(p.id)}"><h2 style="margin-top:0">${escH(p.id)}</h2><div class="pair"><div><p><button type="button" data-v="A" aria-pressed="false">A</button></p>${sideHtml(p.A)}</div><div><p><button type="button" data-v="B" aria-pressed="false">B</button></p>${sideHtml(p.B)}</div></div></section>`).join('')}
<button type="button" id="dl">Download votes.json</button> <span id="n" class="sum"></span>
<script>
const KEY = ${JSON.stringify('det-votes-' + report.skill).replace(/</g, '\\u003c')};
const votes = JSON.parse(localStorage.getItem(KEY) || '{}');
const sync = () => { document.querySelectorAll('section[data-id]').forEach(s => s.querySelectorAll('button[data-v]').forEach(b => b.setAttribute('aria-pressed', votes[s.dataset.id] === b.dataset.v))); document.getElementById('n').textContent = Object.keys(votes).length + ' of ${pairs.length} voted'; localStorage.setItem(KEY, JSON.stringify(votes)); };
document.addEventListener('click', e => { const b = e.target.closest('button[data-v]'); if (!b) return; votes[b.closest('section').dataset.id] = b.dataset.v; sync(); });
document.getElementById('dl').onclick = () => { const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([JSON.stringify(votes, null, 2)], { type: 'application/json' })); a.download = 'votes.json'; a.click(); };
sync();
</script></main></body></html>`);
}
const safeRead = p => { try { return fs.readFileSync(p, 'utf8').slice(0, 20000); } catch { return ''; } };

export function tally(votesFile, keyFile) {
  const votes = JSON.parse(fs.readFileSync(votesFile, 'utf8'));
  const key = JSON.parse(fs.readFileSync(keyFile, 'utf8'));
  let w = 0, wo = 0;
  const lines = [];
  for (const [id, side] of Object.entries(votes)) {
    const variant = key[id]?.[side];
    if (!variant) continue;
    variant === 'with' ? w++ : wo++;
    lines.push(`${id}: picked ${side} = ${variant} the skill`);
  }
  return { with: w, without: wo, lines };
}

/* ---------------- CLI ---------------- */

export async function main(args) {
  if (args._[0] === 'tally') {
    const votes = args._[1];
    if (!votes) throw new Error('Usage: det skill-evals tally <votes.json> [--key key.json]');
    const keyFile = args.key || path.join(path.dirname(path.resolve(votes)), 'key.json');
    const t = tally(votes, keyFile);
    t.lines.forEach(l => console.log(l));
    console.log(`\nWith the skill won ${t.with} of ${t.with + t.without} blind votes.`);
    return 0;
  }
  const target = path.resolve(args._[0] || 'evals');
  const files = fs.existsSync(target) && fs.statSync(target).isDirectory() ? fs.readdirSync(target).filter(f => f.endsWith('.json')).map(f => path.join(target, f)) : [target];
  if (!files.length || !fs.existsSync(files[0])) throw new Error(`No eval files found at ${target}. See README: Skill Evals.`);
  const agent = args.agent || DEFAULT_AGENT;
  if (!args.agent) console.log(`Agent: ${agent}\n(This runs your agent CLI for every prompt, twice. Pass --agent "<command with {prompt}>" to use another.)`);
  let failed = 0;
  for (const f of files) {
    console.log(`\n${path.basename(f)}`);
    const { report, outDir } = await runEval(f, { agent, runs: args.runs ? +args.runs : 1, timeoutMs: args.timeout ? +args.timeout * 1000 : undefined, out: args.out, log: s => console.log(s) });
    console.log(`\n  ${report.skill}: checks passed ${pct(report.passWith)} with the skill, ${pct(report.passWithout)} without · loaded in ${pct(report.triggerRate)} of runs`);
    for (const c of report.checks) console.log(`    ${c.id.padEnd(24)} with ${pct(c.with).padStart(4)}  without ${pct(c.without).padStart(4)}  ${c.verdict}`);
    if (report.agentErrors) { console.log(`  ${report.agentErrors} agent runs exited with an error. See ${outDir}/runs/*/transcript.txt`); failed++; }
    console.log(`  Report: ${path.join(outDir, 'report.html')} · Blind vote: ${path.join(outDir, 'vote.html')}`);
  }
  return failed ? 1 : 0;
}
