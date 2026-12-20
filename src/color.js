// Colour parsing and perceptual distance (OKLab), no dependencies.
const HEX = /^#([0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/i;

export function parseColor(input) {
  const s = String(input).trim().toLowerCase();
  if (HEX.test(s)) {
    let h = s.slice(1);
    if (h.length <= 4) h = [...h].map(c => c + c).join('');
    const n = [0, 2, 4, 6].map(i => parseInt(h.slice(i, i + 2) || 'ff', 16));
    return { r: n[0], g: n[1], b: n[2], a: n[3] / 255 };
  }
  let m = s.match(/^rgba?\(\s*([\d.]+)[ ,]+([\d.]+)[ ,]+([\d.]+)(?:\s*[,/]\s*([\d.]+%?))?\s*\)$/);
  if (m) return clamp({ r: +m[1], g: +m[2], b: +m[3], a: alpha(m[4]) });
  m = s.match(/^hsla?\(\s*([\d.]+)(?:deg)?[ ,]+([\d.]+)%[ ,]+([\d.]+)%(?:\s*[,/]\s*([\d.]+%?))?\s*\)$/);
  if (m) return clamp({ ...hslToRgb(+m[1] % 360, Math.min(1, +m[2] / 100), Math.min(1, +m[3] / 100)), a: alpha(m[4]) });
  return null;
}
const clamp = c => [c.r, c.g, c.b, c.a].every(Number.isFinite) ? { r: Math.min(255, c.r), g: Math.min(255, c.g), b: Math.min(255, c.b), a: Math.min(1, c.a) } : null;
const alpha = v => v === undefined ? 1 : v.endsWith('%') ? parseFloat(v) / 100 : +v;
function hslToRgb(h, s, l) {
  const k = n => (n + h / 30) % 12, a = s * Math.min(l, 1 - l);
  const f = n => l - a * Math.max(-1, Math.min(k(n) - 3, 9 - k(n), 1));
  return { r: Math.round(f(0) * 255), g: Math.round(f(8) * 255), b: Math.round(f(4) * 255) };
}

export function toHex({ r, g, b, a = 1 }) {
  const h = [r, g, b].map(v => Math.round(Math.max(0, Math.min(255, +v || 0))).toString(16).padStart(2, '0')).join('');
  return '#' + h + (a < 1 ? Math.round(a * 255).toString(16).padStart(2, '0') : '');
}

export function oklab({ r, g, b }) {
  const lin = c => { c /= 255; return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; };
  const [R, G, B] = [lin(r), lin(g), lin(b)];
  const l = Math.cbrt(0.4122214708 * R + 0.5363325363 * G + 0.0514459929 * B);
  const m = Math.cbrt(0.2119034982 * R + 0.6806995451 * G + 0.1073969566 * B);
  const s = Math.cbrt(0.0883024619 * R + 0.2817188376 * G + 0.6299787005 * B);
  return [0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
    0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s];
}

// Distance in OKLab, scaled by 100. CSS Color 4 treats 0.02 (2 here) as a just-noticeable difference.
// Same distance with both colours already converted: lab = [...oklab(c), alpha].
export const labDistance = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]) * 100 + Math.abs(a[3] - b[3]) * 50;
export const toLab = c => [...oklab(c), c.a ?? 1];

export function deltaE(c1, c2) {
  const [a, b] = [oklab(c1), oklab(c2)];
  return Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]) * 100 + Math.abs((c1.a ?? 1) - (c2.a ?? 1)) * 50;
}

export function contrast(c1, c2) {
  const L = ({ r, g, b }) => {
    const f = c => { c /= 255; return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; };
    return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
  };
  const [x, y] = [L(c1), L(c2)].sort((p, q) => q - p);
  return (x + 0.05) / (y + 0.05);
}
