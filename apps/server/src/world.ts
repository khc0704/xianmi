// World: the zone lines (分線) hosted by this process. Owner: backend engineer.
//
// Today one process hosts one map with up to `maxLines` lines; when a line is full a new one opens,
// and an empty extra line is closed after a while. In the target topology (architecture §5) each
// line / instance can live in its own process behind the gateway; the gateway only talks to rooms
// through `assign` / `ZoneRoom` / `ClientSink`, so that split does not change the room code.
import type { ServerConfig } from './config';
import { newId } from './ids';
import type { Logger } from './log';
import type { Metrics } from './metrics';
import { ZoneRoom } from './zone-room';

/** An extra line that stays empty this long is closed (ticks). */
const REAP_EMPTY_LINE_TICKS = 60 * 30;

export class World {
  /** Global tick shared by every line in this process. */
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

  /** Pick a line for a joining player: `preferred` if it has room, else the first with room, else a new line. */
  assign(preferred?: ZoneRoom): ZoneRoom | undefined {
    if (preferred && this.lines.includes(preferred) && !preferred.full) return preferred;
    const open = this.lines.find((l) => !l.full);
    if (open) return open;
    if (this.lines.length >= this.cfg.maxLines) return undefined;
    return this.openLine();
  }

  /** One world tick: step every line, then close idle extra lines. */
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
      inputQueue: {
        max: c.inputQueueMax,
        starveDecay: c.starveDecay,
        starveMaxRepeat: c.starveMaxRepeatTicks,
      },
      worldHalfExtent: c.worldHalfExtent,
      spawn: { x: c.spawnX, z: c.spawnZ, radius: c.spawnRadius },
      random: this.random,
      log: this.log.child({ zone: c.zoneId, line }),
      counters: this.metrics.counters,
    });
    this.lines.push(room);
    this.lines.sort((a, b) => a.opts.line - b.opts.line);
    this.log.info('line.open', { zone: c.zoneId, line, room: room.opts.instanceId });
    return room;
  }
}
