# design-eng-tools (`det`)

Design-engineering tools that work in any project, with any agent. No accounts, no services, nothing to pay for: it is Node plus (for Eyes Loop) Playwright, running on your machine.

| Command | What it does |
|---|---|
| `det context-pack` | Reads your tokens and components and writes the files agents read: an AGENTS.md section, a project skill, a local MCP server entry, and `.design/context.json`. |
| `det drift-lint` | Flags hard-coded colours, spacing and radii, off-grid values, raw `<button>`s where a `<Button>` exists, and motion mistakes. Names the right token. `--fix` applies exact matches. |
| `det eyes-loop` | Screenshots your page at each breakpoint, compares it with a reference image or page, and reports exact deltas ("padding 20px, reference 16px = space.4") plus a pixel diff. |
| `det mcp` | A small local MCP server so agents can search components and resolve tokens. It runs on your machine when the agent starts it. |
| `det install-skills` | Copies the bundled skills (yours, Emil Kowalski's, Josh Puckett's link-previews) to `~/.claude/skills`. |

## Does it work with my app?

Yes, if your UI is built from code. It reads source files, not a framework:

- **Tokens:** DTCG JSON (any file with `token`, `theme` or `design` in its path) and CSS custom properties, including Tailwind v4 `@theme`. Aliases resolve.
- **Components:** `.tsx`, `.jsx`, `.vue`, `.svelte` and SwiftUI `.swift` files in `components/`, `ui/` or `design-system/` folders (or folders you list). Props come from TypeScript interfaces, destructuring, `defineProps` or `export let`.
- **Lint:** CSS, SCSS, JSX/TSX, Vue, Svelte, HTML, and Tailwind classes (`p-[13px]`, `bg-[#ff5b24]`, `transition-all`).
- **Eyes Loop:** anything a browser can open: a dev server URL, a Storybook story, a static HTML file. Native iOS/Android screens are not covered yet.

Tested on the bundled sample and on an unrelated open-source repo (DialKit: 41 components and 62 tokens found with no configuration).

## Install once, use everywhere

```bash
npm install -g github:neelshha/design-eng-tools   # puts `det` on your PATH
npx playwright install chromium                 # only for eyes-loop, once
det install-skills                              # skills for Claude Code in every project
```

Then, in any project:

```bash
det context-pack        # once, and again after tokens or components change
det drift-lint          # whole repo; or pass changed files
det eyes-loop --url http://localhost:3000/settings --ref design/settings-{w}.png
```

`context-pack` adds `@AGENTS.md` to CLAUDE.md and the `design-system` server to `.mcp.json`, so Claude Code picks everything up. Cursor, Codex and other agents read AGENTS.md and `.mcp.json` too. Commit those files to share them with your team.

## Eyes Loop references

- A PNG: `--ref shot.png`, or one per width with `--ref ref-{w}.png` (`ref-375.png`, `ref-768.png`, `ref-1280.png`).
- A page or URL: `--ref design/settings.html` or `--ref https://staging.example.com/settings`. Add `data-eyes="name"` to key elements in both pages to get exact style deltas.

It writes `.design/eyes/report.html` (side by side and diff) and `report.json` (for agents). Exit code 1 means it failed, so you can put it in CI.

## Configuration (optional)

`det.config.json` at the project root:

```json
{
  "name": "acme-web",
  "grid": 4,
  "maxDurationMs": 300,
  "tokenFiles": ["design/tokens.json"],
  "componentDirs": ["packages/ui/src"],
  "ignore": ["src/legacy/**"],
  "avoid": ["Cards inside cards", { "rule": "No text under 13px", "why": "Fails legibility on mobile" }]
}
```

Set `"grid": 0` if your spacing scale is not on a fixed grid. Silence one line with a `det-ignore` comment on it, or `det-ignore-next-line` above it.

## In CI

```yaml
- run: npm install -g github:neelshha/design-eng-tools
- run: det context-pack --quiet && det drift-lint --max-warnings 50
```

## Rules

Every finding cites a rule ID (DS-1 to DS-3 for components and tokens, MO-1 to MO-6 for motion, VR-1 and VR-2 for verification, PR-1 for process). The motion rules follow Emil Kowalski's published standards. They are written into AGENTS.md with the reason for each, so agents follow them while building, and Drift Lint checks them afterwards.

## Bundled skills

| Folder | Source | License |
|---|---|---|
| `skills/det/` | This project | MIT |
| `skills/emil/` (23 skills) | [emilkowalski/skills](https://github.com/emilkowalski/skills), copied at commit 82d613b (17 Dec 2026), unchanged | MIT, see `skills/emil/LICENSE` |
| `skills/josh/link-previews` | [joshpuckett/skills](https://github.com/joshpuckett/skills), copied at commit d6acb2c (19 Nov 2026), unchanged | MIT, see `skills/josh/LICENSE` |

Josh Puckett's interface-craft bundle (Storyboard Animation, DialKit, Design Critique) is not included. It has no published license and appears to come from his paid course. Get it from Interface Craft instead.

## Development

```bash
npm test                                  # 8 tests, including a real Eyes Loop run
cd examples/acme-web && node ../../bin/det.js drift-lint
```

The sample repo in `examples/acme-web` has deliberate problems so you can see each tool find them.
