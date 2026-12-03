import {
  NO_RECONNECT_CODES,
  PROTOCOL_VERSION,
  encodeInput,
  binaryCodec,
  validateS2C,
  type C2SMessage,
  type ClientInput,
  type Codec,
  type EnterMsg,
  type ErrorMsg,
  type LeaveMsg,
  type S2CMessage,
  type SnapshotMsg,
  type WelcomeMsg,
} from '@xianmi/shared/protocol';
import { ClockSync } from './clock-sync';
import { SOCKET_OPEN, browserSocketFactory, browserTimers, type NetSocket, type SocketFactory, type Timers } from './transport';

export type NetStatus = 'idle' | 'connecting' | 'handshaking' | 'online' | 'reconnecting' | 'closed';

export interface ReconnectPolicy {
  initialDelayMs: number;
  maxDelayMs: number;
  factor: number;
  jitter: number;
}

export interface NetClientOptions {
  url: string;
  name: string;
  codec?: Codec;
  socketFactory?: SocketFactory;
  timers?: Timers;
  reconnect?: ReconnectPolicy | false;
  pingIntervalMs?: number;
  initialPings?: number;
  initialPingIntervalMs?: number;
  random?: () => number;
}

export interface NetClientEvents {
  status: (status: NetStatus, detail: { code?: number; reason?: string }) => void;
  welcome: (msg: WelcomeMsg) => void;
  snapshot: (msg: SnapshotMsg) => void;
  enter: (msg: EnterMsg) => void;
  leave: (msg: LeaveMsg) => void;
  serverError: (msg: ErrorMsg) => void;
}

export interface NetStats {
  msgsIn: number;
  msgsOut: number;
  bytesIn: number;
  bytesOut: number;
  invalidIn: number;
  reconnects: number;
}

const DEFAULT_RECONNECT: ReconnectPolicy = { initialDelayMs: 500, maxDelayMs: 10_000, factor: 2, jitter: 0.3 };
const MAX_PENDING_PINGS = 16;

type Listeners = { [K in keyof NetClientEvents]: Set<NetClientEvents[K]> };

export class NetClient {
  readonly clock = new ClockSync();
  readonly stats: NetStats = { msgsIn: 0, msgsOut: 0, bytesIn: 0, bytesOut: 0, invalidIn: 0, reconnects: 0 };
  status: NetStatus = 'idle';
  welcome: WelcomeMsg | undefined;
  resumeToken: string | undefined;

  private readonly codec: Codec;
  private readonly socketFactory: SocketFactory;
  private readonly timers: Timers;
  private readonly reconnectPolicy: ReconnectPolicy | false;
  private readonly random: () => number;
  private readonly listeners: Listeners = {
    status: new Set(),
    welcome: new Set(),
    snapshot: new Set(),
    enter: new Set(),
    leave: new Set(),
    serverError: new Set(),
  };
  private socket: NetSocket | undefined;
  private helloSentAt = 0;
  private reconnectDelay: number;
  private reconnectTimer: unknown;
  private pingTimer: unknown;
  private pingsSent = 0;
  private nextPingId = 0;
  private readonly pendingPings = new Map<number, number>();
  private wantOpen = false;

  constructor(private readonly opts: NetClientOptions) {
    this.codec = opts.codec ?? binaryCodec;
    this.socketFactory = opts.socketFactory ?? browserSocketFactory;
    this.timers = opts.timers ?? browserTimers;
    this.reconnectPolicy = opts.reconnect === undefined ? DEFAULT_RECONNECT : opts.reconnect;
    this.random = opts.random ?? Math.random;
    this.reconnectDelay = this.reconnectPolicy ? this.reconnectPolicy.initialDelayMs : 0;
  }

  get online(): boolean {
    return this.status === 'online';
  }

  get tickMs(): number {
    return 1000 / (this.welcome?.tickRate ?? 30);
  }

  on<K extends keyof NetClientEvents>(event: K, fn: NetClientEvents[K]): () => void {
    const set = this.listeners[event] as Set<NetClientEvents[K]>;
    set.add(fn);
    return () => set.delete(fn);
  }

  connect(): void {
    this.wantOpen = true;
    if (this.socket) return;
    this.timers.clearTimeout(this.reconnectTimer);
    this.reconnectTimer = undefined;
    this.setStatus('connecting', {});
    const socket = this.socketFactory(this.opts.url);
    socket.binaryType = 'arraybuffer';
    this.socket = socket;
    socket.onopen = () => this.onOpen(socket);
    socket.onmessage = (ev) => this.onMessage(socket, ev.data);
    socket.onclose = (ev) => this.onClose(socket, ev.code, ev.reason);
    socket.onerror = () => {};
  }

  close(): void {
    this.wantOpen = false;
    this.timers.clearTimeout(this.reconnectTimer);
    this.reconnectTimer = undefined;
    const socket = this.socket;
    this.teardown();
    socket?.close(1000, 'client closed');
    this.setStatus('closed', { code: 1000 });
  }

  sendAutoplay(on: boolean): boolean {
    if (!this.online) return false;
    return this.send({ t: 'auto', on });
  }

  sendInput(seq: number, input: ClientInput): boolean {
    if (!this.online) return false;
    return this.send(encodeInput(seq, input));
  }

  serverTimeMs(clientNowMs = this.timers.now()): number {
    return this.clock.serverNow(clientNowMs);
  }

  serverTick(clientNowMs = this.timers.now()): number {
    return this.serverTimeMs(clientNowMs) / this.tickMs;
  }

  private send(msg: C2SMessage): boolean {
    const socket = this.socket;
    if (!socket || socket.readyState !== SOCKET_OPEN) return false;
    const data = this.codec.encode(msg);
    socket.send(data);
    this.stats.msgsOut++;
    this.stats.bytesOut += typeof data === 'string' ? data.length : data.byteLength;
    return true;
  }

  private onOpen(socket: NetSocket): void {
    if (socket !== this.socket) return;
    this.setStatus('handshaking', {});
    this.helloSentAt = this.timers.now();
    this.send({
      t: 'hello',
      v: PROTOCOL_VERSION,
      name: this.opts.name,
      ...(this.resumeToken ? { resume: this.resumeToken } : {}),
    });
  }

  private onMessage(socket: NetSocket, data: unknown): void {
    if (socket !== this.socket) return;
    const frame = data instanceof ArrayBuffer ? new Uint8Array(data) : typeof data === 'string' ? data : undefined;
    if (frame === undefined) return;
    this.stats.msgsIn++;
    this.stats.bytesIn += typeof frame === 'string' ? frame.length : frame.byteLength;
    const r = validateS2C(this.codec.decode(frame));
    if (!r.ok) {
      this.stats.invalidIn++;
      return;
    }
    this.dispatch(r.msg);
  }

  private dispatch(msg: S2CMessage): void {
    const now = this.timers.now();
    switch (msg.t) {
      case 'welcome':
        this.welcome = msg;
        this.resumeToken = msg.resume;
        this.clock.reset();
        this.clock.addSample(this.helloSentAt, msg.time, now);
        this.reconnectDelay = this.reconnectPolicy ? this.reconnectPolicy.initialDelayMs : 0;
        this.setStatus('online', {});
        this.emit('welcome', msg);
        this.pingsSent = 0;
        this.schedulePing(0);
        return;
      case 'pong': {
        const sentAt = this.pendingPings.get(msg.id);
        if (sentAt === undefined) return;
        this.pendingPings.delete(msg.id);
        this.clock.addSample(sentAt, msg.st, now);
        return;
      }
      case 'snap':
        return this.emit('snapshot', msg);
      case 'enter':
        return this.emit('enter', msg);
      case 'leave':
        return this.emit('leave', msg);
      case 'error':
        return this.emit('serverError', msg);
    }
  }

  private schedulePing(delayMs: number): void {
    this.timers.clearTimeout(this.pingTimer);
    this.pingTimer = this.timers.setTimeout(() => {
      if (!this.online) return;
      const id = this.nextPingId++ & 0x7fffffff;
      const now = this.timers.now();
      this.pendingPings.set(id, now);
      if (this.pendingPings.size > MAX_PENDING_PINGS) {
        this.pendingPings.delete(this.pendingPings.keys().next().value!);
      }
      this.send({ t: 'ping', id, ct: now });
      this.pingsSent++;
      const initial = this.opts.initialPings ?? 5;
      this.schedulePing(
        this.pingsSent < initial ? (this.opts.initialPingIntervalMs ?? 200) : (this.opts.pingIntervalMs ?? 2000),
      );
    }, delayMs);
  }

  private onClose(socket: NetSocket, code: number, reason: string): void {
    if (socket !== this.socket) return;
    this.teardown();
    const noReconnect = NO_RECONNECT_CODES.includes(code);
    if (noReconnect) this.resumeToken = undefined;
    if (!this.wantOpen || noReconnect || !this.reconnectPolicy) {
      this.wantOpen = false;
      this.setStatus('closed', { code, reason });
      return;
    }
    const policy = this.reconnectPolicy;
    const delay = this.reconnectDelay * (1 + policy.jitter * (this.random() * 2 - 1));
    this.reconnectDelay = Math.min(policy.maxDelayMs, this.reconnectDelay * policy.factor);
    this.setStatus('reconnecting', { code, reason });
    this.reconnectTimer = this.timers.setTimeout(() => {
      this.reconnectTimer = undefined;
      if (!this.wantOpen) return;
      this.stats.reconnects++;
      this.connect();
    }, delay);
  }

  private teardown(): void {
    this.timers.clearTimeout(this.pingTimer);
    this.pingTimer = undefined;
    this.pendingPings.clear();
    const socket = this.socket;
    if (socket) {
      socket.onopen = null;
      socket.onmessage = null;
      socket.onclose = null;
      socket.onerror = null;
    }
    this.socket = undefined;
  }

  private setStatus(status: NetStatus, detail: { code?: number; reason?: string }): void {
    if (this.status === status && status !== 'reconnecting') return;
    this.status = status;
    this.emit('status', status, detail);
  }

  private emit<K extends keyof NetClientEvents>(event: K, ...args: Parameters<NetClientEvents[K]>): void {
    for (const fn of this.listeners[event]) (fn as (...a: Parameters<NetClientEvents[K]>) => void)(...args);
  }
}
