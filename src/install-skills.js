// Copies the bundled skills where agents look for them.
//   det install-skills            -> ~/.claude/skills (every project on this machine)
//   det install-skills --project  -> ./.claude/skills (this repo only, commit it to share with the team)
//   det install-skills --dir <p>  -> any folder (e.g. another agent's skills folder)
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { str, words, existingDir, fail } from './args.js';

const SRC = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'skills');

export async function main(args) {
  const dir = str(args, 'dir', { hint: '<folder>' });
  const root = args.project && args.root !== undefined ? existingDir(str(args, 'root'), 'Project folder') : '.';
  const dest = path.resolve(dir || (args.project ? path.join(root, '.claude/skills') : path.join(os.homedir(), '.claude/skills')));
  const only = words(args, 'only') || null;
  const available = new Set();
  for (const g of fs.readdirSync(SRC)) { const gd = path.join(SRC, g); if (!fs.statSync(gd).isDirectory()) continue; available.add(g); for (const n of fs.readdirSync(gd)) if (fs.existsSync(path.join(gd, n, 'SKILL.md'))) available.add(n); }
  for (const o of only || []) if (!available.has(o)) fail(`--only: no skill or group named "${o}". Run det install-skills without --only to see them all.`);
  if (fs.existsSync(dest) && !fs.statSync(dest).isDirectory()) fail(`Not a folder: ${dest}`);
  try { fs.mkdirSync(dest, { recursive: true }); } catch (e) { fail(`Cannot create ${dest}: ${e.code === 'EACCES' ? 'permission denied' : e.code === 'ENOTDIR' || e.code === 'EEXIST' ? 'part of that path is a file' : e.message}`); }
  const installed = [], skipped = [];
  for (const group of fs.readdirSync(SRC)) {
    const gdir = path.join(SRC, group);
    if (!fs.statSync(gdir).isDirectory()) continue;
    for (const name of fs.readdirSync(gdir)) {
      const sdir = path.join(gdir, name);
      if (!fs.existsSync(path.join(sdir, 'SKILL.md'))) continue;
      if (only && !only.includes(name) && !only.includes(group)) continue;
      const target = path.join(dest, name);
      if (fs.existsSync(target) && !args.force) {
        const mine = fs.existsSync(path.join(target, '.det-installed'));
        if (!mine) { skipped.push(name); continue; }
      }
      fs.rmSync(target, { recursive: true, force: true });
      fs.cpSync(sdir, target, { recursive: true });
      fs.writeFileSync(path.join(target, '.det-installed'), `${group}\n`);
      const lic = path.join(gdir, 'LICENSE');
      if (fs.existsSync(lic)) fs.copyFileSync(lic, path.join(target, 'LICENSE'));
      installed.push(`${group}/${name}`);
    }
  }
  console.log(`Installed ${installed.length} skills to ${dest}`);
  for (const s of installed) console.log(`  ${s}`);
  if (skipped.length) console.log(`Skipped ${skipped.length} that already exist and were not installed by det (use --force to replace): ${skipped.join(', ')}`);
  return 0;
}
