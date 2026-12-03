import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { PerformanceObserver } from 'node:perf_hooks';
import { binaryCodec, jsonCodec, type Codec } from '@xianmi/shared/protocol';
import type { ServerConfig } from './config';
import { Gateway } from './gateway';
import { createLogger, type Logger } from './log';
import { Metrics, SampleWindow } from './metrics';
import { FixedTicker } from './ticker';
import { World } from './world';

export interface RunningServer {
  readonly port: number;
  readonly url: string;
  readonly world: World;
  readonly gateway: Gateway;
  readonly metrics: Metrics;
  metricsReport(): MetricsReport;
  close(): Promise<void>;
}

export interface StartOptions {
  log?: Logger;
  codec?: Codec;
  random?: () => number;
}

export interface MetricsReport {
  serverId: string;
  uptimeS: number;
  tick: number;
  tickRate: number;
  snapshotRate: number;
  players: number;
  connections: number;
  sessions: number;
  lines: Array<{ zone: string; line: number; players: number; entities: number; enemies: number; pvp: string }>;
  window: {
    seconds: number;
    cpuPercent: number;
    tickMs: ReturnType<SampleWindow['summary']>;
    tickLateMs: ReturnType<SampleWindow['summary']>;
    simMs: ReturnType<SampleWindow['summary']>;
    netMs: ReturnType<SampleWindow['summary']>;
    rttMs: ReturnType<SampleWindow['summary']>;
    gc: ReturnType<Metrics['gcSummary']>;
    counters: Record<string, number>;
  };
  counters: Record<string, number>;
  memoryMb: { rss: number; heapUsed: number };
}

export async function startServer(cfg: ServerConfig, opts: StartOptions = {}): Promise<RunningServer> {
  const log = opts.log ?? createLogger({ level: cfg.logLevel, base: { srv: cfg.serverId } });
  const codecs = opts.codec ? [opts.codec] : cfg.wireCodecs.map((name) => (name === 'binary' ? binaryCodec : jsonCodec));
  const metrics = new Metrics();
  const recentTickMs = new SampleWindow(4096);
  const world = new World(cfg, log, metrics, opts.random);
  const startedAt = performance.now();

  const gcObserver = new PerformanceObserver((list) => {
    for (const e of list.getEntries()) metrics.gcMs.add(e.duration);
  });
  gcObserver.observe({ entryTypes: ['gc'] });

  const ticker = new FixedTicker({
    periodMs: 1000 / cfg.tickRate,
    onTick: (lateMs) => {
      const t0 = performance.now();
      world.step();
      const dt = performance.now() - t0;
      metrics.tickMs.add(dt);
      recentTickMs.add(dt);
      metrics.tickLateMs.add(lateMs);
    },
    onOverrun: (skipped) => {
      metrics.counters.inc('tick.overrun_skipped', skipped);
      log.warn('tick.overrun', { skipped });
    },
  });

  const gateway = new Gateway({ cfg, world, log, metrics, codecs, serverTimeMs: () => ticker.nowMs() });

  const report = (): MetricsReport => {
    const w = metrics.window();
    const mem = process.memoryUsage();
    return {
      serverId: cfg.serverId,
      uptimeS: (performance.now() - startedAt) / 1000,
      tick: world.tick,
      tickRate: cfg.tickRate,
      snapshotRate: cfg.snapshotRate,
      players: world.playerCount,
      connections: gateway.connections.size,
      sessions: gateway.sessionCount,
      lines: world.lines.map((l) => ({
        zone: l.opts.zoneId,
        line: l.opts.line,
        players: l.size,
        entities: l.entityCount,
        enemies: l.aliveEnemies(),
        pvp: l.pvpMode ?? 'off',
      })),
      window: {
        seconds: w.seconds,
        cpuPercent: w.cpuPercent,
        tickMs: metrics.tickMs.summary(),
        tickLateMs: metrics.tickLateMs.summary(),
        simMs: metrics.simMs.summary(),
        netMs: metrics.netMs.summary(),
        rttMs: metrics.rttMs.summary(),
        gc: metrics.gcSummary(w.seconds),
        counters: w.counters,
      },
      counters: metrics.counters.snapshot(),
      memoryMb: { rss: mem.rss / 2 ** 20, heapUsed: mem.heapUsed / 2 ** 20 },
    };
  };

  const http = createServer((req, res) => handleHttp(req, res));
  function handleHttp(req: IncomingMessage, res: ServerResponse): void {
    const url = new URL(req.url ?? '/', 'http://localhost');
    const json = (status: number, body: unknown) => {
      res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' });
      res.end(JSON.stringify(body));
    };
    if (req.method !== 'GET') return json(405, { error: 'method not allowed' });
    if (url.pathname === '/healthz') return json(200, { ok: true, players: world.playerCount });
    if (url.pathname === '/metrics') {
      const addr = req.socket.remoteAddress ?? '';
      const loopback = addr === '127.0.0.1' || addr === '::1' || addr === '::ffff:127.0.0.1';
      if (!loopback && !cfg.metricsPublic) return json(404, { error: 'not found' });
      const body = report();
      if (url.searchParams.get('reset') === '1') metrics.resetWindow();
      return json(200, body);
    }
    json(404, { error: 'not found' });
  }
  gateway.attach(http);

  await new Promise<void>((resolve, reject) => {
    http.once('error', reject);
    http.listen(cfg.port, cfg.host, () => {
      http.off('error', reject);
      resolve();
    });
  });
  const port = (http.address() as AddressInfo).port;
  ticker.start();

  let statsTimer: ReturnType<typeof setInterval> | undefined;
  if (cfg.statsIntervalMs > 0) {
    statsTimer = setInterval(() => {
      const t = recentTickMs.summary();
      recentTickMs.reset();
      log.info('stats', {
        players: world.playerCount,
        conns: gateway.connections.size,
        lines: world.lines.length,
        tickP50: round(t.p50),
        tickP99: round(t.p99),
        tickMax: round(t.max),
      });
    }, cfg.statsIntervalMs);
    statsTimer.unref();
  }

  const host = cfg.host === '0.0.0.0' || cfg.host === '::' ? '127.0.0.1' : cfg.host;
  log.info('server.listening', { port, zone: cfg.zoneId, tickRate: cfg.tickRate, snapshotRate: cfg.snapshotRate });

  let closed = false;
  return {
    port,
    url: `ws://${host}:${port}/ws`,
    world,
    gateway,
    metrics,
    metricsReport: report,
    async close() {
      if (closed) return;
      closed = true;
      if (statsTimer) clearInterval(statsTimer);
      ticker.stop();
      gcObserver.disconnect();
      gateway.close();
      http.closeAllConnections?.();
      await new Promise<void>((resolve) => http.close(() => resolve()));
      log.info('server.closed', {});
    },
  };
}

function round(v: number): number {
  return Math.round(v * 1000) / 1000;
}
