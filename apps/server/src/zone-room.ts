import {
  COMBAT,
  createAutoplay,
  createCombatWorld,
  getEntities,
  getEntity,
  isWithinMovementBounds,
  removeEntity,
  spawnEnemy,
  spawnPlayer,
  stepCombat,
  type Autoplay,
  type CombatButton,
  type CombatEntityView,
  type CombatEvent,
  type CombatInput,
  type CombatWorld,
  type CombatWorldOptions,
  type EnemyKind,
  type EntityId,
  type EntityKind,
  type MovementInput,
  type MovementState,
  type PvpMode,
  type Team,
} from '@xianmi/shared';
import {
  LIMITS,
  NO_BUTTONS,
  combatViewOf,
  combatViewsEqual,
  cooldownTicks,
  decodeInput,
  isUpdateDue,
  netEventHandles,
  netEventPosition,
  pressedFromBits,
  quantizeView,
  toNetEvent,
  viewsEqual,
  type CombatView,
  type DecodedInput,
  type EntityEnter,
  type EntityView,
  type InputMsg,
  type NetEvent,
  type S2CMessage,
  type UpdateRate,
} from '@xianmi/shared/protocol';
import { SpatialGrid, selectNearest, type GridItem } from './aoi';
import { EventLog, type Routed } from './event-log';
import { InputQueue, type InputQueueOptions, type PushResult } from './input-queue';
import { silentLogger, type Logger } from './log';
import type { Counters } from './metrics';
import { Spawner, type SpawnSite, type SpawnerOptions } from './spawner';

export interface ClientSink {
  send(msg: S2CMessage): void;
  congested(): boolean;
}

export interface LagCompOptions {
  interpMs: number;
  interpMaxMs: number;
  toleranceMs: number;
}

export interface UpdateRateOptions {
  nearRadius: number;
  midRadius: number;
  midEvery: number;
  farEvery: number;
}

interface Visibility {
  every: number;
  sentTick: number;
  seenTick: number;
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
  updateRates?: UpdateRateOptions;
  inputQueue: InputQueueOptions;
  spawn: { x: number; z: number; radius: number };
  seed: number;
  walkable?: CombatWorldOptions['walkable'];
  isLand?: (x: number, z: number) => boolean;
  pvp?: CombatWorldOptions['pvp'];
  respawnSeconds: number;
  autoplayLeash: number;
  worldRadius?: number;
  spawner?: Omit<SpawnerOptions, 'tickRate'>;
  lagComp?: LagCompOptions;
  random?: () => number;
  log?: Logger;
  counters?: Counters;
  clock?: () => number;
  onTiming?: (simMs: number, netMs: number) => void;
}

const TICK_RATE = COMBAT.tickRate;
const TICK_MS = 1000 / TICK_RATE;
const HANDLE_QUARANTINE_TICKS = 300;
const EVENT_KEEP_TICKS = TICK_RATE;
const RESPAWN_ENEMY_CLEARANCE = 10;
const RESPAWN_ATTEMPTS = 16;
const DEFAULT_LAG_COMP: LagCompOptions = { interpMs: 100, interpMaxMs: 250, toleranceMs: 50 };
const QUEUE_SLACK_TICKS = 3;
const UNMEASURED_RTT_MS = 1000;
const VIEW_FUTURE_SLACK_TICKS = 3;
const VIEW_BEHIND_LOG_SLACK_TICKS = 15;
const VIEW_STRIKE_INTERVAL_TICKS = TICK_RATE;
const RATE_WINDOW_TICKS = 3 * TICK_RATE;
const RATE_WINDOW_ALLOWANCE = RATE_WINDOW_TICKS * 1.25 + 20;
const NO_PRESS: Partial<Record<CombatButton, boolean>> = Object.freeze({});
const RATE_HYSTERESIS_M = 2;
const SORT_KEY_SLOTS = 0x10000;
const AOI_CAP_KEEP_D2 = 0.8;
const AUTOPLAY_TOGGLE_WINDOW_TICKS = 3 * TICK_RATE;
const AUTOPLAY_TOGGLES_PER_WINDOW = 6;

export class Replica implements GridItem {
  cellKey = Number.NaN;
  view: EntityView;
  viewTick: number;
  combat: CombatView;
  combatTick: number;
  seenTick: number;
  observerStamp = 0;
  observerVis: Visibility | undefined;

  constructor(
    readonly id: EntityId,
    readonly handle: number,
    readonly kind: EntityKind,
    readonly team: Team,
    readonly name: string,
    readonly faction: string | undefined,
    public live: CombatEntityView,
    tick: number,
  ) {
    this.view = quantizeView(handle, live.movement);
    this.combat = combatViewOf(handle, live, tick);
    this.viewTick = tick;
    this.combatTick = tick;
    this.seenTick = tick;
  }

  get state(): MovementState {
    return this.live.movement;
  }

  enterInfo(): EntityEnter {
    return {
      id: this.id,
      kind: this.kind,
      team: this.team,
      name: this.name,
      ...(this.faction !== undefined ? { faction: this.faction } : {}),
      view: this.view,
      combat: this.combat,
    };
  }
}

export class Player extends Replica {
  queue: InputQueue;
  readonly visible = new Map<Replica, Visibility>();
  lastSnapTick: number;
  lastEventTick: number;
  removed = false;
  respawnAtTick = -1;
  rttMs: number | undefined;
  jitterMs = 0;
  rateWindowStart: number;
  rateCount = 0;
  lastViewStrikeTick = Number.NEGATIVE_INFINITY;
  autoplay: Autoplay | undefined;
  autoToggleWindowStart = Number.NEGATIVE_INFINITY;
  autoToggleCount = 0;
  private boundsWarned = false;

  constructor(
    id: EntityId,
    handle: number,
    name: string,
    faction: string | undefined,
    live: CombatEntityView,
    tick: number,
    public sink: ClientSink | undefined,
    readonly phase: number,
    private readonly queueOpts: InputQueueOptions,
  ) {
    super(id, handle, 'cultivator', 'player', name, faction, live, tick);
    this.queue = new InputQueue(queueOpts);
    this.lastSnapTick = tick;
    this.lastEventTick = tick;
    this.rateWindowStart = tick;
  }

  get attached(): boolean {
    return this.sink !== undefined;
  }

  resetConnection(sink: ClientSink | undefined, tick: number): void {
    this.sink = sink;
    this.queue = new InputQueue(this.queueOpts);
    this.visible.clear();
    this.lastSnapTick = tick;
    this.lastEventTick = tick;
    this.rttMs = undefined;
    this.jitterMs = 0;
    this.rateWindowStart = tick;
    this.rateCount = 0;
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

export type AutoplayToggleResult = 'on' | 'off' | 'dead' | 'rate_limited';

export interface JoinOptions {
  faction?: string;
  at?: { x: number; z: number };
}

export interface QueueResult {
  result: PushResult;
  strike?: string;
}

export class ZoneRoom {
  tick: number;
  emptySinceTick: number;
  readonly world: CombatWorld;
  readonly tickOffset: number;
  private readonly players = new Map<string, Player>();
  private readonly replicas = new Map<EntityId, Replica>();
  private readonly byHandle = new Map<number, Replica>();
  private readonly grid: SpatialGrid<Replica>;
  private readonly handles = new HandleAllocator();
  private readonly events = new EventLog<Replica>(EVENT_KEEP_TICKS);
  private readonly spawner: Spawner | undefined;
  private readonly random: () => number;
  private readonly log: Logger;
  private readonly isLand: (x: number, z: number) => boolean;
  private readonly lagComp: LagCompOptions;
  private readonly respawnTicks: number;
  private readonly enter2: number;
  private readonly leave2: number;
  private readonly candidates: Replica[] = [];
  private observerStamp = 0;
  private readonly stagedViews: EntityView[] = [];
  private sortKeys: Float64Array = new Float64Array(64);
  private dist: Float64Array = new Float64Array(256);
  private readonly inputs = new Map<EntityId, CombatInput>();
  private readonly site: SpawnSite;

  constructor(readonly opts: ZoneRoomOptions) {
    this.tick = opts.startTick;
    this.emptySinceTick = opts.startTick;
    this.world = createCombatWorld({
      seed: opts.seed,
      idPrefix: opts.instanceId,
      ...(opts.walkable ? { walkable: opts.walkable } : {}),
      ...(opts.pvp ? { pvp: opts.pvp } : {}),
    });
    this.tickOffset = opts.startTick + 1 - this.world.tick;
    this.grid = new SpatialGrid(Math.max(opts.aoiLeaveRadius, 1));
    this.random = opts.random ?? Math.random;
    this.log = opts.log ?? silentLogger;
    this.isLand = opts.isLand ?? (() => true);
    this.lagComp = opts.lagComp ?? DEFAULT_LAG_COMP;
    this.respawnTicks = Math.max(1, Math.round(opts.respawnSeconds * TICK_RATE));
    this.enter2 = opts.aoiEnterRadius * opts.aoiEnterRadius;
    this.leave2 = opts.aoiLeaveRadius * opts.aoiLeaveRadius;
    this.spawner = opts.spawner
      ? new Spawner({ ...opts.spawner, tickRate: TICK_RATE }, this.random, opts.startTick + 1)
      : undefined;
    this.site = {
      isLand: this.isLand,
      nearestPlayerDistance: (x, z, within) => this.nearestDistance(x, z, within, 'player'),
      aliveEnemies: () => this.aliveEnemies(),
      spawn: (kind, x, z) => this.spawnEnemyAt(kind, x, z),
    };
  }

  get size(): number {
    return this.players.size;
  }

  get full(): boolean {
    return this.players.size >= this.opts.capacity;
  }

  get pvpMode(): PvpMode | undefined {
    return this.opts.pvp?.mode;
  }

  get entityCount(): number {
    return this.replicas.size;
  }

  get spawnerStats(): Spawner['stats'] | undefined {
    return this.spawner?.stats;
  }

  get(id: string): Player | undefined {
    return this.players.get(id);
  }

  entity(id: EntityId): CombatEntityView | undefined {
    return getEntity(this.world, id);
  }

  replica(id: EntityId): Replica | undefined {
    return this.replicas.get(id);
  }

  allPlayers(): IterableIterator<Player> {
    return this.players.values();
  }

  aliveEnemies(): number {
    let n = 0;
    for (const r of this.replicas.values()) if (r.team === 'enemy' && r.live.action !== 'dead') n++;
    return n;
  }

  regionAlive(regionId: string): ReturnType<Spawner['aliveIn']> | undefined {
    return this.spawner?.aliveIn(regionId);
  }

  join(id: string, name: string, sink: ClientSink, opts: JoinOptions = {}): Player | undefined {
    if (this.full || this.players.has(id)) return undefined;
    const handle = this.handles.alloc(this.tick);
    if (handle === undefined) return undefined;
    const faction = opts.faction;
    const at = opts.at ?? this.safeSpawnPoint();
    spawnPlayer(this.world, { id, x: at.x, z: at.z, ...(faction !== undefined ? { faction } : {}) });
    const live = getEntity(this.world, id)!;
    const p = new Player(id, handle, name, faction, live, this.tick, sink, handle % this.opts.ticksPerSnapshot, this.opts.inputQueue);
    this.addReplica(p);
    this.players.set(id, p);
    this.emptySinceTick = -1;
    return p;
  }

  detach(id: string): Player | undefined {
    const p = this.players.get(id);
    if (!p || !p.attached) return undefined;
    p.resetConnection(undefined, this.tick);
    return p;
  }

  attach(id: string, sink: ClientSink): Player | undefined {
    const p = this.players.get(id);
    if (!p || p.attached) return undefined;
    p.resetConnection(sink, this.tick);
    return p;
  }

  leave(id: string): Player | undefined {
    const p = this.players.get(id);
    if (!p) return undefined;
    this.players.delete(id);
    this.dropReplica(p);
    removeEntity(this.world, id);
    p.removed = true;
    p.visible.clear();
    p.sink = undefined;
    if (this.players.size === 0) this.emptySinceTick = this.tick;
    return p;
  }

  spawnEnemyAt(kind: EnemyKind, x: number, z: number): EntityId {
    const id = spawnEnemy(this.world, kind, x, z);
    const handle = this.handles.alloc(this.tick);
    const live = getEntity(this.world, id)!;
    if (handle === undefined) {
      removeEntity(this.world, id);
      this.opts.counters?.inc('spawn.no_handle');
      return id;
    }
    this.addReplica(new Replica(id, handle, kind, 'enemy', '', undefined, live, this.tick));
    this.opts.counters?.inc('spawn.enemy');
    return id;
  }

  queueInput(p: Player, msg: InputMsg): QueueResult {
    const counters = this.opts.counters;
    const result = p.queue.push(msg.seq, decodeInput(msg));
    if (result !== 'queued') counters?.inc(`input.${result}`);
    let strike: string | undefined = result === 'stale' ? 'stale input seq' : undefined;

    if (this.tick - p.rateWindowStart >= RATE_WINDOW_TICKS) {
      p.rateWindowStart = this.tick;
      p.rateCount = 0;
    }
    if (++p.rateCount > RATE_WINDOW_ALLOWANCE) {
      p.rateCount = 0;
      counters?.inc('input.rate_strike');
      strike ??= 'input rate';
    }

    if (msg.vt !== undefined && this.tick - p.lastViewStrikeTick >= VIEW_STRIKE_INTERVAL_TICKS) {
      const behind = this.tick - msg.vt;
      if (behind < -VIEW_FUTURE_SLACK_TICKS) {
        p.lastViewStrikeTick = this.tick;
        counters?.inc('input.viewtick_strike');
        strike ??= 'viewTick in the future';
      } else if (behind > this.expectedViewLag(p) + VIEW_BEHIND_LOG_SLACK_TICKS) {
        p.lastViewStrikeTick = this.tick;
        counters?.inc('input.viewtick_behind');
        this.log.debug('lagcomp.view_behind', { player: p.id, behind, rttMs: p.rttMs });
      }
    }
    return strike === undefined ? { result } : { result, strike };
  }

  setAutoplay(p: Player, on: boolean): { result: AutoplayToggleResult; strike?: string } {
    const counters = this.opts.counters;
    if (this.tick - p.autoToggleWindowStart >= AUTOPLAY_TOGGLE_WINDOW_TICKS) {
      p.autoToggleWindowStart = this.tick;
      p.autoToggleCount = 0;
    }
    if (++p.autoToggleCount > AUTOPLAY_TOGGLES_PER_WINDOW) {
      counters?.inc('autoplay.rate_limited');
      return { result: 'rate_limited', strike: 'autoplay toggle rate' };
    }
    if (!on) {
      this.stopAutoplay(p, 'request');
      return { result: 'off' };
    }
    if (p.live.action === 'dead') return { result: 'dead' };
    if (!p.autoplay) {
      const { x, z } = p.state;
      p.autoplay = createAutoplay({ anchor: { x, z }, leashRadius: this.opts.autoplayLeash });
      counters?.inc('autoplay.on');
    }
    return { result: 'on' };
  }

  private stopAutoplay(p: Player, reason: 'request' | 'manual' | 'death'): void {
    if (!p.autoplay) return;
    p.autoplay = undefined;
    this.opts.counters?.inc(`autoplay.off_${reason}`);
  }

  rewindAllowance(p: Player): number {
    return Math.min(COMBAT.maxRewindTicks, this.expectedViewLag(p));
  }

  private expectedViewLag(p: Player): number {
    const lc = this.lagComp;
    const rtt = p.rttMs ?? UNMEASURED_RTT_MS;
    const snapshotIntervalMs = this.opts.ticksPerSnapshot * TICK_MS;
    const interp = Math.min(lc.interpMaxMs, Math.max(lc.interpMs, snapshotIntervalMs + 2 * p.jitterMs));
    return Math.ceil((rtt + interp + lc.toleranceMs) / TICK_MS) + QUEUE_SLACK_TICKS;
  }

  step(): void {
    const tick = ++this.tick;
    const clock = this.opts.clock;
    const t0 = clock?.() ?? 0;

    this.respawnDue(tick);
    this.spawner?.update(tick, this.site);

    const inputs = this.inputs;
    inputs.clear();
    for (const p of this.players.values()) {
      const input = this.playerInput(p, tick);
      if (input) inputs.set(p.id, input);
    }
    const events = stepCombat(this.world, inputs);
    this.stopAutoplayOnDeath(events);
    this.syncReplicas(tick);
    this.recordEvents(tick, events);
    const t1 = clock?.() ?? 0;

    const every = this.opts.ticksPerSnapshot;
    for (const p of this.players.values()) {
      if (p.attached && (tick + p.phase) % every === 0) this.replicate(p);
    }
    if (clock) this.opts.onTiming?.(t1 - t0, clock() - t1);
  }

  private playerInput(p: Player, tick: number): CombatInput | undefined {
    const manual = p.attached ? p.queue.next() : undefined;
    if (p.autoplay && manual && isManualControl(manual)) this.stopAutoplay(p, 'manual');
    if (p.autoplay) {
      const auto = p.autoplay.decide(this.world, p.id);
      return { ...auto, move: this.leashed(p, auto.move) };
    }
    return manual && this.combatInput(p, manual, tick);
  }

  private stopAutoplayOnDeath(events: readonly CombatEvent[]): void {
    for (const e of events) {
      if (e.type !== 'death') continue;
      const p = this.players.get(e.target);
      if (p) this.stopAutoplay(p, 'death');
    }
  }

  private combatInput(p: Player, d: DecodedInput, tick: number): CombatInput {
    const input: CombatInput = {
      move: this.leashed(p, d.move),
      aimX: d.aimX,
      aimZ: d.aimZ,
      pressed: d.buttons === NO_BUTTONS ? NO_PRESS : pressedFromBits(d.buttons),
    };
    if (d.viewTick !== undefined) {
      const earliest = tick - this.rewindAllowance(p);
      let vt = d.viewTick;
      if (vt < earliest) {
        vt = earliest;
        this.opts.counters?.inc('lagcomp.clamped');
      }
      input.viewTick = Math.min(vt, tick) - this.tickOffset;
    }
    return input;
  }

  private leashed(p: Player, move: MovementInput): MovementInput {
    const limit = this.opts.worldRadius;
    if (limit === undefined) return move;
    const { x, z } = p.state;
    const dx = x - this.opts.spawn.x;
    const dz = z - this.opts.spawn.z;
    const d = Math.hypot(dx, dz);
    if (d <= limit) return move;
    this.opts.counters?.inc('sim.leash');
    return { moveX: -dx / d, moveZ: -dz / d, toggleFlight: move.toggleFlight };
  }

  private addReplica(r: Replica): void {
    this.replicas.set(r.id, r);
    this.byHandle.set(r.handle, r);
    this.grid.insert(r, r.state.x, r.state.z);
  }

  private dropReplica(r: Replica): void {
    this.replicas.delete(r.id);
    if (this.byHandle.get(r.handle) === r) this.byHandle.delete(r.handle);
    this.grid.remove(r);
    this.handles.release(r.handle, this.tick);
  }

  private syncReplicas(tick: number): void {
    let seen = 0;
    for (const v of getEntities(this.world)) {
      const r = this.replicas.get(v.id);
      if (!r) continue;
      seen++;
      r.seenTick = tick;
      r.live = v;
      const m = v.movement;
      this.grid.update(r, m.x, m.z);
      const view = quantizeView(r.handle, m);
      if (!viewsEqual(view, r.view)) {
        r.view = view;
        r.viewTick = tick;
      }
      const cv = combatViewOf(r.handle, v, tick);
      if (!combatViewsEqual(cv, r.combat)) {
        r.combat = cv;
        r.combatTick = tick;
      }
      if (r instanceof Player) this.checkPlayer(r, tick);
    }
    if (seen === this.replicas.size) return;
    for (const r of [...this.replicas.values()]) {
      if (r.seenTick === tick) continue;
      if (r instanceof Player) {
        this.log.error('sim.player_missing', { player: r.id });
        continue;
      }
      this.dropReplica(r);
      this.spawner?.onEnemyGone(r.id, tick);
    }
  }

  private checkPlayer(p: Player, tick: number): void {
    const v = p.live;
    if (v.action === 'dead') {
      if (p.respawnAtTick < 0) {
        p.respawnAtTick = tick + this.respawnTicks;
        this.opts.counters?.inc('player.death');
      }
      return;
    }
    if ((v.action === 'idle' || v.action === 'move') && !isWithinMovementBounds(v.movement)) {
      this.opts.counters?.inc('sim.bounds_violation');
      if (p.warnOnce()) this.log.error('sim.bounds_violation', { player: p.id, state: v.movement });
    }
  }

  private respawnDue(tick: number): void {
    for (const p of this.players.values()) {
      if (p.respawnAtTick < 0 || tick < p.respawnAtTick) continue;
      p.respawnAtTick = -1;
      const at = this.safeSpawnPoint();
      spawnPlayer(this.world, { id: p.id, x: at.x, z: at.z, ...(p.faction !== undefined ? { faction: p.faction } : {}) });
      p.live = getEntity(this.world, p.id)!;
      this.opts.counters?.inc('player.respawn');
    }
  }

  private recordEvents(tick: number, events: readonly CombatEvent[]): void {
    const counters = this.opts.counters;
    const items: Routed<Replica>[] = [];
    for (const e of events) {
      const ev = toNetEvent(e, this.handleOf, this.tickOffset);
      const hs = netEventHandles(ev);
      const a = hs[0] ? this.byHandle.get(hs[0]) : undefined;
      const b = hs[1] ? this.byHandle.get(hs[1]) : undefined;
      const pos = netEventPosition(ev) ?? (a ?? b)?.state;
      if (!pos) continue;
      items.push({ ev, a, b, x: pos.x, z: pos.z });
      if (e.type === 'death' && a?.team === 'enemy') this.spawner?.onEnemyGone(a.id, tick);
      counters?.inc(`combat.${e.type}`);
    }
    this.events.push(tick, items);
  }

  private readonly handleOf = (id: EntityId): number => this.replicas.get(id)?.handle ?? 0;

  private replicate(o: Player): void {
    const counters = this.opts.counters;
    const sink = o.sink!;
    if (sink.congested()) {
      counters?.inc('snap.skipped_congested');
      return;
    }
    const tick = this.tick;
    const { x, z } = o.state;
    const visible = o.visible;
    const stamp = this.stampVisible(o);
    const cand = this.candidates;
    const n = this.selectInterest(o, stamp);

    const entered: EntityEnter[] = [];
    const changedCombat: CombatView[] = [];
    const rateChanges: UpdateRate[] = [];
    let changedCount = 0;
    const tps = this.opts.ticksPerSnapshot;
    for (let i = 0; i < n; i++) {
      const e = cand[i]!;
      let vis = e.observerStamp === stamp ? e.observerVis : undefined;
      const isNew = vis === undefined;
      if (vis === undefined) {
        entered.push(e.enterInfo());
        vis = { every: 1, sentTick: tick, seenTick: tick };
        visible.set(e, vis);
        e.observerStamp = stamp;
        e.observerVis = vis;
      }
      vis.seenTick = tick;
      const every = this.updateEvery(distance2(e, x, z), vis.every);
      if (every !== vis.every) {
        vis.every = every;
        rateChanges.push({ h: e.handle, every });
      }
      if (isNew) continue;
      if (e.viewTick > vis.sentTick && isUpdateDue(tick, tps, e.handle, every)) {
        this.stageView(changedCount++, e);
        vis.sentTick = tick;
      }
      if (e.combatTick > o.lastSnapTick) changedCombat.push(e.combat);
    }
    const changed = this.stagedViewsByHandle(changedCount);
    if (rateChanges.length > 1) rateChanges.sort(byHandle);
    const ev = this.eventsFor(o, stamp);
    const left = visible.size > n ? this.dropUnseen(o, tick) : [];
    o.lastSnapTick = tick;
    o.lastEventTick = tick;

    sink.send({
      t: 'snap',
      tick,
      ack: o.queue.ackSeq,
      you: { state: o.state, combat: o.combat, cooldowns: cooldownTicks(o.live), ...(o.autoplay ? { auto: true } : {}) },
      ents: changed,
      cs: changedCombat,
      ev,
      ...(rateChanges.length > 0 ? { rt: rateChanges } : {}),
      ...(left.length > 0 ? { lv: left } : {}),
      ...(entered.length > 0 ? { en: entered } : {}),
    });
    counters?.inc('snap.sent');
    counters?.inc('snap.entities', changed.length);
    if (changedCombat.length) counters?.inc('snap.combat_views', changedCombat.length);
    if (ev.length) counters?.inc('snap.events', ev.length);
    if (entered.length) counters?.inc('aoi.enter', entered.length);
    if (left.length) counters?.inc('aoi.leave', left.length);
  }

  private stampVisible(o: Player): number {
    const stamp = ++this.observerStamp;
    o.visible.forEach((vis, e) => {
      e.observerStamp = stamp;
      e.observerVis = vis;
    });
    return stamp;
  }

  private selectInterest(o: Player, stamp: number): number {
    const { x, z } = o.state;
    const cand = this.candidates;
    const found = this.grid.query(x, z, this.opts.aoiLeaveRadius, cand);
    if (found > this.dist.length) this.dist = new Float64Array(found * 2);
    const dist = this.dist;
    let n = 0;
    for (let i = 0; i < found; i++) {
      const e = cand[i]!;
      if (e === o) continue;
      const d2 = distance2(e, x, z);
      if (d2 <= this.enter2 || (d2 <= this.leave2 && e.observerStamp === stamp)) {
        cand[n] = e;
        dist[n] = d2;
        n++;
      }
    }
    const max = this.opts.aoiMaxEntities;
    if (n <= max) return n;
    for (let i = 0; i < n; i++) if (cand[i]!.observerStamp === stamp) dist[i]! *= AOI_CAP_KEEP_D2;
    selectNearest(cand, dist, n, max);
    return max;
  }

  private stageView(i: number, e: Replica): void {
    if (i === this.sortKeys.length) {
      const keys = new Float64Array(i * 2);
      keys.set(this.sortKeys);
      this.sortKeys = keys;
    }
    this.sortKeys[i] = e.handle * SORT_KEY_SLOTS + i;
    this.stagedViews[i] = e.view;
  }

  private stagedViewsByHandle(count: number): EntityView[] {
    const out: EntityView[] = [];
    if (count === 0) return out;
    const sorted = this.sortKeys.subarray(0, count).sort();
    for (let i = 0; i < count; i++) out.push(this.stagedViews[sorted[i]! % SORT_KEY_SLOTS]!);
    return out;
  }

  private eventsFor(o: Player, stamp: number): NetEvent[] {
    const { x, z } = o.state;
    const enter2 = this.enter2;
    return this.events.collect(
      o.lastEventTick,
      (r) => {
        if (r.a === o || r.b === o) return true;
        if (r.a?.observerStamp === stamp || r.b?.observerStamp === stamp) return true;
        const dx = r.x - x;
        const dz = r.z - z;
        return dx * dx + dz * dz <= enter2;
      },
      [],
    );
  }

  private dropUnseen(o: Player, tick: number): number[] {
    const left: number[] = [];
    o.visible.forEach((vis, e) => {
      if (vis.seenTick === tick) return;
      left.push(e.handle);
      o.visible.delete(e);
    });
    return left.sort(ascending);
  }

  private updateEvery(d2: number, current: number): number {
    const r = this.opts.updateRates;
    if (!r) return 1;
    const near = current === 1 ? r.nearRadius + RATE_HYSTERESIS_M : r.nearRadius;
    if (d2 <= near * near) return 1;
    const mid = current <= r.midEvery ? r.midRadius + RATE_HYSTERESIS_M : r.midRadius;
    if (d2 <= mid * mid) return r.midEvery;
    return r.farEvery;
  }

  private nearestDistance(x: number, z: number, within: number, team: Team): number {
    const cand = this.candidates;
    const found = this.grid.query(x, z, within, cand);
    let best = Number.POSITIVE_INFINITY;
    for (let i = 0; i < found; i++) {
      const r = cand[i]!;
      if (r.team !== team || r.live.action === 'dead') continue;
      const d = Math.hypot(r.state.x - x, r.state.z - z);
      if (d < best) best = d;
    }
    return best;
  }

  private safeSpawnPoint(): { x: number; z: number } {
    const { x, z, radius } = this.opts.spawn;
    let best = { x, z };
    let bestClearance = -1;
    for (let i = 0; i < RESPAWN_ATTEMPTS; i++) {
      const r = radius * Math.sqrt(this.random());
      const a = this.random() * 2 * Math.PI;
      const cx = x + r * Math.cos(a);
      const cz = z + r * Math.sin(a);
      if (!this.isLand(cx, cz)) continue;
      const clearance = this.nearestDistance(cx, cz, RESPAWN_ENEMY_CLEARANCE, 'enemy');
      if (clearance >= RESPAWN_ENEMY_CLEARANCE) return { x: cx, z: cz };
      if (clearance > bestClearance) {
        best = { x: cx, z: cz };
        bestClearance = clearance;
      }
    }
    return best;
  }
}

function isManualControl(d: DecodedInput): boolean {
  return d.move.moveX !== 0 || d.move.moveZ !== 0 || d.move.toggleFlight || d.buttons !== NO_BUTTONS;
}

function byHandle(a: { h: number }, b: { h: number }): number {
  return a.h - b.h;
}

function distance2(e: Replica, x: number, z: number): number {
  const dx = e.state.x - x;
  const dz = e.state.z - z;
  return dx * dx + dz * dz;
}

function ascending(a: number, b: number): number {
  return a - b;
}
