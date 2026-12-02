// Usage: node scripts/touch-check.mjs [baseUrl] [--shots=dir]
// Drives the on-screen touch controls in headless Chromium (phone emulation) and asserts the
// player moves / takes off. Needs a dev server (the `window.__xianmi` hook is dev-only).
//   1. Real multi-touch through CDP Input.dispatchTouchEvent (Chromium turns these into
//      PointerEvents with pointerType 'touch'): joystick drag + flight-button tap with a second
//      finger while the first keeps steering.
//   2. Synthetic PointerEvents (pointerType 'touch') dispatched on the joystick zone.
//   3. Portrait: rotate hint shown, does not block the joystick.
import { createRequire } from 'node:module';

const { chromium, devices } = createRequire(import.meta.url)('playwright');

const args = process.argv.slice(2);
const base = args.find((a) => !a.startsWith('--')) ?? 'http://localhost:5173';
const shots = (args.find((a) => a.startsWith('--shots=')) ?? '--shots=screenshots').slice(8);
const url = `${base.replace(/\/$/, '')}/?backend=webgl2`;

let failures = 0;
const check = (ok, msg) => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${msg}`);
  if (!ok) failures++;
};

const browser = await chromium.launch({ args: ['--use-angle=swiftshader'] });

async function open(viewport) {
  const context = await browser.newContext({ ...devices['iPhone 13'], viewport });
  const page = await context.newPage();
  page.on('pageerror', (e) => console.log(`[pageerror] ${e.message}`));
  await page.goto(url, { waitUntil: 'networkidle' });
  await page.waitForFunction(() => window.__xianmi && window.__xianmi.frames > 5, null, {
    timeout: 30000,
  });
  // Record the pointer types the controls actually receive.
  await page.evaluate(() => {
    window.__pointerTypes = [];
    document.addEventListener(
      'pointerdown',
      (e) => window.__pointerTypes.push(e.pointerType),
      true,
    );
  });
  const cdp = await context.newCDPSession(page);
  return { context, page, cdp };
}

const state = (page) => page.evaluate(() => window.__xianmi.state);
// Points are [x, y] (id = index) or [x, y, id]. Note CDP semantics: touchStart/touchMove carry
// every active point; touchEnd lists the points being lifted (empty list = lift all).
const touch = (cdp, type, points) =>
  cdp.send('Input.dispatchTouchEvent', {
    type,
    touchPoints: points.map(([x, y, id], i) => ({
      x,
      y,
      id: id ?? i,
      radiusX: 8,
      radiusY: 8,
      force: 1,
    })),
  });

// --- 1. Landscape phone, real multi-touch --------------------------------------------------
{
  const { context, page, cdp } = await open({ width: 844, height: 390 });
  check(await page.locator('.xm-touch').isVisible(), 'touch overlay shown (quality.isTouch)');
  check(await page.locator('.xm-flight').isVisible(), '御劍 flight button shown');
  const btn = await page.locator('.xm-flight').boundingBox();
  const s0 = await state(page);

  // Thumb lands on the left half and drags up-right (screen up = world -Z, right = +X).
  const sx = 170;
  const sy = 250;
  await touch(cdp, 'touchStart', [[sx, sy]]);
  for (let i = 1; i <= 6; i++) {
    await touch(cdp, 'touchMove', [[sx + i * 12, sy - i * 9]]);
    await page.waitForTimeout(30);
  }
  const held = [sx + 72, sy - 54];
  check(
    await page.locator('.xm-stick.is-active').isVisible(),
    'joystick floats to the thumb and is active',
  );
  await page.waitForTimeout(900);
  const s1 = await state(page);
  check(
    s1.x > s0.x + 1 && s1.z < s0.z - 0.5,
    `stick moves player up-right (x ${s1.x.toFixed(2)}, z ${s1.z.toFixed(2)})`,
  );
  const li = await page.evaluate(() => window.__xianmi.lastInput);
  check(
    li.device === 'touch' && Math.hypot(li.moveX, li.moveY) > 0.95,
    `analog magnitude at full tilt (${Math.hypot(li.moveX, li.moveY).toFixed(2)}, device ${li.device})`,
  );

  // Second finger taps 御劍 while the first keeps steering.
  const bx = btn.x + btn.width / 2;
  const by = btn.y + btn.height / 2;
  await touch(cdp, 'touchStart', [held, [bx, by]]);
  await page.waitForTimeout(120);
  check(
    await page.locator('.xm-flight.is-pressed').isVisible(),
    'flight button shows pressed state',
  );
  await touch(cdp, 'touchEnd', [[bx, by, 1]]); // lift only the second finger
  await page.waitForTimeout(200);
  check(
    !(await page.locator('.xm-flight.is-pressed').count()),
    'flight button released while stick still held',
  );
  check(
    await page.locator('.xm-stick.is-active').isVisible(),
    'stick unaffected by the second finger',
  );
  await page.screenshot({ path: `${shots}/ce-mobile-touch.png` });
  await page.waitForTimeout(1600);
  const s2 = await state(page);
  check(
    s2.mode === 'flight' || s2.mode === 'takeoff',
    `one tap → exactly one toggle (mode ${s2.mode}, alt ${s2.altitude.toFixed(2)})`,
  );
  check(s2.x > s1.x + 1, 'still steering during take-off (multi-touch)');
  check(
    await page.locator('.xm-flight.is-airborne').isVisible(),
    'button switches to airborne (朱文) style',
  );
  await page.screenshot({ path: `${shots}/ce-mobile-flying.png` });

  // Release: the stick hides back to rest and the player coasts to a stop.
  await touch(cdp, 'touchEnd', []);
  await page.waitForTimeout(1200);
  const s3 = await state(page);
  check(Math.hypot(s3.vx, s3.vz) === 0, 'releasing the stick stops the player');
  check(!(await page.locator('.xm-stick.is-active').count()), 'stick returns to rest');
  const types = await page.evaluate(() => window.__pointerTypes);
  check(
    types.length >= 2 && types.every((t) => t === 'touch'),
    `pointer events are pointerType touch (${types.join(',')})`,
  );
  const scroll = await page.evaluate(() => ({
    y: window.scrollY,
    x: window.scrollX,
    s: visualViewport?.scale ?? 1,
  }));
  check(scroll.x === 0 && scroll.y === 0 && scroll.s === 1, 'page did not scroll or zoom');

  // --- 2. Synthetic PointerEvents (pointerType 'touch') on the joystick zone --------------
  const before = await state(page);
  await page.evaluate(() => {
    const zone = document.querySelector('.xm-stick-zone');
    const fire = (type, x, y) =>
      zone.dispatchEvent(
        new PointerEvent(type, {
          pointerId: 77,
          pointerType: 'touch',
          isPrimary: true,
          clientX: x,
          clientY: y,
          bubbles: true,
          cancelable: true,
        }),
      );
    fire('pointerdown', 200, 220);
    fire('pointermove', 140, 222); // drag left
    window.__fire = fire;
  });
  await page.waitForTimeout(900);
  const mid = await state(page);
  await page.evaluate(() => window.__fire('pointerup', 140, 222));
  check(
    mid.x < before.x - 1,
    `synthetic touch pointer moves player left (Δx ${(mid.x - before.x).toFixed(2)})`,
  );
  await context.close();
}

// --- 3. Portrait phone: hint visible, play not blocked ---------------------------------------
{
  const { context, page, cdp } = await open({ width: 390, height: 844 });
  await page.waitForTimeout(300);
  check(
    await page.locator('.xm-hud-rotate.is-visible').isVisible(),
    'portrait shows the rotate hint',
  );
  const pe = await page.evaluate(
    () => getComputedStyle(document.querySelector('.xm-hud-rotate')).pointerEvents,
  );
  check(pe === 'none', 'rotate hint does not intercept touches');
  const s0 = await state(page);
  await touch(cdp, 'touchStart', [[100, 600]]);
  await touch(cdp, 'touchMove', [[100, 520]]);
  await page.waitForTimeout(800);
  await page.screenshot({ path: `${shots}/ce-mobile-portrait.png` });
  await touch(cdp, 'touchEnd', []);
  const s1 = await state(page);
  check(s1.z < s0.z - 1, `portrait: stick drag up moves player toward -Z (z ${s1.z.toFixed(2)})`);
  await context.close();
}

await browser.close();
console.log(failures ? `\n${failures} check(s) failed` : '\nall touch checks passed');
process.exit(failures ? 1 : 0);
