import { MOVEMENT } from '@xianmi/shared';

export interface ServerConfig {
  serverId: string;
  host: string;
  port: number;
  allowedOrigins: string[];
  trustProxy: boolean;
  metricsPublic: boolean;
  logLevel: LogLevel;
  statsIntervalMs: number;

  maxConnections: number;
  maxConnectionsPerIp: number;
  maxMessageBytes: number;
  msgRate: number;
  msgBurst: number;
  rateKickThreshold: number;
  strikeLimit: number;
  strikeDecayMs: number;
  helloTimeoutMs: number;
  idleTimeoutMs: number;
  heartbeatMs: number;
  sendHighWaterBytes: number;
  slowConsumerMs: number;
  resumeGraceMs: number;

  zoneId: string;
  lineCapacity: number;
  maxLines: number;
  tickRate: number;
  snapshotRate: number;
  aoiEnterRadius: number;
  aoiLeaveRadius: number;
  aoiMaxEntities: number;
  inputQueueMax: number;
  starveDecay: number;
  starveMaxRepeatTicks: number;
  worldHalfExtent: number;
  spawnX: number;
  spawnZ: number;
  spawnRadius: number;
}

export type LogLevel = 'debug' | 'info' | 'warn' | 'error' | 'silent';

export const DEFAULT_CONFIG: ServerConfig = {
  serverId: 's1',
  host: '0.0.0.0',
  port: 7300,
  allowedOrigins: [],
  trustProxy: false,
  metricsPublic: false,
  logLevel: 'info',
  statsIntervalMs: 30_000,

  maxConnections: 5000,
  maxConnectionsPerIp: 32,
  maxMessageBytes: 512,
  msgRate: 45,
  msgBurst: 90,
  rateKickThreshold: 90,
  strikeLimit: 10,
  strikeDecayMs: 10_000,
  helloTimeoutMs: 5_000,
  idleTimeoutMs: 30_000,
  heartbeatMs: 15_000,
  sendHighWaterBytes: 256 * 1024,
  slowConsumerMs: 5_000,
  resumeGraceMs: 30_000,

  zoneId: 'qingyun',
  lineCapacity: 400,
  maxLines: 8,
  tickRate: MOVEMENT.tickRate,
  snapshotRate: 15,
  aoiEnterRadius: 60,
  aoiLeaveRadius: 70,
  aoiMaxEntities: 96,
  inputQueueMax: 8,
  starveDecay: 0.7,
  starveMaxRepeatTicks: 4,
  worldHalfExtent: 2000,
  spawnX: 0,
  spawnZ: 0,
  spawnRadius: 8,
};

type Env = Record<string, string | undefined>;

export function loadConfig(env: Env = process.env, overrides: Partial<ServerConfig> = {}): ServerConfig {
  const d = DEFAULT_CONFIG;
  const cfg: ServerConfig = {
    serverId: str(env, 'SERVER_ID', d.serverId, /^[a-z0-9-]{1,32}$/),
    host: str(env, 'HOST', d.host, /^[\w.:-]+$/),
    port: int(env, 'PORT', d.port, 0, 65535),
    allowedOrigins: list(env, 'ALLOWED_ORIGINS'),
    trustProxy: bool(env, 'TRUST_PROXY', d.trustProxy),
    metricsPublic: bool(env, 'METRICS_PUBLIC', d.metricsPublic),
    logLevel: str(env, 'LOG_LEVEL', d.logLevel, /^(debug|info|warn|error|silent)$/) as LogLevel,
    statsIntervalMs: int(env, 'STATS_INTERVAL_MS', d.statsIntervalMs, 0, 3_600_000),

    maxConnections: int(env, 'MAX_CONNECTIONS', d.maxConnections, 1, 1_000_000),
    maxConnectionsPerIp: int(env, 'MAX_CONNECTIONS_PER_IP', d.maxConnectionsPerIp, 0, 1_000_000),
    maxMessageBytes: int(env, 'MAX_MESSAGE_BYTES', d.maxMessageBytes, 64, 65_536),
    msgRate: num(env, 'MSG_RATE', d.msgRate, 1, 10_000),
    msgBurst: num(env, 'MSG_BURST', d.msgBurst, 1, 100_000),
    rateKickThreshold: num(env, 'RATE_KICK_THRESHOLD', d.rateKickThreshold, 1, 1_000_000),
    strikeLimit: int(env, 'STRIKE_LIMIT', d.strikeLimit, 1, 10_000),
    strikeDecayMs: int(env, 'STRIKE_DECAY_MS', d.strikeDecayMs, 100, 3_600_000),
    helloTimeoutMs: int(env, 'HELLO_TIMEOUT_MS', d.helloTimeoutMs, 100, 120_000),
    idleTimeoutMs: int(env, 'IDLE_TIMEOUT_MS', d.idleTimeoutMs, 1_000, 3_600_000),
    heartbeatMs: int(env, 'HEARTBEAT_MS', d.heartbeatMs, 1_000, 600_000),
    sendHighWaterBytes: int(env, 'SEND_HIGH_WATER_BYTES', d.sendHighWaterBytes, 1024, 1 << 30),
    slowConsumerMs: int(env, 'SLOW_CONSUMER_MS', d.slowConsumerMs, 100, 600_000),
    resumeGraceMs: int(env, 'RESUME_GRACE_MS', d.resumeGraceMs, 0, 3_600_000),

    zoneId: str(env, 'ZONE_ID', d.zoneId, /^[a-z0-9_-]{1,32}$/),
    lineCapacity: int(env, 'LINE_CAPACITY', d.lineCapacity, 1, 60_000),
    maxLines: int(env, 'MAX_LINES', d.maxLines, 1, 1000),
    tickRate: d.tickRate,
    snapshotRate: int(env, 'SNAPSHOT_RATE', d.snapshotRate, 1, d.tickRate),
    aoiEnterRadius: num(env, 'AOI_ENTER_RADIUS', d.aoiEnterRadius, 1, 10_000),
    aoiLeaveRadius: num(env, 'AOI_LEAVE_RADIUS', d.aoiLeaveRadius, 1, 10_000),
    aoiMaxEntities: int(env, 'AOI_MAX_ENTITIES', d.aoiMaxEntities, 1, 1000),
    inputQueueMax: int(env, 'INPUT_QUEUE_MAX', d.inputQueueMax, 1, 120),
    starveDecay: num(env, 'STARVE_DECAY', d.starveDecay, 0, 1),
    starveMaxRepeatTicks: int(env, 'STARVE_MAX_REPEAT_TICKS', d.starveMaxRepeatTicks, 0, 30),
    worldHalfExtent: num(env, 'WORLD_HALF_EXTENT', d.worldHalfExtent, 10, 1e6),
    spawnX: num(env, 'SPAWN_X', d.spawnX, -1e6, 1e6),
    spawnZ: num(env, 'SPAWN_Z', d.spawnZ, -1e6, 1e6),
    spawnRadius: num(env, 'SPAWN_RADIUS', d.spawnRadius, 0, 1e6),
    ...overrides,
  };
  if (cfg.tickRate % cfg.snapshotRate !== 0) {
    throw new Error(`config: SNAPSHOT_RATE (${cfg.snapshotRate}) must divide the tick rate (${cfg.tickRate})`);
  }
  if (cfg.aoiLeaveRadius < cfg.aoiEnterRadius) {
    throw new Error('config: AOI_LEAVE_RADIUS must be >= AOI_ENTER_RADIUS');
  }
  if (cfg.msgBurst < 1 || cfg.msgRate < cfg.tickRate) {
    throw new Error(`config: MSG_RATE must be at least the tick rate (${cfg.tickRate}/s inputs)`);
  }
  return cfg;
}

function raw(env: Env, key: string): string | undefined {
  const v = env[key];
  return v === undefined || v.trim() === '' ? undefined : v.trim();
}

function str(env: Env, key: string, def: string, pattern: RegExp): string {
  const v = raw(env, key);
  if (v === undefined) return def;
  if (!pattern.test(v)) throw new Error(`config: ${key}=${JSON.stringify(v)} does not match ${pattern}`);
  return v;
}

function num(env: Env, key: string, def: number, min: number, max: number): number {
  const v = raw(env, key);
  if (v === undefined) return def;
  const n = Number(v);
  if (!Number.isFinite(n) || n < min || n > max) {
    throw new Error(`config: ${key}=${JSON.stringify(v)} must be a number in [${min}, ${max}]`);
  }
  return n;
}

function int(env: Env, key: string, def: number, min: number, max: number): number {
  const n = num(env, key, def, min, max);
  if (!Number.isInteger(n)) throw new Error(`config: ${key} must be an integer`);
  return n;
}

function bool(env: Env, key: string, def: boolean): boolean {
  const v = raw(env, key);
  if (v === undefined) return def;
  if (/^(1|true|yes|on)$/i.test(v)) return true;
  if (/^(0|false|no|off)$/i.test(v)) return false;
  throw new Error(`config: ${key}=${JSON.stringify(v)} is not a boolean`);
}

function list(env: Env, key: string): string[] {
  const v = raw(env, key);
  return v === undefined ? [] : v.split(',').map((s) => s.trim()).filter(Boolean);
}
