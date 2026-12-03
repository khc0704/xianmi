import { MOVEMENT, type PvpMode } from '@xianmi/shared';
import { LIMITS } from '@xianmi/shared/protocol';
import type { SpawnRegionConfig } from './spawner';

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
  aoiNearRadius: number;
  aoiMidRadius: number;
  aoiMidEvery: number;
  aoiFarEvery: number;
  wireCodecs: WireCodecName[];
  inputQueueMax: number;
  starveDecay: number;
  starveMaxRepeatTicks: number;
  spawnX: number;
  spawnZ: number;
  spawnRadius: number;
  respawnSeconds: number;
  worldRadius: number;
  pvpMode?: PvpMode;
  combatSeed?: number;
  lagCompInterpMs: number;
  lagCompInterpMaxMs: number;
  lagCompToleranceMs: number;
  rttProbeMs: number;

  spawners: boolean;
  spawnRegions?: SpawnRegionConfig[];
  spawnPlayerClearance: number;
  monsterCap: number;
}

export type LogLevel = 'debug' | 'info' | 'warn' | 'error' | 'silent';
export type WireCodecName = 'binary' | 'json';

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
  helloTimeoutMs: 15_000,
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
  aoiNearRadius: 20,
  aoiMidRadius: 40,
  aoiMidEvery: 2,
  aoiFarEvery: 3,
  wireCodecs: ['binary', 'json'],
  inputQueueMax: 8,
  starveDecay: 0.7,
  starveMaxRepeatTicks: 4,
  spawnX: 0,
  spawnZ: 0,
  spawnRadius: 8,
  respawnSeconds: 5,
  worldRadius: 400,
  lagCompInterpMs: 100,
  lagCompInterpMaxMs: 250,
  lagCompToleranceMs: 50,
  rttProbeMs: 2_000,

  spawners: true,
  spawnPlayerClearance: 16,
  monsterCap: 120,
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
    aoiNearRadius: num(env, 'AOI_NEAR_RADIUS', d.aoiNearRadius, 0, 10_000),
    aoiMidRadius: num(env, 'AOI_MID_RADIUS', d.aoiMidRadius, 0, 10_000),
    aoiMidEvery: int(env, 'AOI_MID_EVERY', d.aoiMidEvery, 1, LIMITS.maxUpdateEvery),
    aoiFarEvery: int(env, 'AOI_FAR_EVERY', d.aoiFarEvery, 1, LIMITS.maxUpdateEvery),
    wireCodecs: wireCodecs(env, 'WIRE_CODECS', d.wireCodecs),
    inputQueueMax: int(env, 'INPUT_QUEUE_MAX', d.inputQueueMax, 1, 120),
    starveDecay: num(env, 'STARVE_DECAY', d.starveDecay, 0, 1),
    starveMaxRepeatTicks: int(env, 'STARVE_MAX_REPEAT_TICKS', d.starveMaxRepeatTicks, 0, 30),
    spawnX: num(env, 'SPAWN_X', d.spawnX, -1e6, 1e6),
    spawnZ: num(env, 'SPAWN_Z', d.spawnZ, -1e6, 1e6),
    spawnRadius: num(env, 'SPAWN_RADIUS', d.spawnRadius, 0, 1e6),
    respawnSeconds: num(env, 'RESPAWN_SECONDS', d.respawnSeconds, 0, 3600),
    worldRadius: num(env, 'WORLD_RADIUS', d.worldRadius, 10, 1e6),
    pvpMode: pvpMode(env, 'PVP_MODE'),
    combatSeed: optionalInt(env, 'COMBAT_SEED', 0, 0xffffffff),
    lagCompInterpMs: num(env, 'LAGCOMP_INTERP_MS', d.lagCompInterpMs, 0, 1000),
    lagCompInterpMaxMs: num(env, 'LAGCOMP_INTERP_MAX_MS', d.lagCompInterpMaxMs, 0, 1000),
    lagCompToleranceMs: num(env, 'LAGCOMP_TOLERANCE_MS', d.lagCompToleranceMs, 0, 1000),
    rttProbeMs: int(env, 'RTT_PROBE_MS', d.rttProbeMs, 100, 600_000),

    spawners: bool(env, 'SPAWNERS', d.spawners),
    spawnRegions: spawnRegions(env, 'SPAWN_REGIONS'),
    spawnPlayerClearance: num(env, 'SPAWN_PLAYER_CLEARANCE', d.spawnPlayerClearance, 0, 1000),
    monsterCap: int(env, 'MONSTER_CAP', d.monsterCap, 0, 10_000),
    ...overrides,
  };
  if (cfg.tickRate % cfg.snapshotRate !== 0) {
    throw new Error(`config: SNAPSHOT_RATE (${cfg.snapshotRate}) must divide the tick rate (${cfg.tickRate})`);
  }
  if (cfg.aoiMidRadius < cfg.aoiNearRadius) {
    throw new Error('config: AOI_MID_RADIUS must be >= AOI_NEAR_RADIUS');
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

function optionalInt(env: Env, key: string, min: number, max: number): number | undefined {
  return raw(env, key) === undefined ? undefined : int(env, key, 0, min, max);
}

function wireCodecs(env: Env, key: string, def: WireCodecName[]): WireCodecName[] {
  const names = list(env, key);
  if (names.length === 0) return def;
  for (const n of names) {
    if (n !== 'binary' && n !== 'json') throw new Error(`config: ${key} accepts binary and json, got ${JSON.stringify(n)}`);
  }
  return [...new Set(names as WireCodecName[])];
}

function pvpMode(env: Env, key: string): PvpMode | undefined {
  const v = str(env, key, 'off', /^(off|duel|teams)$/);
  return v === 'off' ? undefined : (v as PvpMode);
}

function spawnRegions(env: Env, key: string): SpawnRegionConfig[] | undefined {
  const v = raw(env, key);
  if (v === undefined) return undefined;
  const fail = (why: string): never => {
    throw new Error(`config: ${key} ${why}`);
  };
  let parsed: unknown;
  try {
    parsed = JSON.parse(v);
  } catch {
    return fail('is not valid JSON');
  }
  if (!Array.isArray(parsed)) return fail('must be a JSON array of regions');
  const fields = ['id', 'x', 'z', 'radius', 'packs', 'packSize', 'packSpread', 'golemChance', 'maxGolems', 'respawnSeconds'];
  return parsed.map((r: unknown, i): SpawnRegionConfig => {
    if (typeof r !== 'object' || r === null || Array.isArray(r)) return fail(`[${i}] must be an object`);
    const o = r as Record<string, unknown>;
    for (const k of Object.keys(o)) if (!fields.includes(k)) fail(`[${i}] has unknown field ${k}`);
    const n = (k: string, min: number, max: number, integer = false): number => {
      const x = o[k];
      if (typeof x !== 'number' || !Number.isFinite(x) || x < min || x > max || (integer && !Number.isInteger(x))) {
        return fail(`[${i}].${k} must be a${integer ? 'n integer' : ' number'} in [${min}, ${max}]`);
      }
      return x;
    };
    if (typeof o.id !== 'string' || !/^[a-z0-9_-]{1,32}$/.test(o.id)) fail(`[${i}].id must match /^[a-z0-9_-]{1,32}$/`);
    const size = o.packSize;
    if (!Array.isArray(size) || size.length !== 2) return fail(`[${i}].packSize must be [min, max]`);
    const [lo, hi] = size as unknown[];
    if (!Number.isInteger(lo) || !Number.isInteger(hi) || (lo as number) < 1 || (hi as number) < (lo as number) || (hi as number) > 50) {
      fail(`[${i}].packSize must be integers with 1 <= min <= max <= 50`);
    }
    return {
      id: o.id as string,
      x: n('x', -1e6, 1e6),
      z: n('z', -1e6, 1e6),
      radius: n('radius', 0, 1e4),
      packs: n('packs', 0, 100, true),
      packSize: [lo as number, hi as number],
      packSpread: n('packSpread', 0, 100),
      golemChance: n('golemChance', 0, 1),
      maxGolems: n('maxGolems', 0, 100, true),
      respawnSeconds: n('respawnSeconds', 0, 86_400),
    };
  });
}
