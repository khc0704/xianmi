// Usage: node scripts/touch-check.mjs [baseUrl] [--shots=dir]   (needs a dev server: window.__xianmi is dev-only)
import { createRequire } from 'node:module';

const { chromium, devices } = createRequire(import.meta.url)('playwright');

const args = process.argv.slice(2);
const base = args.find((a) => !a.startsWith('--')) ?? 'http://localhost:5173';
const shots = (args.find((a) => a.startsWith('--shots=')) ?? '--shots=screenshots').slice(8);
const url = `${base.replace(/\/$/, '')}/?backend=webgl2&arena=0`;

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
    timeout: 90000,
  });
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
// Under load the page runs at a few fps and each frame advances at most 0.25 s of sim time.
const waitForTicks = async (page, n) => {
  const from = await page.evaluate(() => window.__xianmi.ticks);
  await page.waitForFunction((t) => window.__xianmi.ticks >= t, from + n, { timeout: 60000 });
};
// CDP: touchStart/touchMove carry every active point; touchEnd lists the lifted ones (empty = all).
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

// --- 1. Landscape phone, real multi-touch ---
{
  const { context, page, cdp } = await open({ width: 844, height: 390 });
  check(await page.locator('.xm-touch').isVisible(), 'touch overlay shown (quality.isTouch)');
  check(await page.locator('.xm-flight').isVisible(), '御劍 flight button shown');
  const btn = await page.locator('.xm-flight').boundingBox();
  const s0 = await state(page);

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
    'button switches to airborne style',
  );
  await page.screenshot({ path: `${shots}/ce-mobile-flying.png` });

  await touch(cdp, 'touchEnd', []);
  await waitForTicks(page, 36);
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

  // --- 2. Synthetic touch PointerEvents ---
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

// --- 3. Combat buttons ---
{
  const { context, page, cdp } = await open({ width: 844, height: 390 });
  const slots = ['attack', 'skill1', 'skill2', 'dodge'];
  const boxes = {};
  for (const slot of slots) {
    const el = page.locator(`.xm-act-${slot}`);
    check(await el.isVisible(), `${slot} button shown`);
    boxes[slot] = await el.boundingBox();
  }
  boxes.flight = await page.locator('.xm-flight').boundingBox();
  const names = Object.keys(boxes);
  const circle = (b) => ({ x: b.x + b.width / 2, y: b.y + b.height / 2, r: b.width / 2 });
  const clashes = [];
  for (let i = 0; i < names.length; i++)
    for (let j = i + 1; j < names.length; j++) {
      const a = circle(boxes[names[i]]);
      const b = circle(boxes[names[j]]);
      if (Math.hypot(a.x - b.x, a.y - b.y) < a.r + b.r) clashes.push(`${names[i]}/${names[j]}`);
    }
  check(!clashes.length, `combat buttons do not overlap (${clashes.join(', ') || 'none'})`);
  check(
    names.every(
      (n) =>
        boxes[n].x >= 844 / 2 &&
        boxes[n].x + boxes[n].width <= 844 &&
        boxes[n].y + boxes[n].height <= 390,
    ),
    'combat cluster sits on screen, right half',
  );
  check(
    boxes.attack.width > boxes.skill1.width * 1.3,
    `attack is the largest button (${boxes.attack.width.toFixed(0)}px vs ${boxes.skill1.width.toFixed(0)}px)`,
  );

  const centre = (b) => [b.x + b.width / 2, b.y + b.height / 2];
  const pressed = () => page.evaluate(() => window.__xianmi.pressed);
  const settle = () => page.waitForTimeout(500);
  const tap = (slot) =>
    page.evaluate((slot) => {
      const el = document.querySelector(`.xm-act-${slot}`);
      const r = el.getBoundingClientRect();
      const init = {
        pointerId: 91,
        pointerType: 'touch',
        isPrimary: true,
        clientX: r.x + r.width / 2,
        clientY: r.y + r.height / 2,
        bubbles: true,
        cancelable: true,
      };
      el.dispatchEvent(new PointerEvent('pointerdown', init));
      el.dispatchEvent(new PointerEvent('pointerup', init));
    }, slot);
  const hold = async (slot, ms) => {
    const [x, y] = centre(boxes[slot]);
    await touch(cdp, 'touchStart', [[x, y]]);
    await page.waitForTimeout(ms);
    await touch(cdp, 'touchEnd', []);
  };

  let p0 = await pressed();
  await tap('attack');
  await settle();
  let p1 = await pressed();
  check(
    p1.attack - p0.attack === 1,
    `attack tap reaches the sim exactly once (+${p1.attack - p0.attack})`,
  );

  await page.waitForTimeout(900);
  p0 = await pressed();
  await tap('skill1');
  await page.waitForTimeout(250);
  p1 = await pressed();
  check(p1.skill1 - p0.skill1 === 1, `驚雷步 tap reaches the sim (+${p1.skill1 - p0.skill1})`);
  await page
    .waitForFunction(
      () => document.querySelector('.xm-act-skill1')?.classList.contains('is-cooling'),
      null,
      { timeout: 5000 },
    )
    .catch(() => {});
  check(
    await page.locator('.xm-act-skill1.is-cooling').count(),
    '驚雷步 shows the cooldown sweep after casting',
  );
  const cd = await page.evaluate(() =>
    Number(getComputedStyle(document.querySelector('.xm-act-skill1')).getPropertyValue('--cd')),
  );
  check(cd > 0 && cd <= 1, `cooldown fraction in (0, 1] (${cd})`);
  await page.screenshot({ path: `${shots}/ce-m1-mobile-cooldown.png` });

  await page.waitForTimeout(1200);
  p0 = await pressed();
  await tap('skill2');
  await settle();
  await page.waitForTimeout(1500);
  await tap('dodge');
  await settle();
  p1 = await pressed();
  check(
    p1.skill2 - p0.skill2 === 1 && p1.dodge - p0.dodge === 1,
    `天雷引 and 閃避 taps reach the sim (+${p1.skill2 - p0.skill2}, +${p1.dodge - p0.dodge})`,
  );

  await page.waitForTimeout(1500);
  p0 = await pressed();
  await hold('attack', 900);
  await settle();
  p1 = await pressed();
  check(p1.attack - p0.attack >= 3, `holding attack repeats (+${p1.attack - p0.attack})`);

  await page.waitForTimeout(1200);
  const s0 = await state(page);
  p0 = await pressed();
  const [ax, ay] = centre(boxes.attack);
  await touch(cdp, 'touchStart', [[170, 250]]);
  for (let i = 1; i <= 5; i++) {
    await touch(cdp, 'touchMove', [[170 - i * 12, 250]]);
    await page.waitForTimeout(30);
  }
  const held = [110, 250];
  await page.waitForTimeout(400);
  await touch(cdp, 'touchStart', [held, [ax, ay]]);
  await page.waitForTimeout(60);
  await touch(cdp, 'touchEnd', [[ax, ay, 1]]);
  await page.waitForTimeout(300);
  check(
    await page.locator('.xm-stick.is-active').isVisible(),
    'stick stays active while the other thumb attacks',
  );
  await page.waitForTimeout(900);
  await touch(cdp, 'touchEnd', []);
  await settle();
  const s1 = await state(page);
  p1 = await pressed();
  check(p1.attack - p0.attack >= 1, `attack while steering (+${p1.attack - p0.attack})`);
  check(s1.x < s0.x - 0.5, `player kept moving left (Δx ${(s1.x - s0.x).toFixed(2)})`);

  const [fx, fy] = centre(boxes.flight);
  await touch(cdp, 'touchStart', [[fx, fy]]);
  await page.waitForTimeout(60);
  await touch(cdp, 'touchEnd', []);
  await page.waitForTimeout(1200);
  check(
    await page.locator('.xm-actions.is-combat-disabled').count(),
    'combat buttons dim while flying',
  );
  await page.screenshot({ path: `${shots}/ce-m1-mobile-flying.png` });
  await context.close();
}

// --- 4. Portrait phone ---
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
