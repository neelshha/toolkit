#!/usr/bin/env node
import { parseArgs } from '../src/args.js';

const HELP = `det: design-engineering tools

Usage
  det context-pack [dir]            Write AGENTS.md section, skill, MCP config and .design/context.json
  det drift-lint [dir|files...]     Find hard-coded values, raw elements and motion problems
        --json  --fix  --max-warnings <n>
  det eyes-loop --url <url|file> --ref <png|html|url> [--breakpoints 375,768,1280]
        [--threshold 0.5] [--tolerance 24] [--out .design/eyes]
  det fixtures <schema file> [--type Name] [--many 1000]
                                    Write worst-case data sets (empty, one, long, many, rtl, sparse)
  det fixtures check --url <page> [--serve <dir>] [--sets ...] [--widths 320,640]
                                    Load the page with each set and report what breaks
  det shift-guard --url <page> [--serve <dir>] [--widths 390,1440] [--threshold 0.1]
                                    Find layout shifts on a slow network, name the cause, record video
  det skill-evals [evals dir] [--agent "<command with {prompt}>"] [--runs 1]
                                    Run prompts with and without each skill and grade the results
  det skill-evals tally <votes.json>  Reveal which side won the blind votes
  det a11y --url <page> [--serve <dir>] [--widths 1280] [--update-baseline] [--no-keyboard]
                                    axe-core scan plus a keyboard pass; fails only on issues new since the baseline
  det adoption [dir] [--min <percent>] [--min-copies 3]
                                    How much UI uses system components, and repeated one-offs worth promoting
  det motion --url <page> --actions "click:#open,hover:.card" [--serve <dir>] [--no-video]
                                    Capture every animation, check timing, interrupt each halfway, check reduced motion
  det mcp [dir]                     Run the design-system MCP server on stdio (local, no account)
  det install-skills [--project] [--dir <path>] [--only a,b] [--force]
                                    Copy bundled skills to ~/.claude/skills (or this repo)

Most commands also take --root <dir> (project root, default: current directory) and --json.
Set DET_DEBUG=1 to see full errors.`;

// Output piped into `head` or a closed pager is not an error.
for (const s of [process.stdout, process.stderr]) s.on('error', e => { if (e.code === 'EPIPE') process.exit(0); });
process.on('SIGINT', () => { process.stderr.write('\nStopped.\n'); process.exit(130); });

const [cmd, ...rest] = process.argv.slice(2);
let args;
const die = (err) => {
  const msg = String(err?.message ?? err).split('\n')[0].replace(/\x1b\[[0-9;]*m/g, '');
  console.error(`det ${cmd}: ${msg}`);
  if (process.env.DET_DEBUG && err?.stack) console.error(err.stack);
  else if (err?.name !== 'UsageError') console.error('(Set DET_DEBUG=1 for the full error.)');
  process.exit(2);
};
process.on('uncaughtException', die);
process.on('unhandledRejection', die);
try { args = parseArgs(rest); } catch (e) { die(e); }
const run = {
  'context-pack': () => import('../src/context-pack.js').then(m => m.main(args)),
  'drift-lint': () => import('../src/drift-lint.js').then(m => m.main(args)),
  'eyes-loop': () => import('../src/eyes-loop.js').then(m => m.main(args)),
  'fixtures': () => import('../src/fixtures.js').then(m => m.main(args)),
  'shift-guard': () => import('../src/shift-guard.js').then(m => m.main(args)),
  'skill-evals': () => import('../src/skill-evals.js').then(m => m.main(args)),
  'a11y': () => import('../src/a11y.js').then(m => m.main(args)),
  'adoption': () => import('../src/adoption.js').then(m => m.main(args)),
  'motion': () => import('../src/motion.js').then(m => m.main(args)),
  'mcp': () => import('../src/mcp-server.js').then(m => m.main(args)),
  'install-skills': () => import('../src/install-skills.js').then(m => m.main(args)),
}[cmd];
if (!run || args.help || args._[0] === 'help') {
  console.log(HELP);
  process.exit(!run && cmd && !['-h', '--help', 'help'].includes(cmd) ? 2 : 0);
}
run().then(code => {
  process.exitCode = code ?? 0;
  // Let stdout drain before exiting (large --json output into a pipe).
  if (process.stdout.writableLength) process.stdout.once('drain', () => process.exit(process.exitCode)); else process.exit(process.exitCode);
}, die);
