// Usage: node scripts/mp-smoke.mjs [--bots=3] [--client-url=http://127.0.0.1:5173/] [--warmup=15] [--timeout=120]
//        [--out=screenshots/mp-smoke.png] [--headed]
// M2 multiplayer smoke test: game server + N bots + one real headless client. See docs/tech/server.md.
import { spawn } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { Bot, driveBots, freePort, parseArgs, protocol, root, sleep, startGameServer, waitForHttp } from './lib/bots.mjs';

const { chromium } = createRequire(import.meta.url)('playwright');

const args = parseArgs();
const BOTS = Number(args.bots ?? 3);
const WARMUP_S = Number(args.warmup ?? 15);
const TIMEOUT_S = Number(args.timeout ?? 120);
const OUT = resolve(root, args.out ?? 'screenshots/mp-smoke.png');
const MIN_BOT_TRAVEL_M = 2;
const MIN_SCENE_LUMA_STD = 20;
const SHOT_ATTEMPTS = 5;
const FRAMES_BEFORE_SHOT = 3;

const SLOW_CLIENT_ENV = { HELLO_TIMEOUT_MS: '60000', IDLE_TIMEOUT_MS: '120000', HEARTBEAT_MS: '60000', SLOW_CONSUMER_MS: '60000' };

const SMOKE_REGIONS = [
  { id: 'smoke-east', x: 14, z: 2, radius: 3, packs: 1, packSize: [2, 3], packSpread: 2, golemChance: 0, maxGolems: 0, respawnSeconds: 3 },
  { id: 'smoke-west', x: -13, z: -4, radius: 3, packs: 1, packSize: [2, 3], packSpread: 2, golemChance: 0, maxGolems: 0, respawnSeconds: 3 },
];

function installProbe() {
  const s = { frames: 0, selfId: undefined, remotes: {}, enemySpawns: [], enemyDeaths: [], hitsOnEnemies: 0 };
  globalThis.__xianmiSmoke = s;
  globalThis.__xianmiNetProbe = {
    frame(f) {
      s.frames++;
      s.selfId = f.self.id;
      for (const r of f.remotes) {
        const m = r.movement;
        let k = s.remotes[r.id];
        if (!k) k = s.remotes[r.id] = { name: r.name, kind: r.kind, team: r.team, x0: m.x, z0: m.z, travel: 0, frames: 0 };
        k.frames++;
        k.travel = Math.max(k.travel, Math.hypot(m.x - k.x0, m.z - k.z0));
        k.action = r.action;
      }
      for (const e of f.events) {
        if (e.type === 'spawn' && e.kind !== 'cultivator') s.enemySpawns.push(e.id);
        if (e.type === 'death' && e.kind !== 'cultivator') s.enemyDeaths.push(e.target);
        if (e.type === 'hit' && s.remotes[e.target]?.team === 'enemy') s.hitsOnEnemies++;
      }
    },
  };
}

function verdict(s, bots) {
  const remotes = Object.values(s?.remotes ?? {});
  const seenBots = bots.map((b) => remotes.find((r) => r.name === b.name && r.kind === 'cultivator' && r.team === 'player'));
  const checks = [
    { name: 'client online (net frames)', ok: (s?.frames ?? 0) > 0, detail: `${s?.frames ?? 0} frames` },
    {
      name: `sees all ${bots.length} bots as remote players`,
      ok: seenBots.every(Boolean),
      detail: bots.map((b, i) => `${b.name}:${seenBots[i] ? 'seen' : 'missing'}`).join(' '),
    },
    {
      name: `bots move (>= ${MIN_BOT_TRAVEL_M} m)`,
      ok: seenBots.every((r) => r && r.travel >= MIN_BOT_TRAVEL_M),
      detail: seenBots.map((r, i) => `${bots[i].name}:${r ? r.travel.toFixed(1) : '-'}m`).join(' '),
    },
    {
      name: 'sees monsters',
      ok: remotes.some((r) => r.team === 'enemy'),
      detail: `${remotes.filter((r) => r.team === 'enemy').length} distinct`,
    },
    { name: 'a monster spawns while connected', ok: (s?.enemySpawns.length ?? 0) > 0, detail: `${s?.enemySpawns.length ?? 0} spawn events` },
    { name: 'a monster dies while connected', ok: (s?.enemyDeaths.length ?? 0) > 0, detail: `${s?.enemyDeaths.length ?? 0} death events` },
  ];
  return checks;
}

async function renderState(page) {
  return page
    .evaluate(() => ({
      ready:
        document.readyState === 'complete' &&
        document.querySelector('#app canvas') !== null &&
        document.querySelector('vite-error-overlay, .boot-error') === null,
      frames: globalThis.__xianmi?.frames ?? globalThis.__xianmiSmoke?.frames ?? 0,
    }))
    .catch(() => ({ ready: false, frames: 0 }));
}

async function waitForRendering(page, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  let base;
  while (Date.now() < deadline) {
    const r = await renderState(page);
    if (r.ready) {
      if (base === undefined || r.frames < base) base = r.frames;
      else if (r.frames - base >= FRAMES_BEFORE_SHOT) return true;
    } else {
      base = undefined;
    }
    await sleep(250);
  }
  return false;
}

async function sceneLuma(analyzer, png) {
  return analyzer.evaluate(async (b64) => {
    const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
    const img = await createImageBitmap(new Blob([bytes], { type: 'image/png' }));
    const ctx = new OffscreenCanvas(img.width, img.height).getContext('2d');
    ctx.drawImage(img, 0, 0);
    const x0 = Math.floor(img.width * 0.2);
    const y0 = Math.floor(img.height * 0.2);
    const { data } = ctx.getImageData(x0, y0, img.width - 2 * x0, img.height - 2 * y0);
    let n = 0;
    let sum = 0;
    let sum2 = 0;
    for (let i = 0; i < data.length; i += 4) {
      const l = 0.2126 * data[i] + 0.7152 * data[i + 1] + 0.0722 * data[i + 2];
      n++;
      sum += l;
      sum2 += l * l;
    }
    const mean = sum / n;
    return { mean, std: Math.sqrt(Math.max(0, sum2 / n - mean * mean)) };
  }, png.toString('base64'));
}

async function captureScene(browser, page) {
  const analyzer = await browser.newPage();
  let last;
  try {
    for (let attempt = 1; attempt <= SHOT_ATTEMPTS; attempt++) {
      const rendering = await waitForRendering(page, 20_000);
      const png = await page.screenshot().catch(() => undefined);
      if (png) {
        last = { png, attempt, rendering, ...(await sceneLuma(analyzer, png)) };
        log(`screenshot attempt ${attempt}: rendering ${rendering}, scene luminance mean ${last.mean.toFixed(1)} σ ${last.std.toFixed(1)}`);
        if (rendering && last.std >= MIN_SCENE_LUMA_STD) return last;
      }
      await sleep(2000);
    }
    return last;
  } finally {
    await analyzer.close().catch(() => {});
  }
}

async function startVite() {
  const port = await freePort();
  const clientDir = join(root, 'apps/client');
  const child = spawn(join(clientDir, 'node_modules/.bin/vite'), ['--port', String(port), '--strictPort', '--host', '127.0.0.1', '--bypass-lock'], {
    cwd: clientDir,
    env: { ...process.env, BROWSER: 'none' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let log = '';
  child.stdout.on('data', (d) => (log += d));
  child.stderr.on('data', (d) => (log += d));
  const url = `http://127.0.0.1:${port}/`;
  if (await waitForHttp(url, 60_000, child)) return { child, url };
  child.kill();
  throw new Error(`vite did not start:\n${log}`);
}

const children = [];

function stopChildren() {
  for (const c of children) if (c.exitCode === null) c.kill('SIGTERM');
}

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => {
    stopChildren();
    process.exit(1);
  });
}

async function main() {
  let browser;
  let loop;
  const bots = [];
  const pageErrors = [];
  let checks = [];
  let botsOnline = [];
  const sockets = [];
  try {
    const started = await Promise.allSettled([
      startGameServer({ ZONE_ID: 'qingyun', SPAWN_REGIONS: JSON.stringify(SMOKE_REGIONS), SPAWN_PLAYER_CLEARANCE: '3', ...SLOW_CLIENT_ENV }),
      args['client-url'] ? Promise.resolve({ url: args['client-url'] }) : startVite(),
    ]);
    for (const r of started) if (r.status === 'fulfilled' && r.value.child) children.push(r.value.child);
    const failed = started.find((r) => r.status === 'rejected');
    if (failed) throw failed.reason;
    const [server, vite] = started.map((r) => r.value);
    log(`game server ${server.url}; client ${vite.url}`);

    for (let i = 0; i < BOTS; i++) bots.push(new Bot(i, server.url));
    loop = driveBots(bots);

    const pageUrl = new URL(vite.url);
    pageUrl.searchParams.set('backend', 'webgl2');
    pageUrl.searchParams.set('server', server.url);
    pageUrl.searchParams.set('name', 'smoke');
    browser = await chromium.launch({ headless: !args.headed, args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
    const page = await browser.newPage({ viewport: { width: 1280, height: 720 }, deviceScaleFactor: 1 });
    page.on('pageerror', (e) => pageErrors.push(e.message));
    page.on('console', (m) => {
      if (m.type() === 'error' || m.type() === 'warning') log(`[console.${m.type()}] ${m.text()}`);
    });
    page.on('websocket', (ws) => {
      if (!ws.url().startsWith(server.url)) return;
      const socket = { url: ws.url(), framesIn: 0, framesOut: 0, closed: false };
      sockets.push(socket);
      ws.on('framereceived', ({ payload }) => {
        socket.framesIn++;
        const m = typeof payload === 'string' ? protocol.jsonCodec.decode(payload) : protocol.binaryCodec.decode(new Uint8Array(payload));
        if (m?.t === 'error') log(`client got server error ${m.code}: ${m.msg}`);
      });
      ws.on('framesent', () => socket.framesOut++);
      ws.on('close', () => (socket.closed = true));
    });
    await page.addInitScript(installProbe);
    const t0 = Date.now();
    await page.goto(pageUrl.href, { waitUntil: 'domcontentloaded', timeout: 90_000 });
    log(`page loaded ${pageUrl.href}`);

    const deadline = t0 + TIMEOUT_S * 1000;
    let onlineAt = 0;
    for (;;) {
      const s = await page.evaluate(() => globalThis.__xianmiSmoke).catch(() => undefined);
      checks = verdict(s, bots);
      if (!onlineAt && s?.frames > 0) {
        onlineAt = Date.now();
        log(`client online after ${((onlineAt - t0) / 1000).toFixed(1)} s`);
      }
      const warm = Date.now() - t0 >= WARMUP_S * 1000;
      if ((warm && checks.every((c) => c.ok)) || Date.now() > deadline || pageErrors.length > 0) break;
      await sleep(1000);
    }
    const shot = await captureScene(browser, page);
    botsOnline = bots.map((b) => b.online);
    if (shot) {
      mkdirSync(dirname(OUT), { recursive: true });
      writeFileSync(OUT, shot.png);
      log(`screenshot ${OUT}`);
    }
    checks.push({
      name: 'screenshot shows the rendered scene',
      ok: Boolean(shot?.rendering && shot.std >= MIN_SCENE_LUMA_STD),
      detail: shot
        ? `central luminance σ ${shot.std.toFixed(1)} (need >= ${MIN_SCENE_LUMA_STD}), mean ${shot.mean.toFixed(1)}, attempt ${shot.attempt}`
        : 'no screenshot',
    });
  } catch (err) {
    checks.push({ name: 'harness', ok: false, detail: err instanceof Error ? err.message : String(err) });
  } finally {
    clearInterval(loop);
    for (const b of bots) b.ws.terminate();
    await browser?.close().catch(() => {});
    stopChildren();
  }

  log(`client sockets: ${sockets.map((k) => `${k.framesIn} in / ${k.framesOut} out${k.closed ? ' (closed)' : ''}`).join(', ') || 'none'}`);
  checks.push({ name: 'no uncaught page errors', ok: pageErrors.length === 0, detail: pageErrors.slice(0, 3).join(' | ') || 'none' });
  checks.push({
    name: 'bots stayed connected',
    ok: botsOnline.length === BOTS && botsOnline.every(Boolean),
    detail: bots.map((b, i) => `${b.name}:${botsOnline[i] ? 'online' : 'offline'}`).join(' '),
  });
  for (const c of checks) log(`${c.ok ? 'PASS' : 'FAIL'}  ${c.name} — ${c.detail}`);
  const ok = checks.every((c) => c.ok);
  log(ok ? 'mp-smoke: PASS' : 'mp-smoke: FAIL');
  process.exit(ok ? 0 : 1);
}

function log(line) {
  process.stdout.write(`${line}\n`);
}

await main();
