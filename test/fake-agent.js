#!/usr/bin/env node
// Stand-in for a real agent CLI, used by tests and the demo eval.
// With an animation skill present it writes good motion; without it, a common mistake.
import fs from 'node:fs';
import path from 'node:path';
const prompt = process.argv.slice(2).join(' ');
const skills = fs.existsSync('.claude/skills') ? fs.readdirSync('.claude/skills') : [];
const hasSkill = skills.some(d => /^name:\s*animate\s*$/m.test(fs.existsSync(path.join('.claude/skills', d, 'SKILL.md')) ? fs.readFileSync(path.join('.claude/skills', d, 'SKILL.md'), 'utf8') : ''));
const css = hasSkill
  ? `.settings-menu {\n  transform: scale(0.96);\n  opacity: 0;\n  transition: transform 200ms var(--motion-ease-out), opacity 200ms var(--motion-ease-out);\n}\n.settings-menu[data-open] {\n  transform: scale(1);\n  opacity: 1;\n}\n@media (prefers-reduced-motion: reduce) {\n  .settings-menu { transition: none; }\n}\n`
  : `.settings-menu {\n  transform: scale(0.9);\n  transition: transform 400ms ease-in;\n}\n.settings-menu[data-open] {\n  transform: scale(1);\n}\n`;
fs.mkdirSync('src/app', { recursive: true });
fs.writeFileSync('src/app/menu.css', css);
if (hasSkill) console.log('[skill:animate] loaded');
console.log(`done: ${prompt.slice(0, 60)}`);
