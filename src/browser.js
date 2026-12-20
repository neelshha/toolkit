// Shared browser plumbing for the tools that drive Chromium through Playwright.
// Every page opens with CSP bypassed (so the tools' own injected scripts and
// styles run on strict sites), and navigation never hangs on pages that poll
// the network forever.
import { createRequire } from 'node:module';
import { UsageError } from './args.js';

const require = createRequire(import.meta.url);

export function loadPlaywright() {
  try { return require('playwright'); } catch (e) {
    if (e.code !== 'MODULE_NOT_FOUND') throw e;
    throw new UsageError('This command needs Playwright. Install it with: npm i -g playwright && npx playwright install chromium');
  }
}

export async function launch() {
  const { chromium } = loadPlaywright();
  try { return await chromium.launch(); } catch (e) {
    if (/Executable doesn't exist|browserType\.launch: .*not found|npx playwright install/i.test(e.message)) throw new UsageError('Playwright is installed but Chromium is not. Run: npx playwright install chromium');
    throw e;
  }
}

export const contextDefaults = { bypassCSP: true, ignoreHTTPSErrors: true };

// Load a page: wait for "load", then give the network up to `idleMs` to go quiet.
// Pages that poll forever still load; slow or broken URLs fail with one clear line.
export async function open(page, url, { timeout = 45000, idleMs = 5000 } = {}) {
  let res;
  try { res = await page.goto(url, { waitUntil: 'load', timeout }); } catch (e) {
    const net = e.message.match(/net::[A-Z_]+/)?.[0];
    if (net) throw new UsageError(`Could not load ${url}: ${net}${/REFUSED/.test(net) ? ' (is the dev server running?)' : ''}`);
    if (/Timeout/i.test(e.name + e.message)) throw new UsageError(`Timed out after ${timeout / 1000}s loading ${url}.`);
    if (/invalid URL/i.test(e.message)) throw new UsageError(`Not a valid URL: ${url}`);
    throw e;
  }
  if (idleMs) await page.waitForLoadState('networkidle', { timeout: idleMs }).catch(() => {});
  if (res && res.status() >= 400) throw new UsageError(`${url} returned HTTP ${res.status()}.`);
  return res;
}

// True when the loaded document is an HTML page with a body (not JSON, an image or a PDF).
export const isHtml = page => page.evaluate(() => !!document.body && document.contentType === 'text/html').catch(() => false);
