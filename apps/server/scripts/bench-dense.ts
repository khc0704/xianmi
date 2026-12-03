import { PerformanceObserver } from 'node:perf_hooks';
import { getEntities } from '@xianmi/shared';
import { binaryCodec, type InputMsg, type S2CMessage } from '@xianmi/shared/protocol';
import { loadConfig } from '../src/config';
import { silentLogger } from '../src/log';
import { Metrics } from '../src/metrics';
import { seededRandom } from '../src/test-util';
import { World } from '../src/world';

const args = Object.fromEntries(
  process.argv.slice(2).map((a) => {
    const [k, v] = a.replace(/^--/, '').split('=');
    return [k!, v ?? 'true'];
  }),
);
const PLAYERS = Number(args.players ?? 200);
const WARMUP_TICKS = Number(args.warmup ?? 150);
const TICKS = Number(args.ticks ?? 900);
const ROUNDS = Number(args.rounds ?? 3);
const RATES = (args.rates ?? 'on') !== 'off';
const AGGRO_M = 60;
const MELEE_M = 1.8;

interface Bot {
  seq: number;
  mx: number;
  mz: number;
  nextTurn: number;
  nextAttack: number;
  bytes: number;
  frames: number;
}

async function round(seed: number) {
  const cfg = loadConfig(
    {
      SPAWN_RADIUS: '45',
      SPAWN_PLAYER_CLEARANCE: '4',
      MONSTER_CAP: '150',
      LINE_CAPACITY: String(PLAYERS + 10),
      ...(RATES ? {} : { AOI_MID_EVERY: '1', AOI_FAR_EVERY: '1' }),
    },
    { logLevel: 'silent', combatSeed: seed },
  );
  const metrics = new Metrics();
  const world = new World(cfg, silentLogger, metrics, seededRandom(seed));
  const room = world.lines[0]!;
  const rnd = seededRandom(seed + 1);
  const bots = new Map<string, Bot>();
  for (let i = 0; i < PLAYERS; i++) {
    const bot: Bot = { seq: 0, mx: 0, mz: 0, nextTurn: 0, nextAttack: 0, bytes: 0, frames: 0 };
    const sink = {
      send(m: S2CMessage) {
        bot.bytes += (binaryCodec.encode(m) as Uint8Array).length;
        bot.frames++;
      },
      congested: () => false,
    };
    room.join(`pl_${i}`, `bot${i}`, sink);
    bots.set(`pl_${i}`, bot);
  }

  const drive = (tick: number) => {
    const enemies: Array<{ x: number; z: number }> = [];
    for (const v of getEntities(room.world)) {
      if (v.team === 'enemy' && v.action !== 'dead') enemies.push(v.movement);
    }
    for (const p of room.allPlayers()) {
      const bot = bots.get(p.id)!;
      const { x, z } = p.state;
      let best: { x: number; z: number } | undefined;
      let bestD = AGGRO_M;
      for (const e of enemies) {
        const d = Math.hypot(e.x - x, e.z - z);
        if (d < bestD) {
          best = e;
          bestD = d;
        }
      }
      const msg: InputMsg = { t: 'input', seq: bot.seq++, mx: bot.mx, mz: bot.mz, fl: false };
      if (best) {
        const ax = Math.round(((best.x - x) / (bestD || 1)) * 127);
        const az = Math.round(((best.z - z) / (bestD || 1)) * 127);
        msg.ax = ax;
        msg.az = az;
        msg.mx = bestD > MELEE_M ? ax : 0;
        msg.mz = bestD > MELEE_M ? az : 0;
        if (bestD <= MELEE_M && tick >= bot.nextAttack) {
          msg.b = 1;
          bot.nextAttack = tick + 5 + Math.floor(rnd() * 3);
        }
      } else if (tick >= bot.nextTurn) {
        const a = rnd() * 2 * Math.PI;
        bot.mx = Math.round(Math.cos(a) * 127);
        bot.mz = Math.round(Math.sin(a) * 127);
        msg.mx = bot.mx;
        msg.mz = bot.mz;
        bot.nextTurn = tick + 30 + Math.floor(rnd() * 60);
      }
      msg.vt = Math.max(0, room.tick - 3);
      room.queueInput(p, msg);
    }
  };

  for (let t = 0; t < WARMUP_TICKS; t++) {
    drive(t);
    world.step();
  }
  metrics.resetWindow();
  for (const b of bots.values()) {
    b.bytes = 0;
    b.frames = 0;
  }

  const gc: number[] = [];
  const obs = new PerformanceObserver((list) => {
    for (const e of list.getEntries()) gc.push(e.duration);
  });
  obs.observe({ entryTypes: ['gc'] });
  const tickMs: number[] = [];
  const cpu0 = process.cpuUsage();
  const t0 = performance.now();
  for (let t = 0; t < TICKS; t++) {
    drive(WARMUP_TICKS + t);
    const s = performance.now();
    world.step();
    tickMs.push(performance.now() - s);
  }
  const wallMs = performance.now() - t0;
  const cpu = process.cpuUsage(cpu0);
  await new Promise((r) => setTimeout(r, 50));
  obs.disconnect();

  const sorted = [...tickMs].sort((a, b) => a - b);
  const at = (p: number) => sorted[Math.min(sorted.length - 1, Math.floor(p * sorted.length))]!;
  const c = metrics.window().counters;
  const bytes = [...bots.values()].reduce((s, b) => s + b.bytes, 0);
  const frames = [...bots.values()].reduce((s, b) => s + b.frames, 0);
  const gcTotal = gc.reduce((s, v) => s + v, 0);
  return {
    cpuPerTick: (cpu.user + cpu.system) / 1000 / TICKS,
    tickP50: at(0.5),
    tickP99: at(0.99),
    tickMax: sorted[sorted.length - 1]!,
    simP50: metrics.simMs.summary().p50,
    netP50: metrics.netMs.summary().p50,
    netP99: metrics.netMs.summary().p99,
    gcCount: gc.length,
    gcMax: gc.length ? Math.max(...gc) : 0,
    gcShare: gcTotal / wallMs,
    kbps: bytes / PLAYERS / (TICKS / cfg.tickRate) / 1024,
    views: (c['snap.entities'] ?? 0) / Math.max(1, c['snap.sent'] ?? 1),
    framesPerSnap: frames / Math.max(1, c['snap.sent'] ?? 1),
    churnPerSnap: ((c['aoi.enter'] ?? 0) + (c['aoi.leave'] ?? 0)) / Math.max(1, c['snap.sent'] ?? 1),
    enemies: room.aliveEnemies(),
  };
}

const f = (v: number, d = 2) => v.toFixed(d);
for (let r = 0; r < ROUNDS; r++) {
  const x = await round(r + 1);
  console.log(
    `round ${r + 1}: cpu ${f(x.cpuPerTick)} ms/tick | tick p50 ${f(x.tickP50)} p99 ${f(x.tickP99)} max ${f(x.tickMax)} ms | sim p50 ${f(x.simP50)} | net p50 ${f(x.netP50)} p99 ${f(x.netP99)} ms | ` +
      `gc ${x.gcCount}× max ${f(x.gcMax)} ms, ${f(x.gcShare * 100, 1)}% of wall | ${f(x.kbps)} KB/s/client, ${f(x.views, 1)} views/snap, ${f(x.framesPerSnap, 2)} frames/snap, ${f(x.churnPerSnap, 2)} enter+leave/snap, ${x.enemies} enemies`,
  );
}
