#!/usr/bin/env node
import { parseArgs } from '../src/args.js';

const HELP = `det: design-engineering tools

Usage
  det context-pack [dir]            Write AGENTS.md section, skill, MCP config and .design/context.json
  det drift-lint [dir|files...]     Find hard-coded values, raw elements and motion problems
        --json  --fix  --max-warnings <n>
  det eyes-loop --url <url|file> --ref <png|html|url> [--breakpoints 375,768,1280]
        [--threshold 0.5] [--out .design/eyes]
  det mcp [dir]                     Run the design-system MCP server on stdio (local, no account)
  det install-skills [--project] [--dir <path>] [--only a,b] [--force]
                                    Copy bundled skills to ~/.claude/skills (or this repo)

Options shared by all: --root <dir> (project root, default: current directory)`;

const [cmd, ...rest] = process.argv.slice(2);
const args = parseArgs(rest);
const run = {
  'context-pack': () => import('../src/context-pack.js').then(m => m.main(args)),
  'drift-lint': () => import('../src/drift-lint.js').then(m => m.main(args)),
  'eyes-loop': () => import('../src/eyes-loop.js').then(m => m.main(args)),
  'mcp': () => import('../src/mcp-server.js').then(m => m.main(args)),
  'install-skills': () => import('../src/install-skills.js').then(m => m.main(args)),
}[cmd];
if (!run) { console.log(HELP); process.exit(cmd && !['-h', '--help', 'help'].includes(cmd) ? 2 : 0); }
run().then(code => process.exit(code ?? 0), err => { console.error(`det ${cmd}: ${err.message}`); process.exit(2); });
