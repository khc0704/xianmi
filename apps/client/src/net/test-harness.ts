import {
  MOVEMENT_DT,
  createAutoplay,
  createCombatWorld,
  getEntities,
  getEntity,
  spawnEnemy,
  spawnPlayer,
  stepCombat,
  type Autoplay,
  type CombatInput,
  type CombatWorld,
  type EnemyKind,
  type EntityId,
  type MovementState,
  type PvpMode,
} from '@xianmi/shared';
import {
  NO_BUTTONS,
  PROTOCOL_VERSION,
  combatViewOf,
  combatViewsEqual,
  cooldownTicks,
  decodeInput,
  binaryCodec,
  jsonCodec,
  pressedFromBits,
  quantizeView,
  toNetEvent,
  validateC2S,
  viewsEqual,
  type Codec,
  type CombatView,
  type DecodedInput,
  type EntityView,
  type NetEvent,
  type S2CMessage,
} from '@xianmi/shared/protocol';
import type { NetSocket, SocketFactory, Timers } from './transport';

export class ManualTimers implements Timers {
  time = 0;
  private nextId = 1;
  private queue: Array<{ id: number; at: number; order: number; fn: () => void }> = [];

  now(): number {
    return this.time;
  }

  setTimeout(fn: () => void, ms: number): unknown {
    const id = this.nextId++;
    this.queue.push({ id, at: this.time + Math.max(0, ms), order: id, fn });
    return id;
  }

  clearTimeout(handle: unknown): void {
    this.queue = this.queue.filter((t) => t.id !== handle);
  }

  advanceTo(t: number): void {
    for (;;) {
      let next: (typeof this.queue)[number] | undefined;
      for (const q of this.queue) {
        if (q.at <= t && (!next || q.at < next.at || (q.at === next.at && q.order < next.order))) next = q;
      }
      if (!next) break;
      this.queue = this.queue.filter((q) => q !== next);
      this.time = Math.max(this.time, next.at);
      next.fn();
    }
    this.time = Math.max(this.time, t);
  }

  advance(ms: number): void {
    this.advanceTo(this.time + ms);
  }
}

export function seeded(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

class Link {
  private lastDelivery = 0;

  constructor(
    private readonly timers: ManualTimers,
    private readonly latencyMs: number,
    private readonly jitterMs: number,
    private readonly random: () => number,
  ) {}

  deliver(fn: () => void): void {
    const at = Math.max(this.lastDelivery, this.timers.now() + this.latencyMs + this.jitterMs * this.random());
    this.lastDelivery = at;
    this.timers.setTimeout(fn, at - this.timers.now());
  }
}

export class FakeSocket implements NetSocket {
  readyState = 0;
  binaryType = 'blob';
  onopen: ((ev: unknown) => void) | null = null;
  onmessage: ((ev: { data: unknown }) => void) | null = null;
  onclose: ((ev: { code: number; reason: string }) => void) | null = null;
  onerror: ((ev: unknown) => void) | null = null;
  readonly up: Link;
  readonly down: Link;

  constructor(
    private readonly server: FakeServer,
    o: FakeServerOptions,
  ) {
    this.up = new Link(o.timers, o.latencyMs, o.jitterMs, o.random);
    this.down = new Link(o.timers, o.latencyMs, o.jitterMs, o.random);
  }

  send(data: string | ArrayBufferLike | Uint8Array): void {
    if (this.readyState !== 1) throw new Error('socket not open');
    this.up.deliver(() => this.server.receive(this, data));
  }

  close(): void {
    this.readyState = 3;
    this.server.dropSocket(this);
  }

  serverClose(code: number, reason: string): void {
    if (this.readyState === 3) return;
    this.readyState = 3;
    this.server.dropSocket(this);
    this.down.deliver(() => this.onclose?.({ code, reason }));
  }
}

export interface FakeServerOptions {
  timers: ManualTimers;
  latencyMs: number;
  jitterMs: number;
  random: () => number;
  serverClockOffsetMs: number;
  ticksPerSnapshot: number;
  withBot: boolean;
  pvp: PvpMode | undefined;
}

const TICK_MS = MOVEMENT_DT * 1000;
const PLAYER_HANDLE = 1;
const BOT_HANDLE = 2;

interface Replica {
  handle: number;
  sentView: EntityView | undefined;
  sentCombat: CombatView | undefined;
}

export class FakeServer {
  readonly opts: FakeServerOptions;
  tick: number;
  readonly world: CombatWorld;
  readonly tickOffset: number;
  player: { queue: Array<{ seq: number; input: DecodedInput }>; ack: number; lastSeq: number } | undefined;
  readonly playerId = 'pl_FAKE';
  readonly botId = 'pl_BOT';
  readonly botHistory = new Map<number, MovementState>();
  readonly sentStates = new Map<number, MovementState>();
  readonly receivedViewTicks: number[] = [];
  readonly connections: FakeSocket[] = [];
  readonly perturbations = new Map<number, number>();
  readonly sentEvents: NetEvent[] = [];
  autoplay: Autoplay | undefined;
  botInput: (tick: number) => CombatInput = (tick) => {
    const a = tick * 0.02;
    return { move: { moveX: Math.cos(a), moveZ: Math.sin(a), toggleFlight: false }, aimX: 0, aimZ: 0, pressed: {} };
  };
  resumeToken = 'a'.repeat(32);
  private socket: FakeSocket | undefined;
  private codec: Codec = jsonCodec;
  bytesDown = 0;
  private readonly replicas = new Map<EntityId, Replica>();
  private nextHandle = 3;
  private pendingEvents: NetEvent[] = [];
  private running = false;

  constructor(opts: Partial<FakeServerOptions> & { timers: ManualTimers }) {
    this.opts = {
      latencyMs: 50,
      jitterMs: 0,
      random: seeded(1),
      serverClockOffsetMs: 5000,
      ticksPerSnapshot: 2,
      withBot: true,
      pvp: undefined,
      ...opts,
    };
    this.tick = Math.floor(this.serverMs() / TICK_MS);
    this.world = createCombatWorld({ seed: 1, idPrefix: 'fake', ...(this.opts.pvp ? { pvp: { mode: this.opts.pvp } } : {}) });
    this.tickOffset = this.tick + 1;
    if (this.opts.withBot) this.spawnTracked(this.botId, BOT_HANDLE, () => spawnPlayer(this.world, { id: this.botId, x: 5, z: 5 }));
  }

  readonly factory: SocketFactory = () => {
    const s = new FakeSocket(this, this.opts);
    this.connections.push(s);
    s.down.deliver(() => {
      if (s.readyState !== 0) return;
      s.readyState = 1;
      this.socket = s;
      s.onopen?.({});
    });
    return s;
  };

  serverMs(): number {
    return this.opts.timers.now() + this.opts.serverClockOffsetMs;
  }

  start(): void {
    this.running = true;
    this.scheduleTick();
  }

  stop(): void {
    this.running = false;
  }

  disconnect(code = 1006, reason = 'network'): void {
    this.socket?.serverClose(code, reason);
  }

  sendRaw(frame: string): void {
    const s = this.socket;
    if (s) s.down.deliver(() => s.onmessage?.({ data: frame }));
  }

  dropSocket(s: FakeSocket): void {
    if (this.socket === s) this.socket = undefined;
  }

  spawnEnemy(kind: EnemyKind, x: number, z: number): EntityId {
    let id = '';
    this.spawnTracked(undefined, this.nextHandle++, () => (id = spawnEnemy(this.world, kind, x, z)));
    return id;
  }

  handleOf(id: EntityId): number {
    return this.replicas.get(id)?.handle ?? 0;
  }

  playerState(): MovementState | undefined {
    return getEntity(this.world, this.playerId)?.movement;
  }

  receive(s: FakeSocket, data: unknown): void {
    if (s !== this.socket) return;
    if (typeof data === 'string') this.codec = jsonCodec;
    else if (data instanceof Uint8Array) this.codec = binaryCodec;
    else return;
    const r = validateC2S(this.codec.decode(data));
    if (!r.ok) throw new Error(`fake server got an invalid message: ${r.reason}`);
    const m = r.msg;
    if (m.t === 'hello') {
      if (m.resume !== this.resumeToken || !this.player) {
        this.player = { queue: [], ack: -1, lastSeq: -1 };
        if (!getEntity(this.world, this.playerId)) {
          this.spawnTracked(this.playerId, PLAYER_HANDLE, () => spawnPlayer(this.world, { id: this.playerId, x: 0, z: 0 }));
        }
      } else {
        this.player.queue = [];
        this.player.lastSeq = -1;
      }
      for (const rep of this.replicas.values()) {
        rep.sentView = undefined;
        rep.sentCombat = undefined;
      }
      this.pendingEvents = [];
      this.send(s, {
        t: 'welcome',
        v: PROTOCOL_VERSION,
        id: this.playerId,
        h: PLAYER_HANDLE,
        zone: 'test',
        line: 1,
        tickRate: 30,
        snapshotRate: 30 / this.opts.ticksPerSnapshot,
        tick: this.tick,
        time: this.serverMs(),
        state: this.playerState()!,
        resume: this.resumeToken,
        aoiEnter: 60,
        aoiLeave: 70,
        ...(this.opts.pvp ? { pvp: this.opts.pvp } : {}),
      });
    } else if (m.t === 'input' && this.player && m.seq > this.player.lastSeq) {
      this.player.lastSeq = m.seq;
      this.player.queue.push({ seq: m.seq, input: decodeInput(m) });
      if (m.vt !== undefined) this.receivedViewTicks.push(m.vt);
    } else if (m.t === 'auto') {
      const me = getEntity(this.world, this.playerId);
      this.autoplay = m.on && me ? createAutoplay({ anchor: { x: me.movement.x, z: me.movement.z }, leashRadius: 15 }) : undefined;
    } else if (m.t === 'ping') {
      this.send(s, { t: 'pong', id: m.id, ct: m.ct, st: this.serverMs() });
    }
  }

  private spawnTracked(id: EntityId | undefined, handle: number, spawn: () => EntityId): void {
    const actual = spawn();
    this.replicas.set(id ?? actual, { handle, sentView: undefined, sentCombat: undefined });
  }

  private send(s: FakeSocket, msg: S2CMessage): void {
    const encoded = this.codec.encode(msg);
    this.bytesDown += typeof encoded === 'string' ? encoded.length : encoded.byteLength;
    const frame = typeof encoded === 'string' ? encoded : encoded.buffer.slice(encoded.byteOffset, encoded.byteOffset + encoded.byteLength);
    s.down.deliver(() => {
      if (s.readyState === 1) s.onmessage?.({ data: frame });
    });
  }

  private scheduleTick(): void {
    if (!this.running) return;
    const dueClientTime = (this.tick + 1) * TICK_MS - this.opts.serverClockOffsetMs;
    this.opts.timers.setTimeout(() => this.step(), dueClientTime - this.opts.timers.now());
  }

  private step(): void {
    const tick = ++this.tick;
    const inputs = new Map<EntityId, CombatInput>();
    const p = this.player;
    if (p && getEntity(this.world, this.playerId)) {
      const item = p.queue.shift();
      if (item) p.ack = item.seq;
      const d = item?.input;
      if (d && (d.move.moveX !== 0 || d.move.moveZ !== 0 || d.buttons !== NO_BUTTONS)) this.autoplay = undefined;
      inputs.set(
        this.playerId,
        this.autoplay?.decide(this.world, this.playerId) ?? {
          move: d ? d.move : { moveX: 0, moveZ: 0, toggleFlight: false },
          aimX: d?.aimX ?? 0,
          aimZ: d?.aimZ ?? 0,
          pressed: d && d.buttons !== NO_BUTTONS ? pressedFromBits(d.buttons) : {},
          ...(d?.viewTick !== undefined ? { viewTick: d.viewTick - this.tickOffset } : {}),
        },
      );
    }
    if (this.opts.withBot) inputs.set(this.botId, this.botInput(tick));
    const dx = this.perturbations.get(tick);
    const actor = this.world.actors.get(this.playerId);
    if (dx !== undefined && actor) actor.movement = { ...actor.movement, x: actor.movement.x + dx };
    const events = stepCombat(this.world, inputs);
    const handleOf = (id: EntityId) => this.handleOf(id);
    for (const e of events) this.pendingEvents.push(toNetEvent(e, handleOf, this.tickOffset));
    if (this.opts.withBot) this.botHistory.set(tick, getEntity(this.world, this.botId)!.movement);

    const s = this.socket;
    if (s && p && tick % this.opts.ticksPerSnapshot === 0) this.snapshot(s, tick);
    this.scheduleTick();
  }

  private snapshot(s: FakeSocket, tick: number): void {
    const p = this.player!;
    if (!getEntity(this.world, this.playerId)) return;
    const left: number[] = [];
    for (const [id, rep] of this.replicas) {
      if (getEntity(this.world, id)) continue;
      if (id !== this.playerId) left.push(rep.handle);
      this.replicas.delete(id);
    }

    const ents: EntityView[] = [];
    const cs: CombatView[] = [];
    const entered = [];
    let you;
    for (const v of getEntities(this.world)) {
      const rep = this.replicas.get(v.id);
      if (!rep) continue;
      const view = quantizeView(rep.handle, v.movement);
      const combat = combatViewOf(rep.handle, v, tick);
      if (v.id === this.playerId) {
        you = { state: v.movement, combat, cooldowns: cooldownTicks(v), ...(this.autoplay ? { auto: true } : {}) };
        continue;
      }
      if (!rep.sentView || !rep.sentCombat) {
        entered.push({ id: v.id, kind: v.kind, team: v.team, name: v.id === this.botId ? 'bot' : '', view, combat });
      } else {
        if (!viewsEqual(view, rep.sentView)) ents.push(view);
        if (!combatViewsEqual(combat, rep.sentCombat)) cs.push(combat);
      }
      rep.sentView = view;
      rep.sentCombat = combat;
    }
    if (!you) return;
    this.sentStates.set(tick, you.state);
    const ev = this.pendingEvents;
    this.pendingEvents = [];
    this.sentEvents.push(...ev);
    this.send(s, {
      t: 'snap',
      tick,
      ack: p.ack,
      you,
      ents,
      cs,
      ev,
      ...(left.length ? { lv: left } : {}),
      ...(entered.length ? { en: entered } : {}),
    });
  }
}
