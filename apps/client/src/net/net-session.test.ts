import { describe, expect, it } from 'vitest';
import { MOVEMENT_DT, type MovementInput, type MovementState } from '@xianmi/shared';
import { CloseCode } from '@xianmi/shared/protocol';
import { NetSession } from './net-session';
import { FakeServer, ManualTimers, seeded } from './test-harness';

const TICK_MS = MOVEMENT_DT * 1000;

interface Env {
  timers: ManualTimers;
  server: FakeServer;
  session: NetSession;
  clientTick: number;
}

function setup(o: { latencyMs: number; jitterMs: number; seed?: number }): Env {
  const timers = new ManualTimers();
  const server = new FakeServer({ timers, latencyMs: o.latencyMs, jitterMs: o.jitterMs, random: seeded(o.seed ?? 1) });
  server.start();
  const session = new NetSession({
    url: 'ws://fake/ws',
    name: 'tester',
    socketFactory: server.factory,
    timers,
    random: seeded(99),
  });
  session.connect();
  return { timers, server, session, clientTick: 0 };
}

function scripted(k: number): MovementInput {
  const a = Math.floor(k / 20) * 1.3;
  return { moveX: 0.6 + 0.4 * Math.cos(a), moveZ: Math.sin(a), toggleFlight: k % 97 === 50 };
}

const IDLE: MovementInput = { moveX: 0, moveZ: 0, toggleFlight: false };

/** Run the client's own 30 Hz loop (phase-shifted from the server's) for `ms` of client time. */
function drive(env: Env, ms: number, input: (k: number) => MovementInput, onTick?: (k: number) => void): void {
  const end = env.timers.now() + ms;
  for (;;) {
    const t = 7 + env.clientTick * TICK_MS;
    if (t > end) break;
    env.timers.advanceTo(t);
    if (env.session.online) env.session.tick(input(env.clientTick));
    onTick?.(env.clientTick);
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
    drive(env, 1000, scripted, () => {
      if (env.session.corrections.count === 1 && offsetAfter === 0) offsetAfter = env.session.renderOffset.x;
    });
    expect(env.session.corrections.count).toBe(1);
    expect(env.session.corrections.last).toBeCloseTo(2, 6);
    expect(offsetAfter).toBeCloseTo(-2, 6);
    for (let i = 0; i < 60; i++) env.session.update(1 / 60);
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
    drive(env, 5000, scripted, (k) => {
      if (k < 30) return;
      const now = env.timers.now();
      const views = env.session.remoteViews(now);
      expect(views.length).toBe(1);
      const v = views[0]!;
      expect(v.id).toBe('pl_BOT');
      const rt = env.session.renderTick(now);
      const expected = (env.server.serverMs() - net.latencyMs - net.jitterMs / 2 - 100) / TICK_MS;
      expect(Math.abs(rt - expected)).toBeLessThan(2);
      const p = truth(env.server, rt);
      worst = Math.max(worst, Math.hypot(v.x - p.x, v.z - p.z));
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
      expect(env.session.tick(IDLE)).toBeUndefined();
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
    expect(env.session.tick(IDLE)).toBeUndefined();
    env.timers.advance(300);
    expect(env.session.tick(IDLE)).toBeDefined();
  });
});
