import type { IncomingMessage, Server as HttpServer } from 'node:http';
import type { Duplex } from 'node:stream';
import { WebSocket, WebSocketServer, type RawData } from 'ws';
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
  codecs: readonly Codec[];
  serverTimeMs: () => number;
  now?: () => number;
}

interface Session {
  token: string;
  playerId: string;
  name: string;
  room?: ZoneRoom;
  conn?: Connection;
  expiresAt: number;
}

const WS_PATHS = new Set(['/', '/ws']);
const RTT_PROBE_BYTES = 8;
const MAX_RTT_SAMPLE_MS = 5_000;
const RTT_SMOOTHING = 0.25;

function serverFrameBytes(payload: number): number {
  return payload + (payload < 126 ? 2 : payload < 65536 ? 4 : 10);
}

function clientFrameBytes(maskedPayload: number): number {
  return serverFrameBytes(maskedPayload) + 4;
}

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
    this.timers.push(setInterval(() => this.probeRtt(), this.deps.cfg.rttProbeMs));
    for (const t of this.timers) t.unref();
  }

  close(code: number = CloseCode.Shutdown, reason = 'server shutting down'): void {
    for (const t of this.timers.splice(0)) clearInterval(t);
    for (const c of [...this.connections]) c.kick(code, reason);
    this.wss.close();
  }

  get sessionCount(): number {
    return this.sessions.size;
  }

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

  onConnectionClosed(conn: Connection): void {
    this.connections.delete(conn);
    const n = (this.perIp.get(conn.ip) ?? 1) - 1;
    if (n <= 0) this.perIp.delete(conn.ip);
    else this.perIp.set(conn.ip, n);
  }

  enter(
    conn: Connection,
    hello: HelloMsg,
  ): { session: Session; room: ZoneRoom; player: Player; resumed: boolean } | undefined {
    const { world } = this.deps;
    const s = hello.resume !== undefined ? this.sessions.get(hello.resume) : undefined;
    if (s && (s.conn || s.expiresAt > this.now())) {
      this.sessions.delete(s.token);
      s.conn?.kick(CloseCode.Replaced, 'session resumed elsewhere');
      const room = s.room && world.lines.includes(s.room) ? s.room : undefined;
      const player = room?.attach(s.playerId, conn);
      if (room && player) return this.bind(s, conn, room, player, true);
      room?.leave(s.playerId);
      s.room = undefined;
    }
    const session: Session = s ?? { token: '', playerId: newId('pl'), name: hello.name, expiresAt: 0 };
    const room = world.assign();
    const player = room?.join(session.playerId, session.name, conn);
    if (!room || !player) return undefined;
    return this.bind(session, conn, room, player, s !== undefined);
  }

  private bind(session: Session, conn: Connection, room: ZoneRoom, player: Player, resumed: boolean) {
    session.token = newSecret();
    session.conn = conn;
    session.room = room;
    this.sessions.set(session.token, session);
    return { session, room, player, resumed };
  }

  leaveSession(session: Session): void {
    session.conn = undefined;
    session.expiresAt = this.now() + this.deps.cfg.resumeGraceMs;
    if (this.deps.cfg.resumeGraceMs <= 0) this.expire(session);
  }

  private expire(session: Session): void {
    this.sessions.delete(session.token);
    session.room?.leave(session.playerId);
    session.room = undefined;
  }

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
    for (const s of [...this.sessions.values()]) {
      if (!s.conn && s.expiresAt <= now) this.expire(s);
    }
  }

  private heartbeat(): void {
    for (const c of [...this.connections]) c.heartbeat();
  }

  private probeRtt(): void {
    for (const c of this.connections) c.probeRtt();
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
  private rttProbeSent = -1;
  private codec: Codec;
  rttMs: number | undefined;
  jitterMs = 0;
  private readonly helloTimer: ReturnType<typeof setTimeout>;

  constructor(
    private readonly gw: Gateway,
    private readonly ws: WebSocket,
    readonly ip: string,
  ) {
    const { cfg } = gw.deps;
    const now = gw.now();
    this.lastRecv = now;
    this.codec = gw.deps.codecs[0]!;
    this.bucket = new TokenBucket(cfg.msgRate, cfg.msgBurst, now);
    this.rateScore = new DecayingScore(cfg.msgRate, cfg.rateKickThreshold, now);
    this.strikes = new DecayingScore(1000 / cfg.strikeDecayMs, cfg.strikeLimit, now);
    this.helloTimer = setTimeout(() => {
      if (this.phase === 'handshake') this.kick(CloseCode.HandshakeTimeout, 'no hello');
    }, cfg.helloTimeoutMs);
    this.helloTimer.unref();

    ws.on('message', (data, isBinary) => this.onMessage(data, isBinary));
    ws.on('pong', (data) => {
      this.alive = true;
      this.onPong(data);
    });
    ws.on('error', (err) => {
      gw.deps.log.debug('conn.error', { conn: this.id, err: err.message });
    });
    ws.on('close', (code, reason) => this.cleanup(code, reason.toString('utf8')));
  }

  send(msg: S2CMessage): void {
    if (this.phase === 'closed' || this.ws.readyState !== WebSocket.OPEN) return;
    const data = this.codec.encode(msg);
    const buf = typeof data === 'string' ? Buffer.from(data, 'utf8') : data;
    this.ws.send(buf, { binary: this.codec.frame === 'binary' });
    const c = this.gw.deps.metrics.counters;
    const bytes = serverFrameBytes(buf.length);
    c.inc('net.out.msgs');
    c.inc('net.out.bytes', bytes);
    c.inc(`net.out.bytes.${msg.t}`, bytes);
  }

  congested(): boolean {
    return this.ws.bufferedAmount > this.gw.deps.cfg.sendHighWaterBytes;
  }

  private onMessage(data: RawData, isBinary: boolean): void {
    if (this.phase === 'closed') return;
    const { metrics } = this.gw.deps;
    const now = this.gw.now();
    this.lastRecv = now;
    const buf = Buffer.isBuffer(data) ? data : Array.isArray(data) ? Buffer.concat(data) : Buffer.from(data);
    metrics.counters.inc('net.in.msgs');
    metrics.counters.inc('net.in.bytes', clientFrameBytes(buf.length));

    if (!this.bucket.take(now)) {
      metrics.counters.inc('net.in.throttled');
      if (this.rateScore.add(now)) this.kick(CloseCode.RateLimited, 'rate limit');
      return;
    }
    if (this.phase === 'handshake' && !this.chooseCodec(isBinary)) return;
    if (isBinary !== (this.codec.frame === 'binary')) return this.strike('wrong frame type');
    const decoded = this.codec.decode(isBinary ? new Uint8Array(buf) : buf.toString('utf8'));
    if (decoded === undefined) return this.strike('undecodable frame');
    const r = validateC2S(decoded);
    if (!r.ok) return this.strike(r.reason);
    this.dispatch(r.msg);
  }

  private chooseCodec(isBinary: boolean): boolean {
    const codec = this.gw.deps.codecs.find((c) => (c.frame === 'binary') === isBinary);
    if (!codec) {
      this.kick(CloseCode.PolicyViolation, `${isBinary ? 'binary' : 'text'} frames not accepted`);
      return false;
    }
    this.codec = codec;
    this.gw.deps.metrics.counters.inc(`conn.codec.${codec.name}`);
    return true;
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
        if (r.strike !== undefined) this.strike(r.strike);
        return;
      }
      case 'auto': {
        if (!this.player || !this.room) return;
        const r = this.room.setAutoplay(this.player, msg.on);
        if (r.strike !== undefined) this.strike(r.strike);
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
      ...(room.pvpMode ? { pvp: room.pvpMode } : {}),
      ...(player.faction !== undefined ? { faction: player.faction } : {}),
    });
    this.probeRtt();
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

  heartbeat(): void {
    if (this.phase === 'closed') return;
    if (!this.alive) {
      this.gw.deps.metrics.counters.inc('conn.dead');
      this.ws.terminate();
      this.cleanup(1006, 'no transport pong');
      return;
    }
    this.alive = false;
    if (this.ws.readyState === WebSocket.OPEN) this.ws.ping();
  }

  probeRtt(): void {
    if (this.phase !== 'playing' || this.ws.readyState !== WebSocket.OPEN) return;
    const sent = this.gw.now();
    const payload = Buffer.allocUnsafe(RTT_PROBE_BYTES);
    payload.writeDoubleLE(sent);
    this.rttProbeSent = sent;
    this.ws.ping(payload);
  }

  private onPong(data: Buffer): void {
    if (data.length !== RTT_PROBE_BYTES || this.rttProbeSent < 0) return;
    if (data.readDoubleLE() !== this.rttProbeSent) return;
    const sample = Math.min(this.gw.now() - this.rttProbeSent, MAX_RTT_SAMPLE_MS);
    this.rttProbeSent = -1;
    if (this.rttMs === undefined) {
      this.rttMs = sample;
      this.jitterMs = sample / 4;
    } else {
      this.jitterMs += (Math.abs(sample - this.rttMs) - this.jitterMs) * RTT_SMOOTHING;
      this.rttMs += (sample - this.rttMs) * RTT_SMOOTHING;
    }
    if (this.player) {
      this.player.rttMs = this.rttMs;
      this.player.jitterMs = this.jitterMs;
    }
    this.gw.deps.metrics.rttMs.add(sample);
  }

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
    this.cleanup(code, reason);
  }

  private cleanup(code: number, reason: string): void {
    if (this.phase === 'closed') return;
    this.phase = 'closed';
    clearTimeout(this.helloTimer);
    const { metrics, log } = this.gw.deps;
    if (this.player && this.room && this.session?.conn === this) {
      this.room.detach(this.player.id);
      this.gw.leaveSession(this.session);
      metrics.counters.inc('player.leave');
      log.info('player.leave', { player: this.player.id, conn: this.id, code, reason, players: this.room.size });
    }
    metrics.counters.inc('conn.close');
    this.gw.onConnectionClosed(this);
  }
}
