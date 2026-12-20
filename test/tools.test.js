import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync, spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { parseColor, deltaE } from '../src/color.js';
import { buildContext } from '../src/context-pack.js';
import { callTool } from '../src/mcp-server.js';
import { lintText } from '../src/drift-lint.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const DET = path.join(here, '..', 'bin', 'det.js');
const EXAMPLE = path.join(here, '..', 'examples', 'acme-web');
const copy = () => { const d = fs.mkdtempSync(path.join(os.tmpdir(), 'det-')); fs.cpSync(EXAMPLE, d, { recursive: true }); return d; };

test('colour parsing and distance', () => {
  assert.deepEqual(parseColor('#f53'), { r: 255, g: 85, b: 51, a: 1 });
  assert.equal(parseColor('rgb(20 20 20 / 50%)').a, 0.5);
  assert.ok(deltaE(parseColor('#ff5b24'), parseColor('#ff5c26')) < 0.5);
  assert.ok(deltaE(parseColor('#ff5b24'), parseColor('#141414')) > 30);
});

test('context pack finds DTCG tokens, aliases and components', () => {
  const ctx = buildContext(EXAMPLE);
  const accent = ctx.tokens.find(t => t.name === 'color.accent');
  assert.equal(accent.value, '#ff5b24');
  assert.equal(accent.cssVar, '--color-accent');
  assert.equal(ctx.tokens.find(t => t.name === 'color.focus').aliasOf, 'color.accent');
  assert.equal(ctx.tokens.find(t => t.name === 'space.4').value, '16px');
  assert.deepEqual(ctx.components.map(c => c.name).sort(), ['Button', 'Card', 'Dialog', 'Text']);
  assert.ok(ctx.components.find(c => c.name === 'Button').props.some(p => p.name === 'variant'));
});

test('context pack writes files without clobbering an existing AGENTS.md', () => {
  const d = copy();
  fs.writeFileSync(path.join(d, 'AGENTS.md'), '# Mine\n\nKeep this.\n');
  execFileSync('node', [DET, 'context-pack', d, '--quiet']);
  execFileSync('node', [DET, 'context-pack', d, '--quiet']); // idempotent
  const agents = fs.readFileSync(path.join(d, 'AGENTS.md'), 'utf8');
  assert.match(agents, /Keep this\./);
  assert.equal(agents.match(/context-pack:start/g).length, 1);
  assert.ok(fs.existsSync(path.join(d, '.claude/skills/acme-web-ui/SKILL.md')));
  assert.equal(JSON.parse(fs.readFileSync(path.join(d, '.mcp.json'), 'utf8')).mcpServers['design-system'].command, 'det');
});

test('MCP tools resolve tokens and search components', () => {
  const ctx = buildContext(EXAMPLE);
  assert.equal(callTool(ctx, 'resolve_token', { value: '#ff5c26' }).candidates[0].token, 'color.accent');
  assert.equal(callTool(ctx, 'resolve_token', { value: '16px', kind: 'radius' }).candidates[0].token, 'radius.card');
  assert.equal(callTool(ctx, 'search_components', { query: 'modal dialog' })[0].name, 'Dialog');
});

test('drift lint flags each planted problem', () => {
  const ctx = buildContext(EXAMPLE);
  const tsx = fs.readFileSync(path.join(EXAMPLE, 'src/app/Settings.tsx'), 'utf8');
  const css = fs.readFileSync(path.join(EXAMPLE, 'src/app/settings.css'), 'utf8');
  const rules = [...lintText(tsx, 'src/app/Settings.tsx', ctx).findings, ...lintText(css, 'src/app/settings.css', ctx).findings].map(f => f.rule);
  for (const r of ['component/raw-element', 'space/off-grid', 'color/hardcoded', 'motion/transition-all', 'motion/too-long', 'radius/hardcoded', 'motion/ease-in', 'motion/scale-zero'])
    assert.ok(rules.includes(r), `missing ${r}`);
});

test('drift lint ignores clean code and component internals', () => {
  const ctx = buildContext(EXAMPLE);
  const clean = `.a{padding:var(--space-4);color:var(--color-ink);transition:transform 200ms var(--motion-ease-out)}`;
  assert.equal(lintText(clean, 'x.css', ctx).findings.length, 0);
  const button = fs.readFileSync(path.join(EXAMPLE, 'src/components/Button.tsx'), 'utf8');
  assert.equal(lintText(button, 'src/components/Button.tsx', ctx).findings.filter(f => f.rule === 'component/raw-element').length, 0);
  assert.equal(lintText('<a href="#add">x</a>', 'x.html', ctx).findings.length, 0);
});

test('drift lint --fix replaces exact token matches and exits non-zero while errors remain', () => {
  const d = copy();
  const r = spawnSync('node', [DET, 'drift-lint', '--fix', '--json'], { cwd: d, encoding: 'utf8' });
  assert.equal(r.status, 1);
  assert.ok(JSON.parse(r.stdout).summary.fixed >= 5);
  assert.match(fs.readFileSync(path.join(d, 'src/app/settings.css'), 'utf8'), /background: var\(--color-wash\)/);
});

test('eyes loop reports exact style deltas and passes on identical pages', { timeout: 120000 }, async (t) => {
  try { createRequire(import.meta.url)('playwright'); } catch { return t.skip('playwright not installed'); }
  const { run } = await import('../src/eyes-loop.js');
  const out = fs.mkdtempSync(path.join(os.tmpdir(), 'eyes-'));
  const fail = await run({ url: path.join(EXAMPLE, 'pages/settings.html'), ref: path.join(EXAMPLE, 'design/settings-reference.html'), breakpoints: [375], out, root: EXAMPLE });
  assert.equal(fail.passed, false);
  const props = fail.breakpoints[0].styleDeltas.map(d => d.property);
  assert.ok(props.includes('padding') && props.includes('border-radius') && props.includes('background'));
  const same = await run({ url: path.join(EXAMPLE, 'design/settings-reference.html'), ref: path.join(EXAMPLE, 'design/settings-reference.html'), breakpoints: [375], out });
  assert.equal(same.passed, true);
});

/* ---------- next tools ---------- */
import { parseTs, parseZod, generate, check as fixtureCheck } from '../src/fixtures.js';
import { serve } from '../src/serve.js';
import { run as shiftRun, cls } from '../src/shift-guard.js';
import { runEval, tally, splitCommand } from '../src/skill-evals.js';

const hasPw = () => { try { createRequire(import.meta.url)('playwright'); return true; } catch { return false; } };

test('fixtures parse TypeScript and Zod, and respect schema limits', () => {
  const ts = parseTs(fs.readFileSync(path.join(EXAMPLE, 'src/types/member.ts'), 'utf8')).Member;
  assert.equal(ts.find(f => f.name === 'name').max, 80);
  assert.deepEqual(ts.find(f => f.name === 'role').values, ['Owner', 'Admin', 'Designer', 'Engineer', 'Viewer']);
  assert.equal(ts.find(f => f.name === 'bio').optional, true);
  const z = parseZod(fs.readFileSync(path.join(EXAMPLE, 'src/types/project.schema.ts'), 'utf8')).Project;
  const sets = generate(z, {}, { many: 50 });
  assert.equal(sets.empty.length, 0);
  assert.equal(sets.many.length, 50);
  assert.equal(sets.long[0].title.length, 60);
  assert.equal(sets.long[0].tags.length, 8);
  assert.ok(sets.long[0].tags.every(t => t.length <= 20));
  assert.equal(sets.long[0].progress, 100);
  assert.ok(!('description' in sets.sparse[0]));
  assert.match(sets.rtl[0].title, /[\u0600-\u06FF\u0590-\u05FF]/);
  for (const set of Object.values(sets)) for (const r of set) assert.ok(r.title.length <= 60);
});

test('fixtures check finds overflow with long data and passes with one row', { timeout: 120000 }, async (t) => {
  if (!hasPw()) return t.skip('playwright not installed');
  const d = copy();
  execFileSync('node', [DET, 'fixtures', 'src/types/member.ts'], { cwd: d });
  const srv = await serve(d);
  try {
    const rep = await fixtureCheck({ url: `${srv.url}/pages/team.html`, sets: ['one', 'long'], widths: [320], out: path.join(d, 'out') });
    const one = rep.results.find(r => r.set === 'one'), long = rep.results.find(r => r.set === 'long');
    assert.equal(one.issues.length, 0);
    assert.ok(long.issues.some(i => i.kind === 'page-overflow'));
    assert.ok(long.issues.some(i => i.kind === 'text-clipped' && /email/.test(i.element)));
  } finally { await srv.close(); }
});

test('shift guard scores shifts, names causes, and passes the fixed page', { timeout: 180000 }, async (t) => {
  assert.equal(cls([{ t: 0, value: 0.1 }, { t: 500, value: 0.05 }, { t: 3000, value: 0.02 }]), 0.15);
  if (!hasPw()) return t.skip('playwright not installed');
  const srv = await serve(EXAMPLE, { delays: [{ match: '/hero.svg', ms: 900 }] });
  try {
    const out = fs.mkdtempSync(path.join(os.tmpdir(), 'shift-'));
    const rep = await shiftRun({ urls: [`${srv.url}/pages/pricing.html`, `${srv.url}/pages/pricing-fixed.html`], widths: [390], out });
    const [broken, fixed] = rep.pages.map(p => p.runs[0]);
    assert.ok(broken.cls > 0.1, `expected shifts, got ${broken.cls}`);
    const causes = broken.shifts.flatMap(s => s.sources.map(x => x.cause));
    assert.ok(causes.includes('media') && causes.includes('inserted'), causes.join(','));
    assert.equal(fixed.cls, 0);
    assert.ok(fs.existsSync(path.join(out, broken.video)));
  } finally { await srv.close(); }
});

test('skill evals compare with and without, flag defaults, and tally blind votes', async () => {
  assert.deepEqual(splitCommand(`node "my agent.js" {prompt} --x 'a b'`), ['node', 'my agent.js', '{prompt}', '--x', 'a b']);
  const out = fs.mkdtempSync(path.join(os.tmpdir(), 'evals-'));
  const { report } = await runEval(path.join(EXAMPLE, 'evals/animate.json'), { agent: `node ${path.join(here, 'fake-agent.js')} {prompt}`, out });
  const by = Object.fromEntries(report.checks.map(c => [c.id, c]));
  assert.equal(by['no-ease-in'].verdict, 'helps');
  assert.equal(by['animates-transform'].verdict, 'no effect: already default (cut candidate)');
  assert.equal(report.triggerRate, 1);
  const key = JSON.parse(fs.readFileSync(path.join(out, 'key.json'), 'utf8'));
  const id = Object.keys(key)[0];
  const withSide = key[id].A === 'with' ? 'A' : 'B';
  fs.writeFileSync(path.join(out, 'votes.json'), JSON.stringify({ [id]: withSide }));
  assert.equal(tally(path.join(out, 'votes.json'), path.join(out, 'key.json')).with, 1);
});
