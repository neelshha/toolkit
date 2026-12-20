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

Most commands also take --root <dir> (project root, default: current directory)`;

const [cmd, ...rest] = process.argv.slice(2);
const args = parseArgs(rest);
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
if (!run) { console.log(HELP); process.exit(cmd && !['-h', '--help', 'help'].includes(cmd) ? 2 : 0); }
run().then(code => process.exit(code ?? 0), err => { console.error(`det ${cmd}: ${err.message}`); process.exit(2); });
