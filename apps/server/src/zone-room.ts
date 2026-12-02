import {
  MOVEMENT_DT,
  createMovementState,
  isWithinMovementBounds,
  stepMovement,
  type MovementState,
} from '@xianmi/shared';
import {
  LIMITS,
  quantizeView,
  simulatedInput,
  viewsEqual,
  type EntityEnter,
  type EntityView,
  type InputMsg,
  type S2CMessage,
} from '@xianmi/shared/protocol';
import { SpatialGrid, selectNearest, type GridItem } from './aoi';
import { InputQueue, type InputQueueOptions, type PushResult } from './input-queue';
import { silentLogger, type Logger } from './log';
import type { Counters } from './metrics';

export interface ClientSink {
  send(msg: S2CMessage): void;
  congested(): boolean;
}

export interface ZoneRoomOptions {
  zoneId: string;
  line: number;
  instanceId: string;
  startTick: number;
  ticksPerSnapshot: number;
  capacity: number;
  aoiEnterRadius: number;
  aoiLeaveRadius: number;
  aoiMaxEntities: number;
  inputQueue: InputQueueOptions;
  worldHalfExtent: number;
  spawn: { x: number; z: number; radius: number };
  random?: () => number;
  log?: Logger;
  counters?: Counters;
}

const HANDLE_QUARANTINE_TICKS = 300;

export class Player implements GridItem {
  cellKey = Number.NaN;
  readonly queue: InputQueue;
  view: EntityView;
  viewTick: number;
  visible = new Set<Player>();
  lastSnapTick = -1;
  removed = false;
  private boundsWarned = false;

  constructor(
    readonly id: string,
    readonly name: string,
    readonly handle: number,
    readonly sink: ClientSink,
    public state: MovementState,
    readonly phase: number,
    queue: InputQueueOptions,
    tick: number,
  ) {
    this.queue = new InputQueue(queue);
    this.view = quantizeView(handle, state);
    this.viewTick = tick;
  }

  warnOnce(): boolean {
    if (this.boundsWarned) return false;
    this.boundsWarned = true;
    return true;
  }
}

class HandleAllocator {
  private next = 1;
  private readonly freed: Array<{ h: number; tick: number }> = [];

  alloc(tick: number): number | undefined {
    const head = this.freed[0];
    if (head && tick - head.tick >= HANDLE_QUARANTINE_TICKS) {
      this.freed.shift();
      return head.h;
    }
    if (this.next <= LIMITS.maxHandle) return this.next++;
    return undefined;
  }

  release(h: number, tick: number): void {
    this.freed.push({ h, tick });
  }
}

export class ZoneRoom {
  tick: number;
  emptySinceTick: number;
  private readonly players = new Map<string, Player>();
  private readonly grid: SpatialGrid<Player>;
  private readonly handles = new HandleAllocator();
  private readonly random: () => number;
  private readonly log: Logger;
  private readonly enter2: number;
  private readonly leave2: number;
  private readonly candidates: Player[] = [];
  private readonly dist: number[] = [];

  constructor(readonly opts: ZoneRoomOptions) {
    this.tick = opts.startTick;
    this.emptySinceTick = opts.startTick;
    this.grid = new SpatialGrid(Math.max(opts.aoiLeaveRadius, 1));
    this.random = opts.random ?? Math.random;
    this.log = opts.log ?? silentLogger;
    this.enter2 = opts.aoiEnterRadius * opts.aoiEnterRadius;
    this.leave2 = opts.aoiLeaveRadius * opts.aoiLeaveRadius;
  }

  get size(): number {
    return this.players.size;
  }

  get full(): boolean {
    return this.players.size >= this.opts.capacity;
  }

  get(id: string): Player | undefined {
    return this.players.get(id);
  }

  join(id: string, name: string, sink: ClientSink, state?: MovementState): Player | undefined {
    if (this.full || this.players.has(id)) return undefined;
    const handle = this.handles.alloc(this.tick);
    if (handle === undefined) return undefined;
    const start = state ? this.clampToWorld(state) : this.spawnState();
    const p = new Player(
      id,
      name,
      handle,
      sink,
      start,
      handle % this.opts.ticksPerSnapshot,
      this.opts.inputQueue,
      this.tick,
    );
    this.players.set(id, p);
    this.grid.insert(p, start.x, start.z);
    this.emptySinceTick = -1;
    return p;
  }

  leave(id: string): Player | undefined {
    const p = this.players.get(id);
    if (!p) return undefined;
    this.players.delete(id);
    this.grid.remove(p);
    this.handles.release(p.handle, this.tick);
    p.removed = true;
    p.visible.clear();
    if (this.players.size === 0) this.emptySinceTick = this.tick;
    return p;
  }

  queueInput(p: Player, msg: InputMsg): PushResult {
    const input = simulatedInput(msg);
    const r = p.queue.push(msg.seq, input);
    if (r !== 'queued') this.opts.counters?.inc(`input.${r}`);
    return r;
  }

  step(): void {
    const tick = ++this.tick;
    const counters = this.opts.counters;

    for (const p of this.players.values()) {
      const input = p.queue.next();
      let next = stepMovement(p.state, input, MOVEMENT_DT);
      if (!isWithinMovementBounds(next)) {
        counters?.inc('sim.bounds_violation');
        if (p.warnOnce()) this.log.error('sim.bounds_violation', { player: p.id, state: next });
        next = { ...p.state, vx: 0, vz: 0, vy: 0 };
      }
      next = this.clampToWorld(next);
      p.state = next;
      this.grid.update(p, next.x, next.z);
      const view = quantizeView(p.handle, next);
      if (!viewsEqual(view, p.view)) {
        p.view = view;
        p.viewTick = tick;
      }
    }

    const every = this.opts.ticksPerSnapshot;
    for (const p of this.players.values()) {
      if ((tick + p.phase) % every === 0) this.replicate(p);
    }
  }

  private replicate(o: Player): void {
    const counters = this.opts.counters;
    if (o.sink.congested()) {
      counters?.inc('snap.skipped_congested');
      return;
    }
    const tick = this.tick;
    const { x, z } = o.state;
    const cand = this.candidates;
    const dist = this.dist;
    cand.length = 0;
    this.grid.query(x, z, this.opts.aoiLeaveRadius, cand);

    let n = 0;
    for (let i = 0; i < cand.length; i++) {
      const e = cand[i]!;
      if (e === o) continue;
      const dx = e.state.x - x;
      const dz = e.state.z - z;
      const d2 = dx * dx + dz * dz;
      if (d2 <= this.enter2 || (d2 <= this.leave2 && o.visible.has(e))) {
        cand[n] = e;
        dist[n] = d2;
        n++;
      }
    }
    if (n > this.opts.aoiMaxEntities) {
      dist.length = n;
      cand.length = n;
      selectNearest(cand, dist, this.opts.aoiMaxEntities);
      n = this.opts.aoiMaxEntities;
    }
    cand.length = n;

    const next = new Set<Player>(cand);
    const left: number[] = [];
    for (const e of o.visible) if (!next.has(e)) left.push(e.handle);
    const entered: EntityEnter[] = [];
    const changed: EntityView[] = [];
    for (const e of cand) {
      if (!o.visible.has(e)) {
        entered.push({ id: e.id, kind: 'player', name: e.name, view: e.view });
      } else if (e.viewTick > o.lastSnapTick) {
        changed.push(e.view);
      }
    }
    o.visible = next;
    o.lastSnapTick = tick;

    if (left.length > 0) o.sink.send({ t: 'leave', tick, hs: left });
    if (entered.length > 0) o.sink.send({ t: 'enter', tick, ents: entered });
    o.sink.send({ t: 'snap', tick, ack: o.queue.ackSeq, you: o.state, ents: changed });
    counters?.inc('snap.sent');
    counters?.inc('snap.entities', changed.length);
    if (entered.length) counters?.inc('aoi.enter', entered.length);
    if (left.length) counters?.inc('aoi.leave', left.length);
  }

  private spawnState(): MovementState {
    const { x, z, radius } = this.opts.spawn;
    const r = radius * Math.sqrt(this.random());
    const a = this.random() * 2 * Math.PI;
    return this.clampToWorld(createMovementState(x + r * Math.cos(a), z + r * Math.sin(a)));
  }

  private clampToWorld(s: MovementState): MovementState {
    const e = this.opts.worldHalfExtent;
    const outX = s.x < -e || s.x > e;
    const outZ = s.z < -e || s.z > e;
    if (!outX && !outZ) return s;
    return {
      ...s,
      x: outX ? Math.max(-e, Math.min(e, s.x)) : s.x,
      z: outZ ? Math.max(-e, Math.min(e, s.z)) : s.z,
      vx: outX ? 0 : s.vx,
      vz: outZ ? 0 : s.vz,
    };
  }

  allPlayers(): IterableIterator<Player> {
    return this.players.values();
  }
}
