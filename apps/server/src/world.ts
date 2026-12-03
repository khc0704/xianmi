import type { ServerConfig } from './config';
import { newId } from './ids';
import type { Logger } from './log';
import type { Metrics } from './metrics';
import { ZoneRoom } from './zone-room';
import { zoneDefinition } from './zones';

const REAP_EMPTY_LINE_TICKS = 60 * 30;

export class World {
  tick = 0;
  readonly lines: ZoneRoom[] = [];

  constructor(
    private readonly cfg: ServerConfig,
    private readonly log: Logger,
    private readonly metrics: Metrics,
    private readonly random: () => number = Math.random,
  ) {
    this.openLine();
  }

  get playerCount(): number {
    let n = 0;
    for (const l of this.lines) n += l.size;
    return n;
  }

  assign(preferred?: ZoneRoom): ZoneRoom | undefined {
    if (preferred && this.lines.includes(preferred) && !preferred.full) return preferred;
    const open = this.lines.find((l) => !l.full);
    if (open) return open;
    if (this.lines.length >= this.cfg.maxLines) return undefined;
    return this.openLine();
  }

  step(): void {
    this.tick++;
    for (const line of this.lines) line.step();
    for (let i = this.lines.length - 1; i >= 0; i--) {
      const l = this.lines[i]!;
      if (l.opts.line !== 1 && l.size === 0 && l.emptySinceTick >= 0 && this.tick - l.emptySinceTick > REAP_EMPTY_LINE_TICKS) {
        this.lines.splice(i, 1);
        this.log.info('line.close', { zone: l.opts.zoneId, line: l.opts.line, room: l.opts.instanceId });
      }
    }
  }

  private openLine(): ZoneRoom {
    const used = new Set(this.lines.map((l) => l.opts.line));
    let line = 1;
    while (used.has(line)) line++;
    const c = this.cfg;
    const zone = zoneDefinition(c.zoneId);
    const regions = c.spawnRegions ?? zone.spawnRegions;
    const seed = c.combatSeed !== undefined ? (c.combatSeed + line - 1) >>> 0 : Math.floor(this.random() * 0x1_0000_0000);
    const room = new ZoneRoom({
      zoneId: c.zoneId,
      line,
      instanceId: newId('zn'),
      startTick: this.tick,
      ticksPerSnapshot: c.tickRate / c.snapshotRate,
      capacity: c.lineCapacity,
      aoiEnterRadius: c.aoiEnterRadius,
      aoiLeaveRadius: c.aoiLeaveRadius,
      aoiMaxEntities: c.aoiMaxEntities,
      updateRates: { nearRadius: c.aoiNearRadius, midRadius: c.aoiMidRadius, midEvery: c.aoiMidEvery, farEvery: c.aoiFarEvery },
      inputQueue: {
        max: c.inputQueueMax,
        starveDecay: c.starveDecay,
        starveMaxRepeat: c.starveMaxRepeatTicks,
      },
      spawn: { x: c.spawnX, z: c.spawnZ, radius: c.spawnRadius },
      seed,
      ...(zone.walkable ? { walkable: zone.walkable } : {}),
      isLand: zone.isLand,
      ...(c.pvpMode ? { pvp: { mode: c.pvpMode } } : {}),
      respawnSeconds: c.respawnSeconds,
      autoplayLeash: zone.autoplayLeash,
      worldRadius: c.worldRadius,
      ...(c.spawners && regions.length > 0
        ? { spawner: { regions, playerClearance: c.spawnPlayerClearance, monsterCap: c.monsterCap } }
        : {}),
      lagComp: { interpMs: c.lagCompInterpMs, interpMaxMs: c.lagCompInterpMaxMs, toleranceMs: c.lagCompToleranceMs },
      random: this.random,
      log: this.log.child({ zone: c.zoneId, line }),
      counters: this.metrics.counters,
      clock: this.metrics.clock,
      onTiming: (simMs, netMs) => {
        this.metrics.simMs.add(simMs);
        this.metrics.netMs.add(netMs);
      },
    });
    this.lines.push(room);
    this.lines.sort((a, b) => a.opts.line - b.opts.line);
    this.log.info('line.open', { zone: c.zoneId, line, room: room.opts.instanceId, seed, pvp: c.pvpMode ?? 'off', regions: regions.length });
    return room;
  }
}
