// Rules agents read (via AGENTS.md, the skill and MCP) and Drift Lint enforces.
// Stable IDs so lint findings, reviews and PR notes can cite them.
export function buildRules(config) {
  const rules = [
    { id: 'DS-1', area: 'components', rule: 'Use an existing component before writing markup. Never recreate one that exists.', why: 'Rebuilt components drift and skip accessibility work already done in the original.', check: 'drift-lint: component/raw-element' },
    { id: 'DS-2', area: 'tokens', rule: 'Never hard-code colour, spacing, radius or duration. Use a token; if none fits, ask instead of inventing a value.', why: 'Hard-coded values look right today and break theming and dark mode tomorrow.', check: 'drift-lint: color/hardcoded, radius/hardcoded' },
    { id: 'DS-3', area: 'tokens', rule: config.grid ? `Spacing sits on the ${config.grid}px grid.` : 'Spacing uses the spacing tokens; this project has no fixed grid.', why: 'Off-grid values are almost always typos or eyeballing.', check: 'drift-lint: space/off-grid' },
    { id: 'MO-1', area: 'motion', rule: `UI motion lasts ${config.maxDurationMs} ms or less; modals, drawers, sheets and toasts may run up to 500 ms. Frequent actions (menus, tabs, keyboard shortcuts) get little or no motion.`, why: 'Long UI motion reads as lag, and it compounds on surfaces used many times a day.', check: 'drift-lint: motion/too-long' },
    { id: 'MO-2', area: 'motion', rule: 'Never use `transition: all` (or Tailwind `transition-all`). Name the properties.', why: 'It animates layout properties by accident and costs frames.', check: 'drift-lint: motion/transition-all' },
    { id: 'MO-3', area: 'motion', rule: 'Entering UI uses ease-out, never ease-in.', why: 'Ease-in starts slow, so the element feels late exactly when the user is waiting for it.', check: 'drift-lint: motion/ease-in' },
    { id: 'MO-4', area: 'motion', rule: 'Never animate from `scale(0)`. Start from about 0.95 with opacity.', why: 'Nothing in the real world appears from nothing; scale(0) looks like a pop, not an entrance.', check: 'drift-lint: motion/scale-zero' },
    { id: 'MO-5', area: 'motion', rule: 'Honour `prefers-reduced-motion` wherever you animate.', why: 'Motion can cause discomfort; the OS setting is the user telling you.', check: 'drift-lint: motion/no-reduced-motion' },
    { id: 'MO-6', area: 'motion', rule: 'Animate transform and opacity. Avoid animating width, height, top or left.', why: 'Layout properties run layout every frame and stutter on weaker devices.', check: 'drift-lint: motion/layout-property' },
    { id: 'VR-1', area: 'verification', rule: 'Do not claim the UI matches a design from reading code. Run `det eyes-loop` at 375, 768 and 1280 px and attach the report.', why: 'Agents confidently misreport visual results; screenshots are the evidence.', check: 'eyes-loop' },
    { id: 'VR-2', area: 'verification', rule: 'Run `det drift-lint` on changed files before you finish, and fix what it reports.', why: 'Deterministic checks catch what review misses.', check: 'drift-lint' },
    { id: 'PR-1', area: 'process', rule: 'In the PR, list the design decisions you were unsure about.', why: 'Silent guesses are the expensive ones; listing them makes review fast.', check: null },
  ];
  (config.avoid || []).forEach((a, i) => rules.push({ id: `AV-${i + 1}`, area: 'avoid', rule: typeof a === 'string' ? a : a.rule, why: a.why, check: null }));
  return rules;
}
