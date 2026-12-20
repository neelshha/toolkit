---
name: design-verify
description: Use before finishing any UI change in any project, to check it against the design system and a reference. Runs det drift-lint on changed files, det eyes-loop against a reference image or page, and det a11y and det motion where they apply, fixes what they report, and reports honestly. Also use when asked to "check the UI", "match the design" or "verify the build".
---

# Verify UI changes with det

Works in any project. Needs the `det` command (from github.com/neelshha/toolkit) on PATH.

1. **Context.** If the project has no `.design/context.json`, run `det context-pack` once. It writes the AGENTS.md design-system section, a project skill and the local `design-system` MCP server entry. Re-run it after tokens or components change.
2. **Lint changed files.** `det drift-lint <files>` (or `det drift-lint` for the whole repo). Fix every error. Use `--fix` for exact token matches, then review the diff. Explain any warning you leave in place, citing its rule ID.
3. **Look.** If there is a reference (an exported mock-up PNG, an approved screenshot, a reference HTML page or a previous build URL):
   `det eyes-loop --url <local url or html> --ref <png|html|url> --breakpoints 375,768,1280`
   - PNG references per width: name them `ref-{w}.png` and pass `--ref path/ref-{w}.png`.
   - Mark key elements with `data-eyes="name"` in both build and reference pages to get exact style deltas.
   Read `.design/eyes/report.json`. Fix style deltas first (they name the property, both values and the token), then pixel regions. Re-run. Stop after 3 rounds or on pass.
4. **Stress it (when the change shows data).** If the screen renders records with a known type, run `det fixtures <type file>` then `det fixtures check --url <page>`. Fix overflow and cut-off text in the long and rtl sets, and make sure the empty set shows a real empty state.
5. **Shifts (when the change affects page load).** `det shift-guard --url <page>` against a running dev server. Fix the named cause; never fade content in to hide a shift.
6. **Accessibility.** `det a11y --url <page>`. Fix every new issue; contrast fixes name the token to use. List the manual checks you did not do.
7. **Motion (when the change animates).** `det motion --url <page> --actions "click:<trigger>"`. Fix rule failures, anything that jumps when interrupted, and anything that still moves with reduced motion on. Point a person at `slow-motion.webm` to judge the feel.
8. **Report.** State what passed, what failed and why you stopped, what you could not verify (no reference, dynamic data, auth), and the decisions you were unsure about. Never claim a visual match you did not measure.
