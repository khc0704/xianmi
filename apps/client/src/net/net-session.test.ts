import { describe, expect, it } from 'vitest';
import { COMBAT, MOVEMENT_DT, type CombatButton, type CombatEvent, type MovementInput, type MovementState, type PvpMode } from '@xianmi/shared';
import { CloseCode, jsonCodec, type ClientInput, type Codec } from '@xianmi/shared/protocol';
import { NetSession, type NetFrame } from './net-session';
import { primaryActor } from './events';
import { NET_PROBE_GLOBAL } from './probe';
import { FakeServer, ManualTimers, seeded } from './test-harness';

const TICK_MS = MOVEMENT_DT * 1000;

interface Env {
  timers: ManualTimers;
  server: FakeServer;
  session: NetSession;
  clientTick: number;
}

function setup(o: { latencyMs: number; jitterMs: number; seed?: number; pvp?: PvpMode; withBot?: boolean; codec?: Codec }): Env {
  const timers = new ManualTimers();
  const server = new FakeServer({
    timers,
    latencyMs: o.latencyMs,
    jitterMs: o.jitterMs,
    random: seeded(o.seed ?? 1),
    pvp: o.pvp,
    withBot: o.withBot ?? true,
  });
  server.start();
  const session = new NetSession({
    url: 'ws://fake/ws',
    name: 'tester',
    socketFactory: server.factory,
    timers,
    random: seeded(99),
    ...(o.codec ? { codec: o.codec } : {}),
  });
  session.connect();
  return { timers, server, session, clientTick: 0 };
}

function scripted(k: number): MovementInput {
  const a = Math.floor(k / 20) * 1.3;
  return { moveX: 0.6 + 0.4 * Math.cos(a), moveZ: Math.sin(a), toggleFlight: k % 97 === 50 };
}

const IDLE: MovementInput = { moveX: 0, moveZ: 0, toggleFlight: false };

function input(move: MovementInput, press?: CombatButton, aim: [number, number] = [0, 0]): ClientInput {
  return { move, aimX: aim[0], aimZ: aim[1], pressed: press ? { [press]: true } : {} };
}

function drive(
  env: Env,
  ms: number,
  next: (k: number) => MovementInput | ClientInput,
  onTick?: (k: number, frame: NetFrame | undefined) => void,
): void {
  const end = env.timers.now() + ms;
  for (;;) {
    const t = 7 + env.clientTick * TICK_MS;
    if (t > end) break;
    env.timers.advanceTo(t);
    const i = next(env.clientTick);
    const frame = env.session.online ? env.session.tick('move' in i ? i : input(i)) : undefined;
    onTick?.(env.clientTick, frame);
    env.clientTick++;
  }
  env.timers.advanceTo(end);
}

function settle(env: Env): void {
  drive(env, 1000, () => IDLE);
  env.timers.advance(500);
}

function lastAuthoritative(env: Env): MovementState {
  const s = env.server.sentStates.get(env.session.lastSnapshotTick);
  if (!s) throw new Error('no snapshot received');
  return s;
}

describe('prediction + reconciliation over a simulated network', () => {
  it('constant 120 ms RTT: prediction is exact, never corrected, and ends bit-identical to the server', () => {
    const env = setup({ latencyMs: 60, jitterMs: 0 });
    drive(env, 6000, scripted);
    expect(env.session.corrections.count).toBe(0);
    expect(Math.hypot(env.session.predicted!.x, env.session.predicted!.z)).toBeGreaterThan(10);
    settle(env);
    expect(env.session.predicted).toEqual(lastAuthoritative(env));
    expect(env.session.corrections.count).toBe(0);
  });

  it('jittery 80-200 ms RTT: small corrections, converges exactly once inputs stop', () => {
    const env = setup({ latencyMs: 40, jitterMs: 60, seed: 7 });
    drive(env, 6000, scripted);
    expect(env.session.corrections.max).toBeLessThan(1.5);
    settle(env);
    expect(env.session.predicted).toEqual(lastAuthoritative(env));
  });

  it('a server-side change the client could not predict is corrected on the next snapshot', () => {
    const env = setup({ latencyMs: 60, jitterMs: 0 });
    drive(env, 1500, scripted);
    env.server.perturbations.set(env.server.tick + 10, 2);
    let offsetAfter = 0;
    let shownJump = 0;
    let lastShownX: number | undefined;
    drive(env, 1000, scripted, (_k, frame) => {
      if (env.session.corrections.count === 1 && offsetAfter === 0) offsetAfter = env.session.renderOffset.x;
      const x = frame?.self.movement.x;
      if (x !== undefined && lastShownX !== undefined) shownJump = Math.max(shownJump, Math.abs(x - lastShownX));
      lastShownX = x;
    });
    expect(env.session.corrections.count).toBe(1);
    expect(env.session.corrections.last).toBeCloseTo(2, 6);
    expect(offsetAfter).toBeCloseTo(-2, 6);
    expect(shownJump).toBeLessThan(1);
    drive(env, 300, scripted);
    expect(Math.abs(env.session.renderOffset.x)).toBeLessThan(0.01);
    settle(env);
    expect(env.session.predicted).toEqual(lastAuthoritative(env));
  });

  it('with no inputs at all, client and server agree on the idle state', () => {
    const env = setup({ latencyMs: 30, jitterMs: 0 });
    env.timers.advance(2000);
    expect(env.session.online).toBe(true);
    expect(env.session.predicted).toEqual(lastAuthoritative(env));
  });
});

describe('remote interpolation', () => {
  function truth(server: FakeServer, tick: number): { x: number; z: number } {
    const a = server.botHistory.get(Math.floor(tick))!;
    const b = server.botHistory.get(Math.floor(tick) + 1) ?? a;
    const t = tick - Math.floor(tick);
    return { x: a.x + (b.x - a.x) * t, z: a.z + (b.z - a.z) * t };
  }

  it.each([
    { latencyMs: 30, jitterMs: 0 },
    { latencyMs: 60, jitterMs: 25 },
  ])('renders remotes ~100 ms behind the newest data, on the true path ($latencyMs ms +$jitterMs)', (net) => {
    const env = setup(net);
    let samples = 0;
    let worst = 0;
    drive(env, 5000, scripted, (k, frame) => {
      if (k < 30 || !frame) return;
      expect(frame.remotes.length).toBe(1);
      const v = frame.remotes[0]!;
      expect(v.id).toBe('pl_BOT');
      expect(v.name).toBe('bot');
      const rt = frame.renderTick;
      const expected = (env.server.serverMs() - net.latencyMs - net.jitterMs / 2 - 100) / TICK_MS;
      expect(Math.abs(rt - expected)).toBeLessThan(2);
      const p = truth(env.server, rt);
      worst = Math.max(worst, Math.hypot(v.movement.x - p.x, v.movement.z - p.z));
      samples++;
    });
    expect(samples).toBeGreaterThan(100);
    expect(worst).toBeLessThan(0.05);
  });
});

describe('clock sync', () => {
  it('estimates the server clock within a few ms', () => {
    const env = setup({ latencyMs: 45, jitterMs: 20, seed: 3 });
    drive(env, 4000, () => IDLE);
    const err = env.session.client.serverTimeMs(env.timers.now()) - env.server.serverMs();
    expect(Math.abs(err)).toBeLessThan(10);
    expect(env.session.client.clock.rttMs).toBeGreaterThan(90);
    expect(env.session.client.clock.rttMs).toBeLessThan(130);
  });
});

describe('wire codec', () => {
  it('binary is the default; JSON still works when asked for, with identical results and several times the bytes', () => {
    const run = (codec?: Codec) => {
      const env = setup({ latencyMs: 40, jitterMs: 5, seed: 4, ...(codec ? { codec } : {}) });
      const enemy = env.server.spawnEnemy('inkling', 3, 0);
      drive(env, 4000, (k) => input(scripted(k), k % 15 === 0 ? 'attack' : undefined, [1, 0]));
      settle(env);
      return {
        bytes: env.server.bytesDown,
        upBytes: env.session.client.stats.bytesOut,
        state: env.session.predicted,
        enemyHp: env.server.world.entities.get(enemy)?.hp,
        invalid: env.session.client.stats.invalidIn,
      };
    };
    const bin = run();
    const json = run(jsonCodec);
    expect(bin.invalid).toBe(0);
    expect(json.invalid).toBe(0);
    expect(bin.state).toEqual(json.state);
    expect(bin.enemyHp).toBe(json.enemyHp);
    expect(bin.bytes / json.bytes).toBeLessThan(0.5);
    expect(bin.upBytes / json.upBytes).toBeLessThan(0.3);
  });
});

describe('net probe', () => {
  it('a probe installed before the session is built sees every frame the game gets', () => {
    const seen: NetFrame[] = [];
    const g = globalThis as Record<string, unknown>;
    g[NET_PROBE_GLOBAL] = { frame: (f: NetFrame) => seen.push(f) };
    try {
      const env = setup({ latencyMs: 30, jitterMs: 0 });
      const returned: NetFrame[] = [];
      drive(env, 1000, scripted, (_k, f) => f && returned.push(f));
      expect(returned.length).toBeGreaterThan(20);
      expect(seen).toEqual(returned);
      expect(seen.some((f) => f.remotes.some((r) => r.name === 'bot'))).toBe(true);
    } finally {
      delete g[NET_PROBE_GLOBAL];
    }
  });
});

describe('connection lifecycle', () => {
  it('reconnects with backoff and resumes the same character', () => {
    const env = setup({ latencyMs: 40, jitterMs: 0 });
    drive(env, 1500, scripted);
    const statuses: string[] = [];
    env.session.client.on('status', (s) => statuses.push(s));
    const id = env.session.selfId;
    env.server.disconnect(1006);
    drive(env, 3000, scripted);
    expect(statuses).toEqual(['reconnecting', 'connecting', 'handshaking', 'online']);
    expect(env.server.connections.length).toBe(2);
    expect(env.session.selfId).toBe(id);
    expect(env.session.client.stats.reconnects).toBe(1);
    settle(env);
    expect(env.session.predicted).toEqual(lastAuthoritative(env));
  });

  it.each([CloseCode.VersionMismatch, CloseCode.PolicyViolation, CloseCode.Replaced])(
    'does not reconnect after close code %i',
    (code) => {
      const env = setup({ latencyMs: 20, jitterMs: 0 });
      env.timers.advance(500);
      env.server.disconnect(code);
      env.timers.advance(60_000);
      expect(env.session.client.status).toBe('closed');
      expect(env.server.connections.length).toBe(1);
      expect(env.session.tick(input(IDLE))).toBeUndefined();
    },
  );

  it('ignores invalid server frames', () => {
    const env = setup({ latencyMs: 20, jitterMs: 0 });
    env.timers.advance(500);
    env.server.sendRaw('{"t":"snap","tick":-5}');
    env.server.sendRaw('not json');
    env.timers.advance(200);
    expect(env.session.client.stats.invalidIn).toBe(2);
    expect(env.session.online).toBe(true);
  });

  it('tick() returns undefined until the welcome arrives (the game keeps its local sim)', () => {
    const env = setup({ latencyMs: 50, jitterMs: 0 });
    expect(env.session.tick(input(IDLE))).toBeUndefined();
    env.timers.advance(300);
    expect(env.session.tick(input(IDLE))).toBeDefined();
  });
});

describe('online combat', () => {
  function towards(env: Env, id: string): { aim: [number, number]; d: number } {
    const me = env.server.playerState();
    if (!me) return { aim: [1, 0], d: Number.POSITIVE_INFINITY };
    const t = env.server.world.entities.get(id)?.movement ?? me;
    const dx = t.x - me.x;
    const dz = t.z - me.z;
    const d = Math.hypot(dx, dz) || 1;
    return { aim: [dx / d, dz / d], d };
  }

  it('presses travel to the authority; hit and death come back as CombatEvents with entity ids', () => {
    const env = setup({ latencyMs: 50, jitterMs: 10, withBot: false });
    const enemy = env.server.spawnEnemy('inkling', 1.6, 0);
    const got: CombatEvent[] = [];
    let k = 0;
    drive(
      env,
      6000,
      () => {
        const { aim, d } = towards(env, enemy);
        const move = d > 1.8 ? { moveX: aim[0], moveZ: aim[1], toggleFlight: false } : IDLE;
        return input(move, d <= 1.8 && k++ % 6 === 0 ? 'attack' : undefined, aim);
      },
      (_k, frame) => frame && got.push(...frame.events),
    );
    const hits = got.filter((e) => e.type === 'hit' && e.attacker === env.session.selfId && e.target === enemy);
    expect(hits.length).toBeGreaterThan(0);
    expect(got.filter((e) => e.type === 'death' && e.target === enemy)).toHaveLength(1);
    const ticks = got.map((e) => e.tick);
    expect(ticks.every((t, i) => i === 0 || t >= ticks[i - 1]! - 30)).toBe(true);
    expect(env.server.sentEvents.length).toBeGreaterThanOrEqual(got.length);
    expect(env.session.client.stats.invalidIn).toBe(0);
  });

  it('remote events are released on the render clock; own attacks right away', () => {
    const env = setup({ latencyMs: 60, jitterMs: 0, withBot: false });
    const enemy = env.server.spawnEnemy('stoneGolem', 2.2, 0);
    const lag: Array<{ own: boolean; lagTicks: number }> = [];
    drive(
      env,
      5000,
      (k) => input(IDLE, k % 10 === 0 ? 'attack' : undefined, towards(env, enemy).aim),
      (_k, frame) => {
        if (!frame) return;
        for (const e of frame.events) lag.push({ own: primaryActor(e) === env.session.selfId, lagTicks: frame.renderTick - e.tick });
      },
    );
    const own = lag.filter((l) => l.own);
    const remote = lag.filter((l) => !l.own);
    expect(own.length).toBeGreaterThan(3);
    expect(remote.length).toBeGreaterThan(3);
    expect(Math.max(...own.map((l) => l.lagTicks))).toBeLessThan(0);
    expect(Math.min(...remote.map((l) => l.lagTicks))).toBeGreaterThanOrEqual(0);
    expect(Math.max(...remote.map((l) => l.lagTicks))).toBeLessThan(2);
  });

  it('sends viewTick = the remote render tick, which is what the authority rewinds to', () => {
    const env = setup({ latencyMs: 40, jitterMs: 0 });
    const shown = new Set<number>();
    drive(env, 3000, scripted, (_k, f) => f && shown.add(Math.floor(f.renderTick)));
    const vts = env.server.receivedViewTicks;
    expect(vts.length).toBeGreaterThan(60);
    for (const vt of vts) expect(shown.has(vt)).toBe(true);
    const lagTicks = env.server.tick - vts[vts.length - 1]!;
    const expected = (2 * 40 + 100) / TICK_MS;
    expect(Math.abs(lagTicks - expected)).toBeLessThan(3);
  });

  it('the self view carries authoritative HP and cooldowns that count down locally', () => {
    const env = setup({ latencyMs: 30, jitterMs: 0, withBot: false });
    const cds: number[] = [];
    let sawDodge = false;
    drive(
      env,
      1500,
      (k) => input(IDLE, k === 20 ? 'dodge' : undefined, [1, 0]),
      (_k, f) => {
        if (!f) return;
        cds.push(f.self.cooldowns?.dodge ?? 0);
        if (f.self.action === 'dodge') sawDodge = true;
        expect(f.self.hp).toBe(1000);
      },
    );
    expect(sawDodge).toBe(true);
    const peak = Math.max(...cds);
    expect(peak).toBeGreaterThan(0.5);
    const after = cds.slice(cds.indexOf(peak));
    expect(after.every((c, i) => i === 0 || c <= after[i - 1]! + 1e-9)).toBe(true);
    expect(cds.at(-1)).toBe(0);
  });

  it('standing skills and dodges are replayed: one correction per unpredicted skill start at most', () => {
    const env = setup({ latencyMs: 50, jitterMs: 0, withBot: false });
    const presses: CombatButton[] = ['attack', 'dodge', 'skill1', 'attack', 'dodge'];
    drive(env, 6000, (k) => input(IDLE, k % 60 === 30 ? presses[(k / 60) | 0 % presses.length] : undefined, [0.6, 0.8]));
    expect(env.session.corrections.count).toBeLessThanOrEqual(6);
    settle(env);
    expect(env.session.predicted).toEqual(lastAuthoritative(env));
  });

  it('autoplay: the self view follows the authority smoothly, and a manual move hands control back', () => {
    const env = setup({ latencyMs: 50, jitterMs: 5, withBot: false });
    settle(env);
    const pack = [env.server.spawnEnemy('inkling', 5, 0), env.server.spawnEnemy('inkling', 5, 2)];
    expect(env.session.setAutoplay(true)).toBe(true);
    const got: CombatEvent[] = [];
    const shown: number[] = [];
    let autoFrames = 0;
    drive(
      env,
      20_000,
      () => IDLE,
      (_k, frame) => {
        if (!frame) return;
        got.push(...frame.events);
        if (frame.autoplay) {
          autoFrames++;
          shown.push(frame.self.movement.x);
        }
      },
    );
    expect(autoFrames).toBeGreaterThan(0);
    for (const id of pack) expect(got.filter((e) => e.type === 'death' && e.target === id)).toHaveLength(1);
    const steps = shown.slice(1).map((x, i) => Math.abs(x - shown[i]!));
    expect(Math.max(...steps)).toBeLessThanOrEqual(COMBAT.maxRootMotionSpeed * MOVEMENT_DT + 0.01);

    drive(env, 1000, () => ({ moveX: 1, moveZ: 0, toggleFlight: false }));
    expect(env.server.autoplay).toBeUndefined();
    expect(env.session.autoplay).toBe(false);
  });

  it('hostility: enemies are hostile, other players only under PvP', () => {
    const pve = setup({ latencyMs: 20, jitterMs: 0 });
    pve.server.spawnEnemy('inkling', 8, 8);
    let frame: NetFrame | undefined;
    drive(pve, 800, () => IDLE, (_k, f) => (frame = f ?? frame));
    const byId = new Map(frame!.remotes.map((r) => [r.id, r]));
    expect(byId.get('pl_BOT')!.hostile).toBe(false);
    expect([...byId.values()].find((r) => r.team === 'enemy')!.hostile).toBe(true);

    const duel = setup({ latencyMs: 20, jitterMs: 0, pvp: 'duel' });
    drive(duel, 800, () => IDLE, (_k, f) => (frame = f ?? frame));
    expect(frame!.remotes.find((r) => r.id === 'pl_BOT')!.hostile).toBe(true);
  });
});
