import { afterEach, describe, expect, it } from 'vitest';
import { WebSocket } from 'ws';
import {
  CloseCode,
  PROTOCOL_VERSION,
  binaryCodec,
  encodeInput,
  encodeMovementInput,
  jsonCodec,
  validateS2C,
  type Codec,
  type EntityEnter,
  type NetEvent,
  type S2CMessage,
  type WelcomeMsg,
} from '@xianmi/shared/protocol';
import { startServer, type RunningServer } from './server';
import { seededRandom, testConfig } from './test-util';
import { loadConfig, type ServerConfig } from './config';

const servers: RunningServer[] = [];
const clients: TestClient[] = [];

afterEach(async () => {
  for (const c of clients.splice(0)) c.ws.terminate();
  for (const s of servers.splice(0)) await s.close();
});

async function boot(overrides: Partial<ServerConfig> = {}): Promise<RunningServer> {
  const s = await startServer(testConfig({ spawnRadius: 2, ...overrides }), { random: seededRandom(1) });
  servers.push(s);
  return s;
}

function entering(id: string): (m: S2CMessage) => EntityEnter | undefined {
  return (m) => (m.t === 'snap' ? m.en?.find((e) => e.id === id) : undefined);
}

function leaving(h: number): (m: S2CMessage) => number[] | undefined {
  return (m) => (m.t === 'snap' && m.lv?.includes(h) ? m.lv : undefined);
}

class TestClient {
  readonly messages: S2CMessage[] = [];
  readonly invalid: string[] = [];
  closed?: { code: number; reason: string };
  private waiters: Array<() => void> = [];

  readonly frameTypes = new Set<'binary' | 'text'>();

  constructor(
    readonly ws: WebSocket,
    readonly codec: Codec = jsonCodec,
  ) {
    ws.on('message', (data, isBinary) => {
      this.frameTypes.add(isBinary ? 'binary' : 'text');
      const buf = Buffer.isBuffer(data) ? data : Buffer.from(data as ArrayBuffer);
      const r = validateS2C(codec.decode(isBinary ? new Uint8Array(buf) : buf.toString('utf8')));
      if (r.ok) this.messages.push(r.msg);
      else this.invalid.push(r.reason);
      this.notify();
    });
    ws.on('close', (code, reason) => {
      this.closed = { code, reason: reason.toString() };
      this.notify();
    });
    ws.on('error', () => this.notify());
  }

  static async connect(url: string, codec: Codec = jsonCodec): Promise<TestClient> {
    const ws = new WebSocket(url);
    const c = new TestClient(ws, codec);
    clients.push(c);
    await new Promise<void>((resolve, reject) => {
      ws.once('open', () => resolve());
      ws.once('error', reject);
    });
    return c;
  }

  static async join(url: string, name: string, resume?: string, codec?: Codec): Promise<{ c: TestClient; welcome: WelcomeMsg }> {
    const c = await TestClient.connect(url, codec);
    c.send({ t: 'hello', v: PROTOCOL_VERSION, name, ...(resume ? { resume } : {}) });
    const welcome = await c.waitFor((m) => (m.t === 'welcome' ? m : undefined));
    return { c, welcome };
  }

  send(msg: unknown): void {
    if (typeof msg === 'string' || msg instanceof Uint8Array) this.ws.send(msg);
    else this.ws.send(this.codec.encode(msg as Parameters<Codec['encode']>[0]));
  }

  private notify(): void {
    for (const w of this.waiters.splice(0)) w();
  }

  async waitFor<T>(pick: (m: S2CMessage) => T | undefined, timeoutMs = 3000): Promise<T> {
    const deadline = Date.now() + timeoutMs;
    let scanned = 0;
    for (;;) {
      for (; scanned < this.messages.length; scanned++) {
        const v = pick(this.messages[scanned]!);
        if (v !== undefined) return v;
      }
      if (this.closed) throw new Error(`closed (${this.closed.code} ${this.closed.reason}) while waiting`);
      const left = deadline - Date.now();
      if (left <= 0) throw new Error('timeout waiting for message');
      await new Promise<void>((resolve) => {
        const t = setTimeout(resolve, left);
        this.waiters.push(() => {
          clearTimeout(t);
          resolve();
        });
      });
    }
  }

  async waitClose(timeoutMs = 3000): Promise<{ code: number; reason: string }> {
    const deadline = Date.now() + timeoutMs;
    while (!this.closed) {
      if (Date.now() > deadline) throw new Error('timeout waiting for close');
      await new Promise<void>((resolve) => {
        const t = setTimeout(resolve, 20);
        this.waiters.push(() => {
          clearTimeout(t);
          resolve();
        });
      });
    }
    return this.closed;
  }
}

describe('server integration', () => {
  it('two clients join the same line and see each other move', async () => {
    const server = await boot({ resumeGraceMs: 0 });
    const a = await TestClient.join(server.url, '甲');
    const b = await TestClient.join(server.url, '乙');
    expect(a.welcome.id).toMatch(/^pl_[0-9A-HJKMNP-TV-Z]{26}$/);
    expect(a.welcome.id).not.toBe(b.welcome.id);
    expect(b.welcome.line).toBe(a.welcome.line);

    const bSeesA = await b.c.waitFor(entering(a.welcome.id));
    await a.c.waitFor(entering(b.welcome.id));
    expect(bSeesA.view.h).toBe(a.welcome.h);
    const startX = bSeesA.view.x;

    let seq = 0;
    const timer = setInterval(() => {
      a.c.send(jsonCodec.encode(encodeMovementInput(seq++, { moveX: 1, moveZ: 0, toggleFlight: false })));
    }, 1000 / 30);
    try {
      const moved = await b.c.waitFor(
        (m) => (m.t === 'snap' ? m.ents.find((e) => e.h === a.welcome.h && e.x > startX + 3) : undefined),
        4000,
      );
      expect(moved.vx).toBeGreaterThan(0);
      const own = await a.c.waitFor((m) => (m.t === 'snap' && m.ack >= 20 ? m : undefined), 4000);
      expect(own.you.state.x).toBeGreaterThan(a.welcome.state.x + 3);
    } finally {
      clearInterval(timer);
    }

    a.c.ws.close();
    const left = await b.c.waitFor(leaving(a.welcome.h));
    expect(left).toContain(a.welcome.h);
    await expect.poll(() => server.world.playerCount).toBe(1);
    expect(a.c.invalid).toEqual([]);
    expect(b.c.invalid).toEqual([]);
  });

  it('answers pings with the server clock', async () => {
    const server = await boot();
    const { c, welcome } = await TestClient.join(server.url, 'ping');
    c.send({ t: 'ping', id: 7, ct: 1234.5 });
    const pong = await c.waitFor((m) => (m.t === 'pong' ? m : undefined));
    expect(pong).toMatchObject({ id: 7, ct: 1234.5 });
    expect(pong.st).toBeGreaterThanOrEqual(welcome.time);
  });

  it('resumes a dropped character with its token: same id, same place', async () => {
    const server = await boot();
    const first = await TestClient.join(server.url, '歸');
    let seq = 0;
    for (let i = 0; i < 20; i++) {
      first.c.send(jsonCodec.encode(encodeMovementInput(seq++, { moveX: 0, moveZ: 1, toggleFlight: false })));
    }
    const moved = await first.c.waitFor((m) => (m.t === 'snap' && m.ack === 19 ? m : undefined));
    first.c.ws.terminate();
    await expect.poll(() => server.metrics.counters.get('player.leave')).toBe(1);
    expect(server.world.playerCount).toBe(1);
    expect(server.world.lines[0]!.get(first.welcome.id)!.attached).toBe(false);

    const again = await TestClient.join(server.url, 'other name', first.welcome.resume);
    expect(again.welcome.id).toBe(first.welcome.id);
    expect(again.welcome.state.z).toBeGreaterThanOrEqual(moved.you.state.z);
    expect(server.world.playerCount).toBe(1);
    expect(again.welcome.resume).not.toBe(first.welcome.resume);
    const third = await TestClient.join(server.url, 'x', first.welcome.resume);
    expect(third.welcome.id).not.toBe(first.welcome.id);
  });

  it('a resume while the old connection is still open replaces it', async () => {
    const server = await boot();
    const first = await TestClient.join(server.url, '替');
    const second = await TestClient.join(server.url, '替', first.welcome.resume);
    expect(second.welcome.id).toBe(first.welcome.id);
    expect((await first.c.waitClose()).code).toBe(CloseCode.Replaced);
    expect(server.world.playerCount).toBe(1);
  });

  it('a dropped character stays in the world for the grace period, then leaves', async () => {
    const server = await boot({ resumeGraceMs: 200 });
    const a = await TestClient.join(server.url, 'a');
    const b = await TestClient.join(server.url, 'b');
    await b.c.waitFor(entering(a.welcome.id));
    a.c.ws.terminate();
    await expect.poll(() => server.world.lines[0]!.get(a.welcome.id)?.attached).toBe(false);
    expect(b.c.messages.some((m) => m.t === 'snap' && m.lv !== undefined)).toBe(false);
    const left = await b.c.waitFor(leaving(a.welcome.h), 4000);
    expect(left).toEqual([a.welcome.h]);
    expect(server.world.playerCount).toBe(1);
  });

  it('server-authoritative combat: one client hits an enemy and both clients receive the hit event', async () => {
    const server = await boot({ pvpMode: undefined });
    const a = await TestClient.join(server.url, '劍');
    const b = await TestClient.join(server.url, '觀');
    const room = server.world.lines[0]!;
    const hero = room.get(a.welcome.id)!;
    const enemy = room.spawnEnemyAt('inkling', hero.state.x + 1.6, hero.state.z);
    const handle = room.replica(enemy)!.handle;
    expect((await b.c.waitFor(entering(enemy))).kind).toBe('inkling');

    let seq = 0;
    const timer = setInterval(() => {
      const target = room.entity(enemy)?.movement;
      const dx = (target?.x ?? hero.state.x + 1) - hero.state.x;
      const dz = (target?.z ?? hero.state.z) - hero.state.z;
      const far = Math.hypot(dx, dz) > 1.8;
      const msg = encodeInput(seq++, {
        move: far ? { moveX: dx, moveZ: dz, toggleFlight: false } : { moveX: 0, moveZ: 0, toggleFlight: false },
        aimX: dx,
        aimZ: dz,
        pressed: far ? {} : { attack: true },
        viewTick: Math.max(0, room.tick - 6),
      });
      a.c.send(jsonCodec.encode(msg));
    }, 1000 / 30);
    const isHit = (e: NetEvent) => e.type === 'hit' && e.attacker === a.welcome.h && e.target === handle;
    try {
      const hitA = await a.c.waitFor((m) => (m.t === 'snap' ? m.ev.find(isHit) : undefined), 5000);
      const hitB = await b.c.waitFor((m) => (m.t === 'snap' ? m.ev.find(isHit) : undefined), 5000);
      expect(hitB).toEqual(hitA);
      const death = await b.c.waitFor(
        (m) => (m.t === 'snap' ? m.ev.find((e) => e.type === 'death' && e.target === handle) : undefined),
        8000,
      );
      expect(death.tick).toBeGreaterThanOrEqual(hitA.tick);
    } finally {
      clearInterval(timer);
    }
    const hpSeen = b.c.messages.flatMap((m) => (m.t === 'snap' ? m.cs.filter((c) => c.h === handle) : []));
    expect(hpSeen.at(-1)!.hp).toBe(0);
    expect(hero.rttMs).toBeGreaterThanOrEqual(0);
    expect(a.c.invalid).toEqual([]);
    expect(b.c.invalid).toEqual([]);
  });

  it('a client toggles server-side autoplay for its own character; malformed toggles strike', async () => {
    const server = await boot({ strikeLimit: 100 });
    const { c, welcome } = await TestClient.join(server.url, '掛');
    c.send(JSON.stringify({ t: 'auto', on: true }));
    await c.waitFor((m) => (m.t === 'snap' && m.you.auto === true ? m : undefined));
    expect(server.world.lines[0]!.get(welcome.id)?.autoplay).toBeDefined();

    for (const b of ['{"t":"auto"}', '{"t":"auto","on":1}', '{"t":"auto","on":true,"leash":500}', '{"t":"auto","on":"yes"}']) {
      c.send(b);
    }
    await expect.poll(() => server.metrics.counters.get('conn.strike')).toBeGreaterThanOrEqual(4);

    c.send(JSON.stringify({ t: 'auto', on: false }));
    await expect.poll(() => server.world.lines[0]!.get(welcome.id)?.autoplay).toBeUndefined();
    expect(c.invalid).toEqual([]);
  });

  it('a binary client gets binary frames; a JSON client on the same server keeps JSON', async () => {
    const server = await boot();
    const bin = await TestClient.join(server.url, '二', undefined, binaryCodec);
    const text = await TestClient.join(server.url, '文');
    bin.c.send(encodeInput(0, { move: { moveX: 1, moveZ: 0, toggleFlight: false }, aimX: 1, aimZ: 0, pressed: { attack: true } }));
    await bin.c.waitFor((m) => (m.t === 'snap' && m.ack === 0 ? m : undefined));
    await text.c.waitFor(entering(bin.welcome.id));
    await bin.c.waitFor(entering(text.welcome.id));
    expect([...bin.c.frameTypes]).toEqual(['binary']);
    expect([...text.c.frameTypes]).toEqual(['text']);
    expect(bin.c.invalid).toEqual([]);
    expect(server.metrics.counters.get('conn.codec.binary')).toBe(1);
    expect(server.metrics.counters.get('conn.codec.json')).toBe(1);
  });

  it('WIRE_CODECS restricts the accepted frame types; malformed binary frames strike', async () => {
    const server = await boot({ wireCodecs: ['binary'], strikeLimit: 3 });
    const text = await TestClient.connect(server.url);
    text.send({ t: 'hello', v: PROTOCOL_VERSION, name: 'x' });
    expect((await text.waitClose()).code).toBe(CloseCode.PolicyViolation);

    const { c } = await TestClient.join(server.url, 'y', undefined, binaryCodec);
    for (const junk of [Uint8Array.of(2, 0xff), Uint8Array.of(99), Uint8Array.of(2, 0, 1, 0, 0, 7), Uint8Array.of(4, 9)]) c.send(junk);
    expect((await c.waitClose()).code).toBe(CloseCode.PolicyViolation);
  });

  it('announces the PvP mode in the welcome', async () => {
    const server = await boot({ pvpMode: 'duel' });
    const { welcome } = await TestClient.join(server.url, '決');
    expect(welcome.pvp).toBe('duel');
    expect(server.world.lines[0]!.pvpMode).toBe('duel');
  });

  it('serves /healthz and /metrics on loopback', async () => {
    const server = await boot();
    await TestClient.join(server.url, 'm');
    const base = `http://127.0.0.1:${server.port}`;
    expect(await (await fetch(`${base}/healthz`)).json()).toEqual({ ok: true, players: 1 });
    const m = (await (await fetch(`${base}/metrics`)).json()) as { players: number; tick: number };
    expect(m.players).toBe(1);
    expect(m.tick).toBeGreaterThanOrEqual(0);
  });
});

describe('gateway abuse handling', () => {
  it('rejects a protocol version mismatch cleanly', async () => {
    const server = await boot();
    const c = await TestClient.connect(server.url);
    c.send({ t: 'hello', v: PROTOCOL_VERSION + 1, name: 'old' });
    const err = await c.waitFor((m) => (m.t === 'error' ? m : undefined));
    expect(err.code).toBe(CloseCode.VersionMismatch);
    expect((await c.waitClose()).code).toBe(CloseCode.VersionMismatch);
  });

  it('requires hello first', async () => {
    const server = await boot();
    const c = await TestClient.connect(server.url);
    c.send({ t: 'ping', id: 1, ct: 0 });
    expect((await c.waitClose()).code).toBe(CloseCode.PolicyViolation);
  });

  it('closes a connection that never says hello', async () => {
    const server = await boot({ helloTimeoutMs: 150 });
    const c = await TestClient.connect(server.url);
    expect((await c.waitClose()).code).toBe(CloseCode.HandshakeTimeout);
  });

  it('waits 15 s by default for a slow client to say hello', async () => {
    expect(loadConfig({}).helloTimeoutMs).toBe(15_000);
    const server = await boot({ helloTimeoutMs: 400 });
    const c = await TestClient.connect(server.url);
    await new Promise((r) => setTimeout(r, 250));
    c.send({ t: 'hello', v: PROTOCOL_VERSION, name: 'slow' });
    const welcome = await c.waitFor((m) => (m.t === 'welcome' ? m : undefined));
    expect(welcome.id).toMatch(/^pl_/);
    await new Promise((r) => setTimeout(r, 300));
    expect(c.closed).toBeUndefined();
  });

  it('drops malformed messages with strikes, then disconnects', async () => {
    const server = await boot({ strikeLimit: 5 });
    const { c } = await TestClient.join(server.url, 'bad');
    const bad = [
      '{not json',
      '{"t":"input","seq":1,"mx":1e999,"mz":0,"fl":false}',
      '{"t":"input","seq":2,"mx":0,"mz":0,"fl":false,"x":500}',
      '{"t":"teleport","x":1,"z":2}',
      '[]',
      '{"t":"input","seq":"3","mx":0,"mz":0,"fl":false}',
      '{"t":"input","seq":4,"mx":0,"mz":0,"fl":false,"b":16}',
      '{"t":"input","seq":5,"mx":0,"mz":0,"fl":false,"ax":127}',
      '{"t":"input","seq":6,"mx":0,"mz":0,"fl":false,"ax":0.5,"az":0}',
      '{"t":"input","seq":7,"mx":0,"mz":0,"fl":false,"vt":-1}',
    ];
    for (const b of bad) c.send(b);
    expect((await c.waitClose()).code).toBe(CloseCode.PolicyViolation);
    expect(server.metrics.counters.get('conn.strike')).toBeGreaterThanOrEqual(6);
    expect(server.metrics.counters.get('combat.hit')).toBe(0);
  });

  it('throttles a flood, then disconnects it', async () => {
    const server = await boot({ msgRate: 45, msgBurst: 90, rateKickThreshold: 90 });
    const { c } = await TestClient.join(server.url, 'flood');
    for (let i = 0; i < 400; i++) c.send({ t: 'ping', id: i, ct: 0 });
    expect((await c.waitClose()).code).toBe(CloseCode.RateLimited);
    expect(server.metrics.counters.get('net.in.throttled')).toBeGreaterThan(90);
    expect(c.messages.filter((m) => m.t === 'pong').length).toBeLessThanOrEqual(91);
  });

  it('closes on oversized frames', async () => {
    const server = await boot({ maxMessageBytes: 512 });
    const { c } = await TestClient.join(server.url, 'big');
    c.send({ t: 'ping', id: 1, ct: 0, pad: 'x'.repeat(2000) });
    expect((await c.waitClose()).code).toBe(1009);
  });

  it('refuses connections beyond the per-IP cap', async () => {
    const server = await boot({ maxConnectionsPerIp: 2 });
    await TestClient.connect(server.url);
    await TestClient.connect(server.url);
    await expect(TestClient.connect(server.url)).rejects.toThrow(/503/);
  });

  it('refuses a disallowed Origin', async () => {
    const server = await boot({ allowedOrigins: ['https://xianmi.example'] });
    const ws = new WebSocket(server.url, { origin: 'https://evil.example' });
    await expect(
      new Promise((resolve, reject) => {
        ws.once('open', resolve);
        ws.once('error', reject);
      }),
    ).rejects.toThrow(/403/);
    const ok = new WebSocket(server.url, { origin: 'https://xianmi.example' });
    await new Promise((resolve, reject) => {
      ok.once('open', resolve);
      ok.once('error', reject);
    });
    ok.terminate();
  });

  it('opens another line when one is full (分線)', async () => {
    const server = await boot({ lineCapacity: 2 });
    const a = await TestClient.join(server.url, 'a');
    const b = await TestClient.join(server.url, 'b');
    const c = await TestClient.join(server.url, 'c');
    expect([a.welcome.line, b.welcome.line, c.welcome.line]).toEqual([1, 1, 2]);
    await new Promise((r) => setTimeout(r, 200));
    expect(c.c.messages.some((m) => m.t === 'snap' && m.en !== undefined)).toBe(false);
  });
});
