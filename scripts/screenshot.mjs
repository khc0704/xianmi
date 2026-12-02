// Usage: node scripts/screenshot.mjs <url> <out.png> [--mobile] [--keys=KeyW:800,KeyF:100] [--wait=ms]
// Opens the client in headless Chromium, optionally holds keys, saves a screenshot and prints console output.
import { createRequire } from 'node:module';

// Playwright is pre-installed globally in the dev container; resolve it via require.
const { chromium, devices } = createRequire(import.meta.url)('playwright');

const [url, out, ...rest] = process.argv.slice(2);
if (!url || !out) {
  console.error(
    'usage: node scripts/screenshot.mjs <url> <out.png> [--mobile] [--keys=Code:ms,...] [--wait=ms]',
  );
  process.exit(1);
}
const mobile = rest.includes('--mobile');
const keys = (rest.find((a) => a.startsWith('--keys=')) ?? '--keys=')
  .slice(7)
  .split(',')
  .filter(Boolean);
const wait = Number((rest.find((a) => a.startsWith('--wait=')) ?? '--wait=2500').slice(7));

const browser = await chromium.launch({
  args: ['--enable-unsafe-webgpu', '--use-angle=swiftshader'],
});
const context = await browser.newContext(
  mobile
    ? { ...devices['iPhone 13'], viewport: { width: 844, height: 390 } }
    : { viewport: { width: 1280, height: 720 }, deviceScaleFactor: 1 },
);
const page = await context.newPage();
page.on('console', (m) => console.log(`[console.${m.type()}] ${m.text()}`));
page.on('pageerror', (e) => console.log(`[pageerror] ${e.message}`));
await page.goto(url, { waitUntil: 'networkidle' });
await page.waitForTimeout(wait);
for (const k of keys) {
  const [code, ms] = k.split(':');
  await page.keyboard.down(code);
  await page.waitForTimeout(Number(ms ?? 300));
  await page.keyboard.up(code);
}
if (keys.length) await page.waitForTimeout(500);
await page.screenshot({ path: out });
await browser.close();
console.log(`saved ${out}`);
