import {
  MOVEMENT_DT,
  createMovementState,
  stepMovement,
  type MovementInput,
  type MovementState,
} from '@xianmi/shared';
import {
  PROTOCOL_VERSION,
  jsonCodec,
  quantizeView,
  simulatedInput,
  validateC2S,
  viewsEqual,
  type EntityView,
  type InputMsg,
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
}

const TICK_MS = MOVEMENT_DT * 1000;
const IDLE: MovementInput = { moveX: 0, moveZ: 0, toggleFlight: false };
const BOT_HANDLE = 2;

export class FakeServer {
  readonly opts: FakeServerOptions;
  tick: number;
  player: { state: MovementState; queue: InputMsg[]; ack: number; lastSeq: number } | undefined;
  readonly playerId = 'pl_FAKE';
  bot: MovementState = createMovementState(5, 5);
  readonly botHistory = new Map<number, MovementState>();
  readonly sentStates = new Map<number, MovementState>();
  readonly connections: FakeSocket[] = [];
  readonly perturbations = new Map<number, number>();
  resumeToken = 'a'.repeat(32);
  private socket: FakeSocket | undefined;
  private botSent: EntityView | undefined;
  private running = false;

  constructor(opts: Partial<FakeServerOptions> & { timers: ManualTimers }) {
    this.opts = {
      latencyMs: 50,
      jitterMs: 0,
      random: seeded(1),
      serverClockOffsetMs: 5000,
      ticksPerSnapshot: 2,
      withBot: true,
      ...opts,
    };
    this.tick = Math.floor(this.serverMs() / TICK_MS);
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

  receive(s: FakeSocket, data: unknown): void {
    if (s !== this.socket || typeof data !== 'string') return;
    const r = validateC2S(jsonCodec.decode(data));
    if (!r.ok) throw new Error(`fake server got an invalid message: ${r.reason}`);
    const m = r.msg;
    if (m.t === 'hello') {
      if (m.resume !== this.resumeToken || !this.player) {
        this.player = { state: createMovementState(0, 0), queue: [], ack: -1, lastSeq: -1 };
      } else {
        this.player.queue = [];
        this.player.lastSeq = -1;
      }
      this.botSent = undefined;
      this.send(s, {
        t: 'welcome',
        v: PROTOCOL_VERSION,
        id: this.playerId,
        h: 1,
        zone: 'test',
        line: 1,
        tickRate: 30,
        snapshotRate: 30 / this.opts.ticksPerSnapshot,
        tick: this.tick,
        time: this.serverMs(),
        state: this.player.state,
        resume: this.resumeToken,
        aoiEnter: 60,
        aoiLeave: 70,
      });
    } else if (m.t === 'input' && this.player && m.seq > this.player.lastSeq) {
      this.player.lastSeq = m.seq;
      this.player.queue.push(m);
    } else if (m.t === 'ping') {
      this.send(s, { t: 'pong', id: m.id, ct: m.ct, st: this.serverMs() });
    }
  }

  private send(s: FakeSocket, msg: S2CMessage): void {
    const frame = jsonCodec.encode(msg);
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
    const p = this.player;
    if (p) {
      const msg = p.queue.shift();
      if (msg) p.ack = msg.seq;
      p.state = stepMovement(p.state, msg ? simulatedInput(msg) : IDLE, MOVEMENT_DT);
      const dx = this.perturbations.get(tick);
      if (dx !== undefined) p.state = { ...p.state, x: p.state.x + dx };
    }
    if (this.opts.withBot) {
      const a = tick * 0.02;
      this.bot = stepMovement(this.bot, { moveX: Math.cos(a), moveZ: Math.sin(a), toggleFlight: false }, MOVEMENT_DT);
      this.botHistory.set(tick, this.bot);
    }
    const s = this.socket;
    if (s && p && tick % this.opts.ticksPerSnapshot === 0) {
      const ents: EntityView[] = [];
      if (this.opts.withBot) {
        const view = quantizeView(BOT_HANDLE, this.bot);
        if (!this.botSent) {
          this.send(s, { t: 'enter', tick, ents: [{ id: 'pl_BOT', kind: 'player', name: 'bot', view }] });
        } else if (!viewsEqual(view, this.botSent)) {
          ents.push(view);
        }
        this.botSent = view;
      }
      this.sentStates.set(tick, p.state);
      this.send(s, { t: 'snap', tick, ack: p.ack, you: p.state, ents });
    }
    this.scheduleTick();
  }
}
