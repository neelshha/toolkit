// Stress tests: bad input, hostile files, huge inputs, fuzzed protocols and
// hostile pages. The rule under test: every tool either works or fails with one
// clear line and exit code 2. No stack traces, no hangs, no lost user files.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn, spawnSync, execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { serve } from '../src/serve.js';
import { parseJsonSchema, parseTs, generate } from '../src/fixtures.js';
import { parseActions } from '../src/motion.js';
import { prepareOutDir, validateSpec } from '../src/skill-evals.js';
import { globToRe } from '../src/scan.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const DET = path.join(here, '..', 'bin', 'det.js');
const EXAMPLE = path.join(here, '..', 'examples', 'acme-web');
const tmp = (name = 'det-stress-') => fs.mkdtempSync(path.join(os.tmpdir(), name));
const copy = () => { const d = tmp(); fs.cpSync(EXAMPLE, d, { recursive: true }); return d; };
const det = (args, { cwd = os.tmpdir(), timeout = 60000, input } = {}) => spawnSync(process.execPath, [DET, ...args], { cwd, encoding: 'utf8', timeout, input, maxBuffer: 256 * 1024 * 1024, env: { ...process.env, DET_DEBUG: '' } });
const hasBrowser = (() => { try { createRequire(import.meta.url)('playwright'); return true; } catch { return false; } })();

// A clean failure: exit 2, one line on stderr, no stack trace.
function assertClean(r, re, label) {
  assert.equal(r.status, 2, `${label}: expected exit 2, got ${r.status}\n${r.stdout}\n${r.stderr}`);
  assert.doesNotMatch(r.stderr, /^\s+at /m, `${label}: printed a stack trace\n${r.stderr}`);
  assert.ok(r.stderr.trim().split('\n').length <= 2, `${label}: more than one error line\n${r.stderr}`);
  if (re) assert.match(r.stderr, re, label);
}

test('bad flags and arguments fail with one clean line', () => {
  const d = copy();
  fs.writeFileSync(path.join(d, 'a.ts'), 'interface A { x: string }');
  fs.writeFileSync(path.join(d, 'afile'), 'x');
  const cases = [
    [['context-pack', path.join(d, 'no/such/folder')], /not found/],
    [['drift-lint', 'nope.css', '--root', d], /not found|No such/i],
    [['drift-lint', '--root', d, '--max-warnings', 'abc'], /--max-warnings/],
    [['adoption', d, '--min', '200'], /--min/],
    [['adoption', d, '--min-copies', '1'], /--min-copies/],
    [['fixtures', 'a.ts', '--many', '-5'], /--many/],
    [['fixtures', 'a.ts', '--many'], /--many/],
    [['fixtures', 'a.ts', '--type', 'Nope'], /No type Nope/],
    [['fixtures', 'missing.ts'], /not found/],
    [['fixtures', 'check', '--url'], /--url needs a value/],
    [['fixtures', 'check', '--url', 'page.html'], /not a full URL/],
    [['fixtures', 'check', '--url', 'http://x', '--widths', '10'], /--widths/],
    [['fixtures', 'check', '--url', 'http://x', '--sets', 'huge'], /unknown value/],
    [['a11y', '--url'], /--url needs a value/],
    [['a11y', '--url', 'x.html'], /not a full URL/],
    [['shift-guard', '--url', 'x.html'], /not a full URL/],
    [['shift-guard', '--url', 'http://x', '--cpu', '99'], /--cpu/],
    [['shift-guard', '--serve'], /--url|--serve/],
    [['eyes-loop', '--url', 'missing.html', '--ref', 'missing.png'], /not found/],
    [['eyes-loop', '--url', 'http://x'], /--ref/],
    [['eyes-loop', '--url', 'http://x', '--ref', 'http://y', '--threshold', 'lots'], /--threshold/],
    [['motion', '--url', 'http://x'], /--actions/],
    [['motion', '--url', 'http://x', '--actions', 'jump:#a'], /Unknown action/],
    [['motion', '--url', 'http://x', '--actions', 'wait:99999'], /wait takes/],
    [['motion', '--url', 'http://x', '--actions', 'click:'], /needs a selector/],
    [['skill-evals', 'missing.json'], /No eval files/],
    [['skill-evals', 'tally'], /Usage/],
    [['install-skills', '--dir', path.join(d, 'afile')], /Not a folder/],
    [['install-skills', '--dir', path.join(d, 'sk'), '--only', 'nope'], /no skill or group/],
    [['mcp', path.join(d, 'nope')], /not found/],
  ];
  for (const [args, re] of cases) assertClean(det(args, { cwd: d }), re, args.join(' '));
  // A typo must never create folders.
  assert.ok(!fs.existsSync(path.join(d, 'no')));
});

test('malformed config and token files are reported, not crashed on', () => {
  const bad = [
    ['det.config.json', '{ nope', /not valid JSON/],
    ['det.config.json', '{"ignore": 5}', /ignore/],
    ['det.config.json', '{"tokenFiles": ["missing.json"]}', /missing\.json|not found/],
  ];
  for (const [file, text, re] of bad) {
    const d = copy();
    fs.writeFileSync(path.join(d, file), text);
    assertClean(det(['context-pack', d]), re, `${file}: ${text}`);
  }
  // An .mcp.json det cannot safely edit is left alone, with a note; the rest is still written.
  for (const text of ['null', '{"mcpServers": []}', '{ broken']) {
    const d = copy();
    fs.writeFileSync(path.join(d, '.mcp.json'), text);
    const r = det(['context-pack', d]);
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /\.mcp\.json.*skipped/);
    assert.equal(fs.readFileSync(path.join(d, '.mcp.json'), 'utf8'), text);
    assert.ok(fs.existsSync(path.join(d, '.design', 'context.json')));
  }
  // A config with a BOM is fine.
  const d = copy();
  const cfg = path.join(d, 'det.config.json');
  fs.writeFileSync(cfg, '\uFEFF' + fs.readFileSync(cfg, 'utf8'));
  assert.equal(det(['context-pack', d]).status, 0);
});

test('context-pack does not eat AGENTS.md when its end marker is missing', () => {
  const d = copy();
  const agents = path.join(d, 'AGENTS.md');
  det(['context-pack', d]);
  const text = fs.readFileSync(agents, 'utf8');
  const start = text.indexOf('<!--');
  const broken = text.slice(0, start) + text.slice(start).split('\n').slice(0, 2).join('\n') + '\nMY OWN NOTES THAT MUST SURVIVE\n';
  fs.writeFileSync(agents, broken);
  det(['context-pack', d]);
  assert.match(fs.readFileSync(agents, 'utf8'), /MY OWN NOTES THAT MUST SURVIVE/);
});

test('hostile files: binary, FIFO, CRLF, BOM, unicode paths, deep nesting', { timeout: 60000 }, () => {
  const d = copy();
  const css = path.join(d, 'src', 'ñame with spaces');
  fs.mkdirSync(css, { recursive: true });
  fs.writeFileSync(path.join(css, 'crlf.css'), '\uFEFF.a {\r\n  color: #ff5b25;\r\n}\r\n');
  fs.writeFileSync(path.join(css, 'bin.css'), Buffer.from([0, 1, 2, 0, 255, 254, 0]));
  if (process.platform !== 'win32') { try { execFileSync('mkfifo', [path.join(css, 'pipe.css')]); } catch { } }
  // 200-deep token nesting.
  let deep = { $value: '#000', $type: 'color' };
  for (let i = 0; i < 200; i++) deep = { [`n${i}`]: deep };
  fs.writeFileSync(path.join(d, 'deep.tokens.json'), JSON.stringify(deep));
  for (const args of [['context-pack', d], ['drift-lint', '--root', d], ['adoption', d]]) {
    const r = det(args, { timeout: 30000 });
    assert.ok(r.status === 0 || r.status === 1, `${args[0]}: exit ${r.status}\n${r.stderr}`);
    assert.doesNotMatch(r.stderr, /^\s+at /m, args[0]);
  }
  const lint = det(['drift-lint', '--root', d, '--json']);
  assert.match(lint.stdout, /crlf\.css/, 'CRLF file with BOM is linted');
});

test('huge inputs finish inside a time budget', { timeout: 120000 }, () => {
  const d = copy();
  const lines = [':root{'];
  for (let i = 0; i < 20000; i++) lines.push(`  --gen-${i}: #${(i * 2654435761 % 0xffffff).toString(16).padStart(6, '0')};`);
  lines.push('}');
  for (let i = 0; i < 10000; i++) lines.push(`.c${i}{color:#${(i * 40503 % 0xffffff).toString(16).padStart(6, '0')};padding:${i % 37}px}`);
  fs.writeFileSync(path.join(d, 'src', 'big.css'), lines.join('\n'));
  // 40k tags in one component.
  fs.writeFileSync(path.join(d, 'src', 'Big.jsx'), `export const Big = () => (<div>${'<span className="x">a</span>'.repeat(40000)}</div>);\n`);
  let t = Date.now();
  assert.equal(det(['context-pack', d], { timeout: 60000 }).status, 0);
  assert.ok(Date.now() - t < 30000, `context-pack took ${Date.now() - t} ms`);
  t = Date.now();
  const lint = det(['drift-lint', '--root', d, '--json'], { timeout: 90000 });
  assert.ok(lint.status === 0 || lint.status === 1, lint.stderr);
  assert.ok(Date.now() - t < 60000, `drift-lint took ${Date.now() - t} ms`);
  t = Date.now();
  assert.ok([0, 1].includes(det(['adoption', d], { timeout: 60000 }).status));
  assert.ok(Date.now() - t < 30000, `adoption took ${Date.now() - t} ms`);
});

test('glob patterns match the way people expect', () => {
  const m = (g, p) => globToRe(g).test(p);
  assert.ok(m('pages/**', 'pages/a/b.html'));
  assert.ok(m('**/*.html', 'a/b/c.html'));
  assert.ok(m('src/*.c?s', 'src/a.css'));
  assert.ok(!m('src/*.css', 'src/x/a.css'));
  assert.ok(!m('a.b', 'axb'));
});

test('MCP server answers every malformed line and stays up', async () => {
  const d = copy();
  det(['context-pack', d]);
  const child = spawn(process.execPath, [DET, 'mcp', d], { stdio: ['pipe', 'pipe', 'pipe'] });
  const lines = [
    'null', '[]', '42', '"str"', '{', '{"jsonrpc":"2.0"}', '{"jsonrpc":"2.0","id":{},"method":"x"}',
    '{"jsonrpc":"2.0","id":1,"method":5}', '{"jsonrpc":"2.0","id":2,"method":"nope"}',
    '{"jsonrpc":"2.0","id":3,"method":"tools/call","params":{"name":"nope"}}',
    '{"jsonrpc":"2.0","id":4,"method":"tools/call","params":{"name":"resolve_token","arguments":{}}}',
    '{"jsonrpc":"2.0","id":5,"method":"tools/call","params":{"name":"resolve_token","arguments":{"value":"#ff5b24","kind":"(a+)+$"}}}',
    '{"jsonrpc":"2.0","id":6,"method":"tools/call","params":{"name":"get_component","arguments":{"name":null}}}',
    'x'.repeat(2_000_000),
    '{"jsonrpc":"2.0","id":99,"method":"tools/list"}',
  ];
  let out = '';
  child.stdout.on('data', b => { out += b; });
  child.stdin.write(lines.join('\n') + '\n');
  const deadline = Date.now() + 15000;
  while (!/"id":99/.test(out) && Date.now() < deadline) await new Promise(r => setTimeout(r, 50));
  child.kill();
  const replies = out.trim().split('\n').map(l => JSON.parse(l));
  assert.ok(replies.some(r => r.id === 99 && r.result?.tools?.length), 'still answers after the fuzz');
  assert.ok(replies.filter(r => r.error).length >= 8, `errors returned: ${replies.filter(r => r.error).length}`);
  assert.ok(replies.some(r => r.id === 5 && r.result), 'a regex-looking kind is treated literally');
});

test('static server rejects bad paths and survives', async () => {
  const d = tmp();
  fs.mkdirSync(path.join(d, 'sub'));
  fs.writeFileSync(path.join(d, 'index.html'), 'hi');
  const s = await serve(d);
  try {
    const status = async p => (await fetch(s.url + p)).status;
    assert.equal(await status('/'), 200);
    assert.equal(await status('/%E0%A4%A'), 400);
    assert.equal(await status('/%00'), 400);
    assert.ok([403, 404].includes(await status('/..%2f..%2fetc/passwd')));
    assert.equal(await status('/sub/'), 404);
    assert.equal(await status('/' + 'a'.repeat(5000)), 404);
    assert.equal((await fetch(s.url, { method: 'POST' })).status, 405);
    assert.equal(await status('/'), 200);
  } finally { await s.close(); }
});

test('fixtures survive extreme and broken schemas', () => {
  assert.throws(() => parseJsonSchema(null), /must contain an object/);
  const huge = parseJsonSchema({ type: 'object', properties: { bio: { type: 'string', maxLength: 1e9 }, tags: { type: 'array', maxItems: 1e9, items: { type: 'string' } }, kind: { enum: 'x' } } }, 'H');
  const sets = generate(huge.H, huge);
  assert.ok(sets.long[0].bio.length <= 10000);
  assert.ok(sets.long[0].tags.length <= 100);
  // Self-referencing schema terminates and stays small.
  const rec = parseJsonSchema({ type: 'object', properties: { kids: { type: 'array', items: { $ref: '#/$defs/N' } } }, $defs: { N: { type: 'object', properties: { kids: { type: 'array', items: { $ref: '#/$defs/N' } } } } } }, 'R');
  assert.ok(JSON.stringify(generate(rec.R, rec)).length < 5e6);
  // One-line and nested TypeScript.
  const ts = parseTs('interface A { x: string; y?: number } type B = { a: { b: string }; c: "p" | "q" }');
  assert.deepEqual(ts.A.map(f => f.name), ['x', 'y']);
  assert.equal(ts.B.find(f => f.name === 'c').type, 'enum');
  // A field named __proto__ is a plain key.
  const proto = parseJsonSchema({ type: 'object', properties: { ['__proto__']: { type: 'string' } } }, 'P');
  const rec0 = generate(proto.P, proto).one[0];
  assert.ok(Object.hasOwn(rec0, '__proto__'));
  assert.equal(Object.getPrototypeOf(rec0), Object.prototype);
});

test('motion actions parse escapes and reject nonsense', () => {
  assert.equal(parseActions('click:a\\,b~press:Escape')[0].arg, 'a,b');
  assert.throws(() => parseActions('click:#a~press:x~press:y'), /more than one ~/);
  assert.throws(() => parseActions(Array(31).fill('press:a').join(',')), /at most 30/);
});

test('skill-evals never deletes a folder it did not make', () => {
  const project = tmp();
  fs.writeFileSync(path.join(project, 'keep.txt'), 'precious');
  assert.throws(() => prepareOutDir(project, project), /Refusing/);
  assert.throws(() => prepareOutDir(path.dirname(project), project), /Refusing/);
  assert.throws(() => prepareOutDir(os.homedir(), project), /Refusing/);
  const other = path.join(project, 'other'); fs.mkdirSync(other); fs.writeFileSync(path.join(other, 'x'), '1');
  assert.throws(() => prepareOutDir(other, project), /did not write/);
  assert.equal(fs.readFileSync(path.join(other, 'x'), 'utf8'), '1');
  const ours = path.join(project, 'ours'); fs.mkdirSync(ours); fs.writeFileSync(path.join(ours, 'report.json'), '{}'); fs.writeFileSync(path.join(ours, 'key.json'), '{}');
  prepareOutDir(ours, project);
  assert.ok(fs.existsSync(path.join(ours, 'runs')) && !fs.existsSync(path.join(ours, 'report.json')));
  assert.equal(fs.readFileSync(path.join(project, 'keep.txt'), 'utf8'), 'precious');
  assert.throws(() => validateSpec({}, 'e.json'), /skill/);
  assert.throws(() => validateSpec({ skill: 's', prompts: [{ prompt: 'p', checks: [{ mustMatch: '(' }] }] }, 'e.json'), /regular expression/);
});

test('skill-evals: prompts stay literal, output is capped, timeouts kill the whole agent', { timeout: 90000 }, () => {
  const d = tmp();
  fs.mkdirSync(path.join(d, 'skills', 'x'), { recursive: true });
  fs.writeFileSync(path.join(d, 'skills', 'x', 'SKILL.md'), '---\nname: x\n---\nhi\n');
  fs.writeFileSync(path.join(d, 'ev.json'), JSON.stringify({ skill: 'skills/x', prompts: [{ id: 'a', prompt: 'cost $& and $1', checks: [] }] }));
  fs.writeFileSync(path.join(d, 'echo.cjs'), 'console.log(process.argv.slice(2).join(" "))');
  fs.writeFileSync(path.join(d, 'big.cjs'), 'process.stdout.write("x".repeat(25e6))');
  fs.writeFileSync(path.join(d, 'spawner.cjs'), `const c=require('child_process').spawn('sleep',['300'],{stdio:'ignore'});require('fs').writeFileSync(${JSON.stringify(path.join(d, 'pid'))},String(c.pid));setInterval(()=>{},1000)`);
  det(['skill-evals', 'ev.json', '--agent', `node ${path.join(d, 'echo.cjs')} {prompt}`, '--out', 'o1'], { cwd: d });
  assert.match(fs.readFileSync(path.join(d, 'o1/runs/a-1-with/transcript.txt'), 'utf8'), /cost \$& and \$1/);
  det(['skill-evals', 'ev.json', '--agent', `node ${path.join(d, 'big.cjs')} {prompt}`, '--out', 'o2'], { cwd: d });
  assert.ok(fs.statSync(path.join(d, 'o2/runs/a-1-with/transcript.txt')).size < 11 * 1024 * 1024);
  if (process.platform !== 'win32') {
    const r = det(['skill-evals', 'ev.json', '--agent', `node ${path.join(d, 'spawner.cjs')} {prompt}`, '--out', 'o3', '--timeout', '1'], { cwd: d, timeout: 60000 });
    assert.equal(r.status, 1);
    const pid = +fs.readFileSync(path.join(d, 'pid'), 'utf8');
    let alive = true;
    for (let i = 0; i < 40 && alive; i++) { try { process.kill(pid, 0); spawnSync('sleep', ['0.1']); } catch { alive = false; } }
    assert.ok(!alive, 'the agent\'s child process was left running');
  }
});

test('hostile pages: CSP, polling, very tall, navigating, JSON', { skip: !hasBrowser && 'Playwright not installed', timeout: 240000 }, () => {
  const d = tmp();
  const page = (name, html) => fs.writeFileSync(path.join(d, name), html);
  page('csp.html', `<!DOCTYPE html><html lang="en"><head><meta http-equiv="Content-Security-Policy" content="default-src 'self'; script-src 'self'; style-src 'self'"><title>CSP</title></head><body><main><button id="b">Go</button></main></body></html>`);
  page('busy.html', `<!DOCTYPE html><html lang="en"><head><title>Busy</title></head><body><main><p>polling</p></main><script>setInterval(()=>fetch('busy.html?'+Math.random()),200)</script></body></html>`);
  page('tall.html', `<!DOCTYPE html><html lang="en"><head><title>Tall</title></head><body><main><div style="height:70000px;background:linear-gradient(red,blue)">tall</div></main></body></html>`);
  page('amd.html', `<!DOCTYPE html><html lang="en"><head><title>AMD</title><script>window.define=function(){};window.define.amd={};</script></head><body><main><p>x</p></main></body></html>`);
  page('nav.html', `<!DOCTYPE html><html lang="en"><head><title>Nav</title></head><body><main><a id="go" href="tall.html">go</a></main></body></html>`);
  fs.writeFileSync(path.join(d, 'data.json'), '{"a":1}');
  const o = n => ['--out', path.join(d, 'out', n)];
  const ok = (r, label) => { assert.ok([0, 1].includes(r.status), `${label}: exit ${r.status}\n${r.stderr}`); };
  ok(det(['a11y', '--serve', d, '--url', 'csp.html', '--no-keyboard', ...o('a')], { timeout: 60000 }), 'a11y on a strict CSP page');
  ok(det(['a11y', '--serve', d, '--url', 'amd.html', '--no-keyboard', ...o('b')], { timeout: 60000 }), 'a11y on an AMD page');
  const t = Date.now();
  ok(det(['a11y', '--serve', d, '--url', 'busy.html', '--no-keyboard', ...o('c')], { timeout: 60000 }), 'a11y on a page that polls');
  assert.ok(Date.now() - t < 30000, 'polling page did not hang');
  ok(det(['eyes-loop', '--url', path.join(d, 'tall.html'), '--ref', path.join(d, 'csp.html'), '--breakpoints', '375', ...o('d')], { timeout: 90000 }), 'eyes-loop on a 70,000px page');
  ok(det(['eyes-loop', '--url', path.join(d, 'csp.html'), '--ref', path.join(d, 'csp.html'), '--breakpoints', '375', ...o('e')], { timeout: 60000 }), 'eyes-loop on a strict CSP page');
  assertClean(det(['a11y', '--serve', d, '--url', 'data.json', ...o('f')], { timeout: 60000 }), /not an HTML page/, 'a11y on JSON');
  assertClean(det(['a11y', '--serve', d, '--url', 'missing.html', ...o('g')], { timeout: 60000 }), /404/, 'a11y on a 404');
  assertClean(det(['motion', '--serve', d, '--url', 'nav.html', '--actions', 'click:#go', '--no-video', ...o('h')], { timeout: 60000 }), /navigated/, 'motion on a link');
  assertClean(det(['motion', '--serve', d, '--url', 'csp.html', '--actions', 'click:#nope', '--no-video', ...o('i')], { timeout: 60000 }), /no element matches/, 'motion with a missing element');
  const bad = path.join(d, 'bad.png'); fs.writeFileSync(bad, 'not a png');
  assertClean(det(['eyes-loop', '--url', path.join(d, 'csp.html'), '--ref', bad, '--breakpoints', '375', ...o('j')], { timeout: 60000 }), /could not be decoded/, 'eyes-loop with a corrupt reference');
});
