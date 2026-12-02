// Usage: node scripts/load-test.mjs [--bots=200] [--duration=20] [--warmup=5] [--spread=300]
//        [--ramp=100] [--url=ws://host:port/ws] [--json]
// Without --url it starts apps/server on a free port in a child process. See docs/tech/server.md.
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { createServer } from 'node:net';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const serverDir = join(root, 'apps/server');
const WebSocket = createRequire(join(serverDir, 'package.json'))('ws');

const args = Object.fromEntries(
  process.argv.slice(2).map((a) => {
    const [k, v] = a.replace(/^--/, '').split('=');
    return [k, v ?? 'true'];
  }),
);
const BOTS = Number(args.bots ?? 200);
const DURATION_S = Number(args.duration ?? 20);
const WARMUP_S = Number(args.warmup ?? 5);
const SPREAD = Number(args.spread ?? 300);
const RAMP_PER_S = Number(args.ramp ?? 100);
const TICK_MS = 1000 / 30;
const PROTOCOL_VERSION = 1;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function freePort() {
  return new Promise((resolve, reject) => {
    const s = createServer();
    s.once('error', reject);
    s.listen(0, '127.0.0.1', () => {
      const { port } = s.address();
      s.close(() => resolve(port));
    });
  });
}

async function startServer() {
  const port = await freePort();
  const child = spawn(join(serverDir, 'node_modules/.bin/tsx'), ['src/main.ts'], {
    cwd: serverDir,
    env: {
      ...process.env,
      PORT: String(port),
      HOST: '127.0.0.1',
      LOG_LEVEL: 'warn',
      STATS_INTERVAL_MS: '0',
      MAX_CONNECTIONS_PER_IP: '0',
      LINE_CAPACITY: String(Math.max(BOTS + 10, 400)),
      SPAWN_RADIUS: String(SPREAD),
    },
    stdio: ['ignore', 'inherit', 'inherit'],
  });
  const base = `http://127.0.0.1:${port}`;
  for (let i = 0; i < 100; i++) {
    try {
      if ((await fetch(`${base}/healthz`)).ok) return { child, url: `ws://127.0.0.1:${port}/ws`, base };
    } catch {}
    await sleep(100);
  }
  child.kill();
  throw new Error('server did not start');
}

function frameBytes(payload) {
  return payload + (payload < 126 ? 2 : payload < 65536 ? 4 : 10);
}

class Bot {
  constructor(i, url) {
    this.i = i;
    this.seq = 0;
    this.online = false;
    this.closed = false;
    this.bytesIn = 0;
    this.msgsIn = 0;
    this.snaps = 0;
    this.entsSampled = 0;
    this.entsSamples = 0;
    this.mx = 0;
    this.mz = 0;
    this.nextTurn = 0;
    this.pingId = 0;
    this.rtts = [];
    this.pendingPing = new Map();
    this.ws = new WebSocket(url);
    this.ws.on('open', () =>
      this.ws.send(JSON.stringify({ t: 'hello', v: PROTOCOL_VERSION, name: `bot${i}` })),
    );
    this.ws.on('message', (data) => this.onMessage(data));
    this.ws.on('close', (code) => {
      this.closed = true;
      this.online = false;
      this.closeCode = code;
    });
    this.ws.on('error', () => {});
  }

  onMessage(data) {
    this.msgsIn++;
    this.bytesIn += frameBytes(data.length);
    if (data[6] === 0x73 /* {"t":"s */) {
      this.snaps++;
      if (this.snaps % 15 === 0) {
        const m = JSON.parse(data.toString());
        this.entsSampled += m.ents.length;
        this.entsSamples++;
      }
      return;
    }
    const m = JSON.parse(data.toString());
    if (m.t === 'welcome') this.online = true;
    else if (m.t === 'pong') {
      const sent = this.pendingPing.get(m.id);
      if (sent !== undefined) {
        this.rtts.push(performance.now() - sent);
        this.pendingPing.delete(m.id);
      }
    }
  }

  tick(now) {
    if (!this.online) return;
    if (now >= this.nextTurn) {
      const stop = Math.random() < 0.15;
      const a = Math.random() * Math.PI * 2;
      this.mx = stop ? 0 : Math.round(Math.cos(a) * 127);
      this.mz = stop ? 0 : Math.round(Math.sin(a) * 127);
      this.nextTurn = now + 1000 + Math.random() * 2000;
    }
    const fl = Math.random() < 1 / 300;
    this.ws.send(`{"t":"input","seq":${this.seq++},"mx":${this.mx},"mz":${this.mz},"fl":${fl}}`);
  }

  ping(now) {
    if (!this.online) return;
    const id = this.pingId++;
    this.pendingPing.set(id, now);
    this.ws.send(JSON.stringify({ t: 'ping', id, ct: now }));
  }

  resetCounters() {
    this.bytesIn = 0;
    this.msgsIn = 0;
    this.snaps = 0;
    this.entsSampled = 0;
    this.entsSamples = 0;
    this.rtts = [];
  }
}

function pct(values, p) {
  if (values.length === 0) return 0;
  const s = [...values].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.floor(p * s.length))];
}

const fmt = (v, d = 2) => Number(v).toFixed(d);

async function main() {
  const server = args.url ? { url: args.url, base: args.url.replace(/^ws/, 'http').replace(/\/ws$/, '') } : await startServer();
  const bots = [];
  const start = performance.now();
  let sentTicks = 0;
  const loop = setInterval(() => {
    const now = performance.now();
    const due = Math.floor((now - start) / TICK_MS);
    const n = Math.min(due - sentTicks, 3);
    for (let k = 0; k < n; k++) for (const b of bots) b.tick(now);
    sentTicks = due;
  }, TICK_MS / 2);
  let pingCursor = 0;
  const pinger = setInterval(() => {
    const now = performance.now();
    const perTick = Math.ceil(bots.length / 20);
    for (let k = 0; k < perTick && bots.length > 0; k++) bots[pingCursor++ % bots.length].ping(now);
  }, 100);

  const rampStart = performance.now();
  while (bots.length < BOTS) {
    const target = Math.min(BOTS, Math.ceil(((performance.now() - rampStart) / 1000) * RAMP_PER_S) + 1);
    while (bots.length < target) bots.push(new Bot(bots.length, server.url));
    await sleep(20);
  }
  for (let i = 0; i < 200 && bots.some((b) => !b.online && !b.closed); i++) await sleep(50);
  const online = bots.filter((b) => b.online).length;
  process.stderr.write(`ramped ${online}/${BOTS} bots online; warming up ${WARMUP_S}s\n`);
  await sleep(WARMUP_S * 1000);

  await fetch(`${server.base}/metrics?reset=1`);
  for (const b of bots) b.resetCounters();
  const cpu0 = process.cpuUsage();
  const t0 = performance.now();
  await sleep(DURATION_S * 1000);
  const seconds = (performance.now() - t0) / 1000;
  const genCpu = process.cpuUsage(cpu0);
  const m = await (await fetch(`${server.base}/metrics`)).json();

  clearInterval(loop);
  clearInterval(pinger);
  for (const b of bots) b.ws.terminate();
  server.child?.kill('SIGTERM');

  const w = m.window;
  const c = w.counters;
  const alive = bots.filter((b) => b.online && !b.closed);
  const perClientDown = alive.map((b) => b.bytesIn / seconds);
  const rtts = alive.flatMap((b) => b.rtts);
  const entsAvg =
    alive.reduce((s, b) => s + b.entsSampled, 0) / Math.max(1, alive.reduce((s, b) => s + b.entsSamples, 0));
  const result = {
    bots: BOTS,
    online: alive.length,
    disconnected: bots.filter((b) => b.closed).length,
    spreadM: SPREAD,
    seconds: Number(fmt(seconds, 1)),
    lines: m.lines,
    tickMs: { p50: w.tickMs.p50, p90: w.tickMs.p90, p99: w.tickMs.p99, max: w.tickMs.max, mean: w.tickMs.mean },
    tickLateMs: { p50: w.tickLateMs.p50, p99: w.tickLateMs.p99, max: w.tickLateMs.max },
    tickBudgetUsedP99: w.tickMs.p99 / TICK_MS,
    serverCpuPercent: w.cpuPercent,
    serverRssMb: m.memoryMb.rss,
    generatorCpuPercent: ((genCpu.user + genCpu.system) / 1e6 / seconds) * 100,
    downKBpsPerClient: {
      serverMeasured: (c['net.out.bytes'] ?? 0) / Math.max(1, alive.length) / seconds / 1024,
      botMeasuredMean: perClientDown.reduce((s, v) => s + v, 0) / Math.max(1, perClientDown.length) / 1024,
      botMeasuredP99: pct(perClientDown, 0.99) / 1024,
    },
    upKBpsPerClient: (c['net.in.bytes'] ?? 0) / Math.max(1, alive.length) / seconds / 1024,
    snapshotsPerClientPerS: (c['snap.sent'] ?? 0) / Math.max(1, alive.length) / seconds,
    avgEntitiesPerSnapshot: (c['snap.entities'] ?? 0) / Math.max(1, c['snap.sent'] ?? 1),
    avgEntitiesPerSnapshotBotSampled: entsAvg,
    rttMs: { p50: pct(rtts, 0.5), p99: pct(rtts, 0.99) },
    inputs: { overflow: c['input.overflow'] ?? 0, stale: c['input.stale'] ?? 0 },
    snapshotsSkippedCongested: c['snap.skipped_congested'] ?? 0,
    tickOverrunSkipped: c['tick.overrun_skipped'] ?? 0,
    strikes: c['conn.strike'] ?? 0,
  };

  if (args.json) {
    process.stdout.write(JSON.stringify(result, null, 2) + '\n');
  } else {
    const lines = [
      `bots ${result.online}/${result.bots} online (disconnected ${result.disconnected}), spawn spread ${SPREAD} m, ${result.seconds}s measured`,
      `lines        ${result.lines.map((l) => `${l.zone}#${l.line}:${l.players}`).join(' ')}`,
      `tick ms      p50 ${fmt(result.tickMs.p50, 3)}  p90 ${fmt(result.tickMs.p90, 3)}  p99 ${fmt(result.tickMs.p99, 3)}  max ${fmt(result.tickMs.max, 3)}  (budget ${fmt(TICK_MS)} ms; p99 uses ${fmt(result.tickBudgetUsedP99 * 100, 1)}%)`,
      `tick late ms p50 ${fmt(result.tickLateMs.p50)}  p99 ${fmt(result.tickLateMs.p99)}  max ${fmt(result.tickLateMs.max)}`,
      `server       cpu ${fmt(result.serverCpuPercent, 1)}% of one core, rss ${fmt(result.serverRssMb, 0)} MB`,
      `down/client  ${fmt(result.downKBpsPerClient.serverMeasured)} KB/s (server)  ${fmt(result.downKBpsPerClient.botMeasuredMean)} KB/s mean, ${fmt(result.downKBpsPerClient.botMeasuredP99)} KB/s p99 (bots)`,
      `up/client    ${fmt(result.upKBpsPerClient)} KB/s`,
      `snapshots    ${fmt(result.snapshotsPerClientPerS, 1)}/s per client, ${fmt(result.avgEntitiesPerSnapshot, 1)} changed entities per snapshot`,
      `rtt ms       p50 ${fmt(result.rttMs.p50)}  p99 ${fmt(result.rttMs.p99)} (loopback, includes generator queueing)`,
      `anomalies    overflow ${result.inputs.overflow}, stale ${result.inputs.stale}, congested skips ${result.snapshotsSkippedCongested}, overrun ticks ${result.tickOverrunSkipped}, strikes ${result.strikes}`,
      `generator    cpu ${fmt(result.generatorCpuPercent, 1)}% of one core`,
    ];
    process.stdout.write(lines.join('\n') + '\n');
  }
  process.exit(0);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
