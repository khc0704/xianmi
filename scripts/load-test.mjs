// Usage: node scripts/load-test.mjs [--bots=200] [--duration=20] [--warmup=5] [--zone=qingyun|open]
//        [--spread=300] [--ramp=100] [--codec=binary|json] [--rates=on|off] [--url=ws://host:port/ws] [--json]
// Without --url it starts apps/server on a free port in a child process. See docs/tech/server.md.
import { Bot, driveBots, parseArgs, protocol, sleep, startGameServer } from './lib/bots.mjs';

const args = parseArgs();
const BOTS = Number(args.bots ?? 200);
const DURATION_S = Number(args.duration ?? 20);
const WARMUP_S = Number(args.warmup ?? 5);
const ZONE = args.zone ?? 'qingyun';
const SPREAD = ZONE === 'open' ? Number(args.spread ?? 300) : 45;
const RAMP_PER_S = Number(args.ramp ?? 100);
const TICK_MS = 1000 / 30;
const CODEC = args.codec === 'json' ? protocol.jsonCodec : protocol.binaryCodec;
const RATES = (args.rates ?? 'on') !== 'off';

function openFieldRegions() {
  const regions = [];
  const step = SPREAD / 2;
  for (let gx = -1; gx <= 1; gx++) {
    for (let gz = -1; gz <= 1; gz++) {
      regions.push({
        id: `g${gx + 1}${gz + 1}`,
        x: gx * step,
        z: gz * step,
        radius: step / 2,
        packs: 3,
        packSize: [3, 5],
        packSpread: 2.6,
        golemChance: 0.25,
        maxGolems: 1,
        respawnSeconds: 20,
      });
    }
  }
  return regions;
}

function startServer() {
  const zoneEnv =
    ZONE === 'open'
      ? { ZONE_ID: 'open', SPAWN_REGIONS: JSON.stringify(openFieldRegions()), WORLD_RADIUS: String(SPREAD + 100) }
      : { ZONE_ID: 'qingyun' };
  return startGameServer({
    MAX_CONNECTIONS_PER_IP: '0',
    LINE_CAPACITY: String(Math.max(BOTS + 10, 400)),
    SPAWN_RADIUS: String(SPREAD),
    SPAWN_PLAYER_CLEARANCE: '4',
    MONSTER_CAP: '150',
    ...(RATES ? {} : { AOI_MID_EVERY: '1', AOI_FAR_EVERY: '1' }),
    ...zoneEnv,
  });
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
  const loop = driveBots(bots, TICK_MS);
  let pingCursor = 0;
  const pinger = setInterval(() => {
    const now = performance.now();
    const perTick = Math.ceil(bots.length / 20);
    for (let k = 0; k < perTick && bots.length > 0; k++) bots[pingCursor++ % bots.length].ping(now);
  }, 100);

  const rampStart = performance.now();
  while (bots.length < BOTS) {
    const target = Math.min(BOTS, Math.ceil(((performance.now() - rampStart) / 1000) * RAMP_PER_S) + 1);
    while (bots.length < target) bots.push(new Bot(bots.length, server.url, CODEC));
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
    simMs: { p50: w.simMs.p50, p99: w.simMs.p99, max: w.simMs.max },
    gc: w.gc,
    netMs: { p50: w.netMs.p50, p99: w.netMs.p99, max: w.netMs.max },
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
    rttMs: { p50: pct(rtts, 0.5), p99: pct(rtts, 0.99), serverProbeP50: w.rttMs.p50 },
    combat: {
      enemiesAlive: m.lines.reduce((n, l) => n + l.enemies, 0),
      entities: m.lines.reduce((n, l) => n + l.entities, 0),
      enemiesSpawnedPerS: (c['spawn.enemy'] ?? 0) / seconds,
      hitsPerS: (c['combat.hit'] ?? 0) / seconds,
      killsPerS: (c['combat.death'] ?? 0) / seconds,
      skillStartsPerS: (c['combat.skillStart'] ?? 0) / seconds,
      playerDeaths: c['player.death'] ?? 0,
      botsInCombatPct: (alive.reduce((n, b) => n + b.actingTicks, 0) / Math.max(1, alive.length) / (seconds * 30)) * 100,
      ownHitsSeenPerBotPerS: alive.reduce((n, b) => n + b.myHits, 0) / Math.max(1, alive.length) / seconds,
      eventsPerSnapshot: (c['snap.events'] ?? 0) / Math.max(1, c['snap.sent'] ?? 1),
      combatViewsPerSnapshot: (c['snap.combat_views'] ?? 0) / Math.max(1, c['snap.sent'] ?? 1),
      lagcompClamped: c['lagcomp.clamped'] ?? 0,
      viewBehind: c['input.viewtick_behind'] ?? 0,
    },
    downBytesByType: Object.fromEntries(
      ['snap', 'pong'].map((t) => [t, (c[`net.out.bytes.${t}`] ?? 0) / Math.max(1, alive.length) / seconds / 1024]),
    ),
    framesPerSnapshot: (c['net.out.msgs'] ?? 0) / Math.max(1, c['snap.sent'] ?? 1),
    aoiChurnPerSnapshot: ((c['aoi.enter'] ?? 0) + (c['aoi.leave'] ?? 0)) / Math.max(1, c['snap.sent'] ?? 1),
    inputs: { overflow: c['input.overflow'] ?? 0, stale: c['input.stale'] ?? 0 },
    snapshotsSkippedCongested: c['snap.skipped_congested'] ?? 0,
    tickOverrunSkipped: c['tick.overrun_skipped'] ?? 0,
    strikes: c['conn.strike'] ?? 0,
    codec: CODEC.name,
    rates: RATES,
    undecodable: alive.reduce((n, b) => n + b.undecodable, 0),
  };

  if (args.json) {
    process.stdout.write(JSON.stringify(result, null, 2) + '\n');
  } else {
    const lines = [
      `bots ${result.online}/${result.bots} online (disconnected ${result.disconnected}), zone ${ZONE}, spawn spread ${SPREAD} m, ${result.seconds}s measured, codec ${result.codec}, update rates ${RATES ? 'on' : 'off'}`,
      `lines        ${result.lines.map((l) => `${l.zone}#${l.line}:${l.players}p/${l.enemies}e`).join(' ')}`,
      `tick ms      p50 ${fmt(result.tickMs.p50, 3)}  p90 ${fmt(result.tickMs.p90, 3)}  p99 ${fmt(result.tickMs.p99, 3)}  max ${fmt(result.tickMs.max, 3)}  (budget ${fmt(TICK_MS)} ms; p99 uses ${fmt(result.tickBudgetUsedP99 * 100, 1)}%)`,
      `  sim ms     p50 ${fmt(result.simMs.p50, 3)}  p99 ${fmt(result.simMs.p99, 3)}  max ${fmt(result.simMs.max, 3)}`,
      `  net ms     p50 ${fmt(result.netMs.p50, 3)}  p99 ${fmt(result.netMs.p99, 3)}  max ${fmt(result.netMs.max, 3)}`,
      `tick late ms p50 ${fmt(result.tickLateMs.p50)}  p99 ${fmt(result.tickLateMs.p99)}  max ${fmt(result.tickLateMs.max)}`,
      `gc           ${result.gc.count} pauses, ${fmt(result.gc.totalMs, 0)} ms total (${fmt(result.gc.sharePercent, 1)}% of wall), max ${fmt(result.gc.maxMs)} ms`,
      `server       cpu ${fmt(result.serverCpuPercent, 1)}% of one core, rss ${fmt(result.serverRssMb, 0)} MB`,
      `down/client  ${fmt(result.downKBpsPerClient.serverMeasured)} KB/s (server)  ${fmt(result.downKBpsPerClient.botMeasuredMean)} KB/s mean, ${fmt(result.downKBpsPerClient.botMeasuredP99)} KB/s p99 (bots)`,
      `up/client    ${fmt(result.upKBpsPerClient)} KB/s`,
      `  by type    ${Object.entries(result.downBytesByType).map(([t, v]) => `${t} ${fmt(v)}`).join(', ')} KB/s`,
      `snapshots    ${fmt(result.snapshotsPerClientPerS, 1)}/s per client, ${fmt(result.avgEntitiesPerSnapshot, 1)} views + ${fmt(result.combat.combatViewsPerSnapshot, 1)} combat views + ${fmt(result.combat.eventsPerSnapshot, 1)} events per snapshot`,
      `             ${fmt(result.framesPerSnapshot, 2)} frames sent per snapshot (incl. pongs), ${fmt(result.aoiChurnPerSnapshot, 2)} AOI enters+leaves per snapshot`,
      `combat       ${result.combat.enemiesAlive} enemies alive / ${result.combat.entities} entities; ${fmt(result.combat.hitsPerS, 1)} hits/s, ${fmt(result.combat.killsPerS, 1)} kills/s, ${fmt(result.combat.skillStartsPerS, 1)} skill starts/s, ${fmt(result.combat.enemiesSpawnedPerS, 1)} spawns/s, ${result.combat.playerDeaths} player deaths`,
      `             bots fighting ${fmt(result.combat.botsInCombatPct, 0)}% of ticks, own hits seen ${fmt(result.combat.ownHitsSeenPerBotPerS)}/s per bot, lag-comp clamps ${result.combat.lagcompClamped}, stale view claims ${result.combat.viewBehind}`,
      `rtt ms       p50 ${fmt(result.rttMs.p50)}  p99 ${fmt(result.rttMs.p99)} (loopback, includes generator queueing; server ws-ping p50 ${fmt(result.rttMs.serverProbeP50)})`,
      `anomalies    overflow ${result.inputs.overflow}, stale ${result.inputs.stale}, congested skips ${result.snapshotsSkippedCongested}, overrun ticks ${result.tickOverrunSkipped}, strikes ${result.strikes}, undecodable ${result.undecodable}`,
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
