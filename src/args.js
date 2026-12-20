// Minimal flag parser: --key value, --key=value, --flag; positional args in _.
// "--" ends flags; everything after it is positional.
import fs from 'node:fs';
import path from 'node:path';

export function parseArgs(argv) {
  const out = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--') { out._.push(...argv.slice(i + 1)); break; }
    if (!a.startsWith('--') || a === '--') { out._.push(a); continue; }
    const [k, v] = a.slice(2).split(/=(.*)/s);
    if (v !== undefined) out[k] = v;
    else if (argv[i + 1] !== undefined && !argv[i + 1].startsWith('--')) out[k] = argv[++i];
    else out[k] = true;
  }
  return out;
}

// A user mistake: printed as one clean line, exit code 2, never a stack trace.
export class UsageError extends Error { constructor(m) { super(m); this.name = 'UsageError'; } }
export const fail = msg => { throw new UsageError(msg); };

// A string flag that must have a value: "--url" alone (true) or "--url=" is an error.
export function str(args, key, { required = false, hint = '' } = {}) {
  const v = args[key];
  if (v === undefined) { if (required) fail(`Need --${key}${hint ? ` ${hint}` : ''}.`); return undefined; }
  if (v === true || String(v).trim() === '') fail(`--${key} needs a value${hint ? `: ${hint}` : ''}.`);
  return String(v);
}

// A number flag with bounds. "--threshold abc" or "--runs -1" is an error, not a silent NaN.
export function num(args, key, { def, min = -Infinity, max = Infinity, int = false } = {}) {
  const v = args[key];
  if (v === undefined) return def;
  const n = v === true ? NaN : Number(String(v).trim());
  if (String(v).trim() === '' || !Number.isFinite(n) || (int && !Number.isInteger(n)) || n < min || n > max) {
    const range = min > -Infinity && max < Infinity ? ` from ${min} to ${max}` : min > -Infinity ? ` of at least ${min}` : max < Infinity ? ` of at most ${max}` : '';
    fail(`--${key} must be ${int ? 'a whole number' : 'a number'}${range} (got "${v === true ? '' : v}").`);
  }
  return n;
}

// A comma-separated list of numbers, e.g. --widths 375,768,1280.
export function nums(args, key, { def, min = -Infinity, max = Infinity, int = true, maxItems = 20 } = {}) {
  const v = args[key];
  if (v === undefined) return def;
  const parts = v === true ? [] : String(v).split(',').map(s => s.trim()).filter(Boolean);
  if (!parts.length) fail(`--${key} needs a comma-separated list of numbers, e.g. ${def ? def.join(',') : '375,768'}.`);
  if (parts.length > maxItems) fail(`--${key} takes at most ${maxItems} values.`);
  const out = parts.map(p => {
    const n = Number(p);
    if (!Number.isFinite(n) || (int && !Number.isInteger(n)) || n < min || n > max) fail(`--${key}: "${p}" must be ${int ? 'a whole number' : 'a number'} from ${min} to ${max}.`);
    return n;
  });
  return [...new Set(out)];
}

// A comma-separated list of words; optionally limited to known values.
export function words(args, key, { def, allowed } = {}) {
  const v = args[key];
  if (v === undefined) return def;
  const parts = v === true ? [] : String(v).split(',').map(s => s.trim()).filter(Boolean);
  if (!parts.length) fail(`--${key} needs a comma-separated list${allowed ? ` from: ${allowed.join(', ')}` : ''}.`);
  if (allowed) for (const p of parts) if (!allowed.includes(p)) fail(`--${key}: unknown value "${p}". Use: ${allowed.join(', ')}.`);
  return [...new Set(parts)];
}

// A folder that must already exist (never created by accident from a typo).
export function existingDir(p, what = 'Folder') {
  const abs = path.resolve(p);
  let st;
  try { st = fs.statSync(abs); } catch { fail(`${what} not found: ${p}`); }
  if (!st.isDirectory()) fail(`${what} is not a folder: ${p}`);
  return abs;
}

export function existingFile(p, what = 'File') {
  const abs = path.resolve(p);
  let st;
  try { st = fs.statSync(abs); } catch { fail(`${what} not found: ${p}`); }
  if (!st.isFile()) fail(`${what} is not a file: ${p}`);
  return abs;
}

// Read and parse JSON, naming the file in the error.
export function readJson(file, what = path.basename(file)) {
  let text;
  try { text = fs.readFileSync(file, 'utf8'); } catch (e) { fail(`Cannot read ${what}: ${e.code === 'ENOENT' ? 'file not found' : e.message}`); }
  try { return JSON.parse(text.replace(/^\uFEFF/, '')); } catch (e) { fail(`${what} is not valid JSON: ${e.message}`); }
}

// A --url value: an http(s) or file URL, or (with --serve) a path inside the served folder.
export function urlList(args, { serve = false } = {}) {
  const raw = str(args, 'url', { required: true, hint: '<page>' + (serve ? '' : ' (add --serve <dir> to serve a folder)') });
  const list = raw.split(',').map(s => s.trim()).filter(Boolean);
  if (!list.length) fail('--url needs at least one page.');
  if (!args.serve) for (const u of list) {
    let ok = false;
    try { ok = ['http:', 'https:', 'file:'].includes(new URL(u).protocol); } catch { }
    if (!ok) fail(`--url "${u}" is not a full URL. Use http://..., https://... or file://..., or add --serve <dir> to serve a local folder.`);
  }
  return list;
}
