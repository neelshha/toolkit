# design-eng-tools (`det`)

Design-engineering tools that work in any project, with any agent. No accounts, no services, nothing to pay for: it is Node, plus Playwright for the tools that open a browser, running on your machine. The one npm dependency is axe-core (MPL-2.0, free).

| Command | What it does |
|---|---|
| `det context-pack` | Reads your tokens and components and writes the files agents read: an AGENTS.md section, a project skill, a local MCP server entry, and `.design/context.json`. |
| `det drift-lint` | Flags hard-coded colours, spacing and radii, off-grid values, raw `<button>`s where a `<Button>` exists, and motion mistakes. Names the right token. `--fix` applies exact matches. |
| `det eyes-loop` | Screenshots your page at each breakpoint, compares it with a reference image or page, and reports exact deltas ("padding 20px, reference 16px = space.4") plus a pixel diff. |
| `det fixtures` | Reads a TypeScript type, Zod schema or JSON Schema and writes realistic worst-case data sets: empty, one, long (every field at its limit), many (1,000 rows), right-to-left and sparse. `det fixtures check` loads your page with each set at 320px and at 200% zoom and reports overflow, cut-off text and missing empty states. |
| `det shift-guard` | Loads pages on a slow network with the cache off and a slowed CPU, records every layout shift, names the element and the cause (unsized image, content inserted above, font swap) with the fix, and saves a video of each load. |
| `det skill-evals` | Runs prompts through your agent in fresh copies of the project, with and without a skill, grades the files it writes, flags rules that change nothing, and builds a blind A/B voting page. |
| `det a11y` | Runs axe-core (WCAG 2.2 AA) plus a keyboard pass (visible focus, focus traps), suggests the nearest passing colour token for contrast failures, and keeps a baseline so CI fails only on new issues. |
| `det adoption` | Maps how much of the UI uses your components versus raw elements that have a system equivalent, file by file, finds repeated one-off markup worth promoting to a component, and lists unused components. |
| `det motion` | Drives the page through your actions, catches every animation, checks duration, easing, scale(0) and layout properties, interrupts each one halfway to see if it jumps, checks reduced motion, and records a quarter-speed video. |
| `det mcp` | A small local MCP server so agents can search components and resolve tokens. It runs on your machine when the agent starts it. |
| `det install-skills` | Copies the bundled skills (yours, Emil Kowalski's, Josh Puckett's link-previews) to `~/.claude/skills`. |

## Does it work with my app?

Yes, if your UI is built from code. It reads source files, not a framework:

- **Tokens:** DTCG JSON (any file with `token`, `theme` or `design` in its path) and CSS custom properties, including Tailwind v4 `@theme`. Aliases resolve.
- **Components:** `.tsx`, `.jsx`, `.vue`, `.svelte` and SwiftUI `.swift` files in `components/`, `ui/` or `design-system/` folders (or folders you list). Props come from TypeScript interfaces, destructuring, `defineProps` or `export let`.
- **Lint:** CSS, SCSS, JSX/TSX, Vue, Svelte, HTML, and Tailwind classes (`p-[13px]`, `bg-[#ff5b24]`, `transition-all`).
- **Browser tools** (Eyes Loop, Fixtures check, Shift Guard, A11y Gate, Motion Inspector): anything a browser can open: a dev server URL, a Storybook story, a static HTML file. Native iOS/Android screens are not covered yet.

Tested on the bundled sample (which has deliberate problems for every tool) and on an unrelated open-source repo (DialKit: 41 components and 62 tokens found with no configuration).

## Install once, use everywhere

```bash
npm install -g github:neelshha/design-eng-tools   # puts `det` on your PATH
npx playwright install chromium                 # once, for the browser tools
det install-skills                              # skills for Claude Code in every project
```

Then, in any project:

```bash
det context-pack        # once, and again after tokens or components change
det drift-lint          # whole repo; or pass changed files
det eyes-loop --url http://localhost:3000/settings --ref design/settings-{w}.png
```

`context-pack` adds `@AGENTS.md` to CLAUDE.md and the `design-system` server to `.mcp.json`, so Claude Code picks everything up. Cursor and Codex read AGENTS.md too; to give them the MCP tools, add the same command (`det mcp .`) to their own MCP settings (`.cursor/mcp.json` for Cursor, `~/.codex/config.toml` for Codex). Commit the files to share them with your team.

## Eyes Loop references

- A PNG: `--ref shot.png`, or one per width with `--ref ref-{w}.png` (`ref-375.png`, `ref-768.png`, `ref-1280.png`).
- A page or URL: `--ref design/settings.html` or `--ref https://staging.example.com/settings`. Add `data-eyes="name"` to key elements in both pages to get exact style deltas.

It writes `.design/eyes/report.html` (side by side and diff) and `report.json` (for agents). Exit code 1 means it failed, so you can put it in CI.

## Worst-case Fixtures

```bash
det fixtures src/types/member.ts            # or a Zod file, or a JSON Schema
det fixtures check --url http://localhost:3000/team
det fixtures check --serve . --url /pages/team.html   # serve a folder instead
```

Limits come from the schema: Zod `.max(80)`, JSON Schema `maxLength`, or a `// max 80` comment in a TypeScript interface. Long values stay realistic (a long hyphenated name, a long but valid email), never random characters. Files go to `.design/fixtures/<Type>.json` with one key per set.

Your app reads the set from the URL: `new URLSearchParams(location.search).get('fixture')`. Add `.design/fixtures/det-fixtures.js` in development for a floating switcher. Mark your empty state with `data-empty-state` so the check can find it.

## Shift Guard

```bash
det shift-guard --url http://localhost:3000/pricing,http://localhost:3000/ --widths 390,1440
```

Throttling only applies to http(s) pages, so point it at a dev server or use `--serve <dir>`. Scores use the standard layout-shift (CLS) method: 0.1 or less is good. It writes `.design/shifts/report.html` with a video per page and width. Run it before and after a fix to keep both videos. The rule: fix the cause, and never fade content in to hide a shift.

## Skill Evals

Write an eval file per skill, for example `evals/animate.json`:

```json
{
  "skill": ".claude/skills/animate",
  "prompts": [{
    "id": "menu-open",
    "prompt": "Add an open and close animation to the settings menu in src/app/menu.css.",
    "checks": [
      { "id": "no-ease-in", "file": "src/app/menu.css", "mustNotMatch": "ease-in(?!-out)" },
      { "id": "reduced-motion", "file": "src/app/menu.css", "mustMatch": "prefers-reduced-motion" },
      { "id": "lint-clean", "driftLint": true, "maxErrors": 0 }
    ],
    "preview": "pages/settings.html"
  }]
}
```

```bash
det skill-evals evals                                   # uses Claude Code: claude -p
det skill-evals evals --agent "codex exec {prompt}"     # any agent CLI that edits files
det skill-evals tally .design/evals/animate/votes.json  # after voting in vote.html
```

Each prompt runs twice per `--runs`, once with the skill and once without, in temporary copies, so your project is never touched. Checks: `mustMatch` / `mustNotMatch` (regex over a file or all changed files), `changed` (a file path regex), and `driftLint`. Verdicts per check: **helps**, **hurts**, **no effect: already default** (a candidate to cut) or **no effect: fails either way**.

This calls your agent for every run, which uses your agent's normal plan or quota. Skills installed globally in `~/.claude/skills` apply to both sides, so keep the skill under test in the project only. `examples/acme-web/evals/animate.json` runs against a stand-in agent: `det skill-evals examples/acme-web/evals --agent "node test/fake-agent.js {prompt}"`.

## A11y Gate

```sh
det a11y --url http://localhost:3000/invite                 # axe + keyboard pass
det a11y --url http://localhost:3000/invite --update-baseline   # accept today's issues
det a11y --url http://localhost:3000/invite                 # from now on fails only on new ones
```

Contrast failures come with the closest colour token that passes, e.g. `Closest passing token: color.ink-secondary (#5c5a56, 6.9:1) → var(--color-ink-secondary)` (run `det context-pack` first so it knows your tokens). The keyboard pass flags any focusable element whose look does not change when it gets focus. The report ends with the checks automation cannot do (focus order, screen reader announcements, 200% zoom, meaningful alt text and so on). Uses axe-core (MPL-2.0, free); nothing is sent anywhere.

## Adoption Map

```sh
det adoption                 # whole repo
det adoption --min 80        # fail CI below 80% coverage
det adoption --min-copies 2  # report one-offs repeated twice or more
```

Coverage is system components divided by system components plus raw elements that have an equivalent (`<button>` when you have `<Button>`, `<p>` when you have `<Text>`). Repeated one-offs are styled structures with the same shape in 3+ places, named from their class names (`.stat-tile` ×5 → `<StatTile>`). Add demo or generated folders to `ignore` in `det.config.json`.

## Motion Inspector

```sh
det motion --url http://localhost:3000 --actions "click:#menu-btn,hover:.card,click:#open~press:Escape"
```

Actions are `click:`, `hover:`, `press:`, `focus:` and `wait:`, run in order. After `~` give the undo; without one, clicks and key presses repeat, hover moves away and focus blurs. For each action it reports every animation (element, transition or keyframes, properties, duration, easing) against MO-1 and MO-3 to MO-6, then:

- **Interrupt.** Starts the action, freezes it halfway, undoes it, and measures the jump in the first frame. Transitions retarget smoothly; keyframe animations usually restart and jump.
- **Reduced motion.** Runs the actions again with `prefers-reduced-motion: reduce` and lists anything that still moves.
- **Frames.** Longest frame and frames over 50 ms with the CPU 4× slower.
- **Video.** `slow-motion.webm` of every action and undo at quarter speed (`--no-video` to skip).

Try it on the sample: `det motion --serve examples/acme-web --url pages/motion.html --actions "click:#sidebar-btn,click:#menu-btn,click:#toast-btn"`.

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

Drift Lint and Motion Inspector findings cite a rule ID (DS-1 to DS-3 for components and tokens, MO-1 to MO-6 for motion, VR-1 and VR-2 for verification, PR-1 for process). The motion rules follow Emil Kowalski's published skills (bundled in `skills/emil`), including his exceptions: modals, drawers, sheets and toasts may run up to 500 ms. They are written into AGENTS.md with the reason for each, so agents follow them while building, and Drift Lint checks them afterwards.

## Bundled skills

| Folder | Source | License |
|---|---|---|
| `skills/det/` | This project | MIT |
| `skills/emil/` (23 skills) | [emilkowalski/skills](https://github.com/emilkowalski/skills), copied at commit 82d613b (17 Dec 2026), unchanged | MIT, see `skills/emil/LICENSE` |
| `skills/josh/link-previews` | [joshpuckett/skills](https://github.com/joshpuckett/skills), copied at commit d6acb2c (19 Nov 2026), unchanged | MIT, see `skills/josh/LICENSE` |

Josh Puckett's interface-craft bundle (Storyboard Animation, DialKit, Design Critique) is not included. It has no published license and appears to come from his paid course. Get it from Interface Craft instead.

## Development

```bash
npm test                                  # 28 tests: 15 feature tests and 13 stress tests, including real browser runs
cd examples/acme-web && node ../../bin/det.js drift-lint
```

### When something goes wrong

Every tool either works or stops with one line that says what to fix, and exit code 2. Set `DET_DEBUG=1` to see the full error and stack.

The stress tests (`test/stress.test.js`) hold the tools to that:

- **Bad input:** wrong or missing flags, malformed config and token files.
- **Hostile files:** binary, FIFO, CRLF, BOM, unicode paths with spaces, 200-deep token nesting.
- **Size limits:** 20,000-variable stylesheets and 40,000-tag components must finish inside a time budget.
- **Fuzzing:** the MCP server and the static server get fuzzed input.
- **Extreme schemas:** fixture schemas with recursive or absurd limits.
- **Hostile pages:** strict CSP, AMD loaders, endless polling, 70,000px-tall pages, links that navigate away, JSON in place of HTML.

**How the browser tools behave:**

- They open pages with CSP bypassed, so their injected scripts run on strict sites.
- They wait for `load`, plus at most 5 s for the network to go quiet.
- They compare at most the first 12,000px of a very tall page.

**Safety rules for `skill-evals`:**

- It only clears an output folder that it made itself or that is empty.
- It refuses `--out` at your project, home or current folder.
- It stops the agent's whole process group on timeout.
- It keeps at most 10 MB of output per run.

The sample repo in `examples/acme-web` has deliberate problems so you can see each tool find them.
