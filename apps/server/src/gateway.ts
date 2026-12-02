// Gateway: WebSocket connections, handshake, per-connection limits, routing to zone lines.
// Owner: backend engineer.
//
// Trust boundary. Every frame is: rate-limited -> decoded by the codec -> validated by
// `validateC2S` -> dispatched. Nothing a client sends is used before validation, and clients can
// only send intents (hello / input / ping); positions only ever come from the simulation.
//
// Abuse handling:
// - Upgrade refused (HTTP 403/503) on bad Origin, global or per-IP connection caps.
// - Oversized frame: closed by `ws` itself (1009).
// - Token bucket per connection: excess messages are dropped (throttled); a decaying score of
//   dropped messages above `rateKickThreshold` closes with RateLimited.
// - Malformed / invalid / out-of-order messages: dropped + one strike; strikes decay over time;
//   above `strikeLimit` closes with PolicyViolation. The first message must be `hello`.
// - No hello in time, idle, dead TCP (no transport pong) or a send buffer that never drains: closed.
import type { IncomingMessage, Server as HttpServer } from 'node:http';
import type { Duplex } from 'node:stream';
import { WebSocket, WebSocketServer, type RawData } from 'ws';
import type { MovementState } from '@xianmi/shared';
import {
  CloseCode,
  PROTOCOL_VERSION,
  validateC2S,
  type C2SMessage,
  type Codec,
  type HelloMsg,
  type S2CMessage,
} from '@xianmi/shared/protocol';
import type { ServerConfig } from './config';
import { newId, newSecret } from './ids';
import type { Logger } from './log';
import type { Metrics } from './metrics';
import { DecayingScore, TokenBucket } from './rate-limit';
import type { World } from './world';
import type { ClientSink, Player, ZoneRoom } from './zone-room';

export interface GatewayDeps {
  cfg: ServerConfig;
  world: World;
  log: Logger;
  metrics: Metrics;
  codec: Codec;
  /** Server clock on the tick timeline (ms), for welcome / pong. */
  serverTimeMs: () => number;
  /** Monotonic wall clock (ms) for timeouts and rate limits. */
  now?: () => number;
}

/** A resumable character session (in memory until accounts exist). */
interface Session {
  token: string;
  playerId: string;
  name: string;
  /** Last line and state, kept while offline so a reconnect resumes in place. */
  room?: ZoneRoom;
  state?: MovementState;
  conn?: Connection;
  /** While offline: when the session is forgotten. */
  expiresAt: number;
}

const WS_PATHS = new Set(['/', '/ws']);

export class Gateway {
  readonly connections = new Set<Connection>();
  private readonly perIp = new Map<string, number>();
  private readonly sessions = new Map<string, Session>();
  private readonly wss: WebSocketServer;
  private readonly timers: Array<ReturnType<typeof setInterval>> = [];
  readonly now: () => number;

  constructor(readonly deps: GatewayDeps) {
    this.now = deps.now ?? (() => performance.now());
    this.wss = new WebSocketServer({
      noServer: true,
      maxPayload: deps.cfg.maxMessageBytes,
      perMessageDeflate: false,
      clientTracking: false,
    });
  }

  attach(server: HttpServer): void {
    server.on('upgrade', (req, socket, head) => this.onUpgrade(req, socket, head));
    this.timers.push(setInterval(() => this.sweep(), 1000));
    this.timers.push(setInterval(() => this.heartbeat(), this.deps.cfg.heartbeatMs));
    for (const t of this.timers) t.unref();
  }

  /** Close every connection (server shutdown). */
  close(code: number = CloseCode.Shutdown, reason = 'server shutting down'): void {
    for (const t of this.timers.splice(0)) clearInterval(t);
    for (const c of [...this.connections]) c.kick(code, reason);
    this.wss.close();
  }

  get sessionCount(): number {
    return this.sessions.size;
  }

  // --- Upgrade / connection -------------------------------------------------------------------

  private clientIp(req: IncomingMessage): string {
    if (this.deps.cfg.trustProxy) {
      const xff = req.headers['x-forwarded-for'];
      const first = (Array.isArray(xff) ? xff[0] : xff)?.split(',')[0]?.trim();
      if (first) return first;
    }
    return req.socket.remoteAddress ?? 'unknown';
  }

  private onUpgrade(req: IncomingMessage, socket: Duplex, head: Buffer): void {
    const { cfg, metrics, log } = this.deps;
    const refuse = (status: number, text: string, reason: string) => {
      metrics.counters.inc(`conn.refused.${reason}`);
      log.debug('conn.refused', { reason, ip: this.clientIp(req) });
      socket.end(`HTTP/1.1 ${status} ${text}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
    };
    const path = (req.url ?? '/').split('?')[0] ?? '/';
    if (!WS_PATHS.has(path)) return refuse(404, 'Not Found', 'path');
    if (cfg.allowedOrigins.length > 0 && !cfg.allowedOrigins.includes(req.headers.origin ?? '')) {
      return refuse(403, 'Forbidden', 'origin');
    }
    if (this.connections.size >= cfg.maxConnections) return refuse(503, 'Service Unavailable', 'full');
    const ip = this.clientIp(req);
    const n = this.perIp.get(ip) ?? 0;
    if (cfg.maxConnectionsPerIp > 0 && n >= cfg.maxConnectionsPerIp) {
      return refuse(503, 'Service Unavailable', 'per_ip');
    }
    this.wss.handleUpgrade(req, socket, head, (ws) => this.onConnection(ws, ip));
  }

  private onConnection(ws: WebSocket, ip: string): void {
    this.perIp.set(ip, (this.perIp.get(ip) ?? 0) + 1);
    const conn = new Connection(this, ws, ip);
    this.connections.add(conn);
    this.deps.metrics.counters.inc('conn.open');
    this.deps.log.debug('conn.open', { conn: conn.id, ip });
  }

  /** Called exactly once per connection, from Connection.cleanup. */
  onConnectionClosed(conn: Connection): void {
    this.connections.delete(conn);
    const n = (this.perIp.get(conn.ip) ?? 1) - 1;
    if (n <= 0) this.perIp.delete(conn.ip);
    else this.perIp.set(conn.ip, n);
  }

  // --- Sessions -------------------------------------------------------------------------------

  /** Resolve a hello into (session, line); kicks a still-connected previous owner of the session. */
  enter(
    conn: Connection,
    hello: HelloMsg,
  ): { session: Session; room: ZoneRoom; player: Player; resumed: boolean } | undefined {
    const { world } = this.deps;
    let session: Session | undefined;
    let resumed = false;
    if (hello.resume !== undefined) {
      const s = this.sessions.get(hello.resume);
      if (s && (s.conn || s.expiresAt > this.now())) {
        session = s;
        resumed = true;
        this.sessions.delete(s.token);
        s.conn?.kick(CloseCode.Replaced, 'session resumed elsewhere');
      }
    }
    const room = world.assign(session?.room);
    session ??= { token: '', playerId: newId('pl'), name: hello.name, expiresAt: 0 };
    const player = room?.join(session.playerId, session.name, conn, session.state);
    if (!room || !player) {
      // Zone full: keep a resumed character resumable with the same token.
      if (resumed) this.sessions.set(session.token, session);
      return undefined;
    }
    // Rotate the token on every (re)entry so a leaked token is single-use.
    session.token = newSecret();
    session.conn = conn;
    session.room = room;
    session.state = undefined;
    this.sessions.set(session.token, session);
    return { session, room, player, resumed };
  }

  /** Keep the character resumable for a grace period after its connection dropped. */
  leaveSession(session: Session, lastState: MovementState): void {
    session.conn = undefined;
    session.state = lastState;
    session.expiresAt = this.now() + this.deps.cfg.resumeGraceMs;
    if (this.deps.cfg.resumeGraceMs <= 0) this.sessions.delete(session.token);
  }

  // --- Periodic -------------------------------------------------------------------------------

  private sweep(): void {
    const now = this.now();
    const { cfg } = this.deps;
    for (const c of [...this.connections]) {
      if (now - c.lastRecv > cfg.idleTimeoutMs) {
        c.kick(CloseCode.IdleTimeout, 'idle');
        continue;
      }
      if (c.congested()) {
        if (c.congestedSince < 0) c.congestedSince = now;
        else if (now - c.congestedSince > cfg.slowConsumerMs) c.kick(CloseCode.SlowConsumer, 'slow consumer');
      } else {
        c.congestedSince = -1;
      }
    }
    for (const [token, s] of this.sessions) {
      if (!s.conn && s.expiresAt <= now) this.sessions.delete(token);
    }
  }

  private heartbeat(): void {
    for (const c of [...this.connections]) c.heartbeat();
  }
}

type Phase = 'handshake' | 'playing' | 'closed';

export class Connection implements ClientSink {
  readonly id = newId('cn');
  phase: Phase = 'handshake';
  lastRecv: number;
  congestedSince = -1;
  private alive = true;
  private player?: Player;
  private room?: ZoneRoom;
  private session?: Session;
  private readonly bucket: TokenBucket;
  private readonly rateScore: DecayingScore;
  private readonly strikes: DecayingScore;
  private strikeCount = 0;
  private readonly helloTimer: ReturnType<typeof setTimeout>;

  constructor(
    private readonly gw: Gateway,
    private readonly ws: WebSocket,
    readonly ip: string,
  ) {
    const { cfg } = gw.deps;
    const now = gw.now();
    this.lastRecv = now;
    this.bucket = new TokenBucket(cfg.msgRate, cfg.msgBurst, now);
    this.rateScore = new DecayingScore(cfg.msgRate, cfg.rateKickThreshold, now);
    this.strikes = new DecayingScore(1000 / cfg.strikeDecayMs, cfg.strikeLimit, now);
    this.helloTimer = setTimeout(() => {
      if (this.phase === 'handshake') this.kick(CloseCode.HandshakeTimeout, 'no hello');
    }, cfg.helloTimeoutMs);
    this.helloTimer.unref();

    ws.on('message', (data, isBinary) => this.onMessage(data, isBinary));
    ws.on('pong', () => {
      this.alive = true;
    });
    ws.on('error', (err) => {
      gw.deps.log.debug('conn.error', { conn: this.id, err: err.message });
    });
    ws.on('close', (code, reason) => this.cleanup(code, reason.toString('utf8')));
  }

  // --- ClientSink -----------------------------------------------------------------------------

  send(msg: S2CMessage): void {
    if (this.phase === 'closed' || this.ws.readyState !== WebSocket.OPEN) return;
    const data = this.gw.deps.codec.encode(msg);
    const buf = typeof data === 'string' ? Buffer.from(data, 'utf8') : data;
    this.ws.send(buf, { binary: this.gw.deps.codec.frame === 'binary' });
    const c = this.gw.deps.metrics.counters;
    // Payload + server frame header (unmasked: 2, 4 or 10 bytes).
    const bytes = buf.length + (buf.length < 126 ? 2 : buf.length < 65536 ? 4 : 10);
    c.inc('net.out.msgs');
    c.inc('net.out.bytes', bytes);
    c.inc(`net.out.bytes.${msg.t}`, bytes);
  }

  congested(): boolean {
    return this.ws.bufferedAmount > this.gw.deps.cfg.sendHighWaterBytes;
  }

  // --- Inbound --------------------------------------------------------------------------------

  private onMessage(data: RawData, isBinary: boolean): void {
    if (this.phase === 'closed') return;
    const { metrics, codec } = this.gw.deps;
    const now = this.gw.now();
    this.lastRecv = now;
    const buf = Buffer.isBuffer(data) ? data : Array.isArray(data) ? Buffer.concat(data) : Buffer.from(data);
    metrics.counters.inc('net.in.msgs');
    // Client frames are masked: header 6, 8 or 14 bytes.
    metrics.counters.inc('net.in.bytes', buf.length + (buf.length < 126 ? 6 : buf.length < 65536 ? 8 : 14));

    if (!this.bucket.take(now)) {
      metrics.counters.inc('net.in.throttled');
      if (this.rateScore.add(now)) this.kick(CloseCode.RateLimited, 'rate limit');
      return;
    }
    if (isBinary !== (codec.frame === 'binary')) return this.strike('wrong frame type');
    const decoded = codec.decode(isBinary ? new Uint8Array(buf) : buf.toString('utf8'));
    if (decoded === undefined) return this.strike('undecodable frame');
    const r = validateC2S(decoded);
    if (!r.ok) return this.strike(r.reason);
    this.dispatch(r.msg);
  }

  private dispatch(msg: C2SMessage): void {
    if (this.phase === 'handshake') {
      if (msg.t !== 'hello') return this.kick(CloseCode.PolicyViolation, 'hello expected');
      return this.onHello(msg);
    }
    switch (msg.t) {
      case 'input': {
        if (!this.player || !this.room) return;
        const r = this.room.queueInput(this.player, msg);
        // Seq must strictly increase; on an ordered stream only a broken or forged client repeats.
        if (r === 'stale') this.strike('stale input seq');
        return;
      }
      case 'ping':
        return this.send({ t: 'pong', id: msg.id, ct: msg.ct, st: this.gw.deps.serverTimeMs() });
      case 'hello':
        return this.strike('duplicate hello');
    }
  }

  private onHello(msg: HelloMsg): void {
    const { cfg, log, metrics, serverTimeMs } = this.gw.deps;
    clearTimeout(this.helloTimer);
    if (msg.v !== PROTOCOL_VERSION) {
      metrics.counters.inc('conn.version_mismatch');
      return this.kick(CloseCode.VersionMismatch, `protocol ${PROTOCOL_VERSION} required`);
    }
    const entered = this.gw.enter(this, msg);
    if (!entered) {
      metrics.counters.inc('conn.full');
      return this.kick(CloseCode.ServerFull, 'zone full');
    }
    const { session, room, player, resumed } = entered;
    this.session = session;
    this.room = room;
    this.player = player;
    this.phase = 'playing';
    this.send({
      t: 'welcome',
      v: PROTOCOL_VERSION,
      id: player.id,
      h: player.handle,
      zone: room.opts.zoneId,
      line: room.opts.line,
      tickRate: cfg.tickRate,
      snapshotRate: cfg.snapshotRate,
      tick: room.tick,
      time: serverTimeMs(),
      state: player.state,
      resume: session.token,
      aoiEnter: cfg.aoiEnterRadius,
      aoiLeave: cfg.aoiLeaveRadius,
    });
    metrics.counters.inc(resumed ? 'player.resume' : 'player.join');
    log.info('player.join', { player: player.id, conn: this.id, ip: this.ip, line: room.opts.line, resumed, players: room.size });
  }

  private strike(reason: string): void {
    const { metrics, log } = this.gw.deps;
    this.strikeCount++;
    metrics.counters.inc('conn.strike');
    if (this.strikeCount === 1 || this.strikeCount % 10 === 0) {
      log.warn('conn.strike', { conn: this.id, ip: this.ip, player: this.player?.id, reason, strikes: this.strikeCount });
    }
    if (this.strikes.add(this.gw.now())) this.kick(CloseCode.PolicyViolation, 'too many invalid messages');
  }

  // --- Lifecycle ------------------------------------------------------------------------------

  heartbeat(): void {
    if (this.phase === 'closed') return;
    if (!this.alive) {
      this.gw.deps.metrics.counters.inc('conn.dead');
      this.ws.terminate();
      this.cleanup(1006, 'no transport pong');
      return;
    }
    this.alive = false;
    try {
      this.ws.ping();
    } catch {
      // Socket already closing; the close event cleans up.
    }
  }

  /** Tell the client why (when the socket is still open), close, and clean up right away. */
  kick(code: number, reason: string): void {
    if (this.phase === 'closed') return;
    const { metrics, log } = this.gw.deps;
    metrics.counters.inc(`conn.kick.${code}`);
    if (code !== CloseCode.Shutdown) {
      log.info('conn.kick', { conn: this.id, ip: this.ip, player: this.player?.id, code, reason });
    }
    this.send({ t: 'error', code, msg: reason });
    try {
      this.ws.close(code, reason);
    } catch {
      this.ws.terminate();
    }
    // Clean up synchronously: a resume must be able to re-join the same id immediately.
    this.cleanup(code, reason);
  }

  private cleanup(code: number, reason: string): void {
    if (this.phase === 'closed') return;
    this.phase = 'closed';
    clearTimeout(this.helloTimer);
    const { metrics, log } = this.gw.deps;
    if (this.player && this.room) {
      this.room.leave(this.player.id);
      if (this.session && this.session.conn === this) this.gw.leaveSession(this.session, this.player.state);
      metrics.counters.inc('player.leave');
      log.info('player.leave', { player: this.player.id, conn: this.id, code, reason, players: this.room.size });
    }
    metrics.counters.inc('conn.close');
    this.gw.onConnectionClosed(this);
  }
}
