import { describe, expect, it } from 'vitest';
import { MOVEMENT_DT, SKILLS, createMovementState, type CombatButton, type MovementState } from '@xianmi/shared';
import { NetSession } from '../net';
import { FakeServer, ManualTimers, seeded } from '../net/test-harness';
import { OptimisticActions, type PredictionOutcome } from './optimistic';
import { PredictedMotion } from './predicted-motion';

const TICK_MS = MOVEMENT_DT * 1000;
const IDLE = { moveX: 0, moveZ: 0, toggleFlight: false };
const DASH_STEP = 1;

interface Run {
  shown: Map<number, MovementState>;
  netShown: Map<number, MovementState>;
  steps: Array<{ tick: number; step: number }>;
  pressTick: number;
  server: FakeServer;
  counts: OptimisticActions['counts'];
}

function dashOnline(latencyMs: number, perturbAfterPress?: { ticks: number; dx: number }): Run {
  const timers = new ManualTimers();
  const server = new FakeServer({ timers, latencyMs, jitterMs: 0, random: seeded(3), withBot: false });
  server.start();
  const session = new NetSession({ url: 'ws://fake/ws', name: 'tester', socketFactory: server.factory, timers, random: seeded(9) });
  session.connect();
  const opt = new OptimisticActions();
  const motion = new PredictedMotion();
  const shown = new Map<number, MovementState>();
  const netShown = new Map<number, MovementState>();
  const steps: Array<{ tick: number; step: number }> = [];
  let pressTick = -1;
  let onlineFrames = 0;
  let last: MovementState | undefined;
  for (let k = 0; k < 150; k++) {
    timers.advanceTo(7 + k * TICK_MS);
    if (!session.online) continue;
    const press: CombatButton | undefined = onlineFrames++ === 40 ? 'skill1' : undefined;
    const pressed = press ? { [press]: true } : {};
    const move = IDLE;
    const before = session.predicted;
    if (before) motion.beginTick(before);
    const frame = session.tick({ move, aimX: 1, aimZ: 0, pressed })!;
    const local = opt.update(
      {
        frameTick: frame.tick,
        selfTick: frame.selfTick,
        confirmWithin: 30,
        self: frame.self,
        pressed,
        aimX: 1,
        aimZ: 0,
        moveX: move.moveX,
        moveZ: move.moveZ,
        targets: frame.remotes,
      },
      frame.events,
    );
    if (local.started) {
      pressTick = local.started.simTick;
      if (perturbAfterPress) server.perturbations.set(pressTick + perturbAfterPress.ticks, perturbAfterPress.dx);
    }
    const m = motion.endTick({ predicted: session.predicted!, simTick: frame.selfTick, move, started: local.started });
    if (last) steps.push({ tick: frame.selfTick, step: Math.hypot(m.x - last.x, m.z - last.z) });
    last = m;
    shown.set(frame.selfTick, m);
    netShown.set(frame.selfTick, frame.self.movement);
  }
  return { shown, netShown, steps, pressTick, server, counts: opt.counts };
}

function gapAt(r: Run, tick: number): number | undefined {
  const auth = r.server.sentStates.get(tick);
  const s = r.shown.get(tick);
  return auth && s ? Math.hypot(s.x - auth.x, s.z - auth.z) : undefined;
}

describe('predicted dash movement online', () => {
  it.each([0, 120])('moves with the animation and matches the authority at %i ms RTT', (rtt) => {
    const r = dashOnline(rtt / 2);
    expect(r.pressTick).toBeGreaterThan(0);
    expect(r.counts).toMatchObject({ predicted: 1, confirmed: 1, rejected: 0 });
    const gaps: number[] = [];
    for (let t = r.pressTick - 4; t <= r.pressTick + 40; t++) {
      const g = gapAt(r, t);
      if (g !== undefined) gaps.push(g);
    }
    expect(gaps.length).toBeGreaterThan(15);
    expect(Math.max(...gaps)).toBeLessThan(0.01);
    const authEnd = r.server.sentStates.get(r.pressTick + 30) ?? r.server.sentStates.get(r.pressTick + 31)!;
    expect(authEnd.x).toBeGreaterThan(5.9);
    expect(Math.max(...r.steps.map((s) => s.step))).toBeLessThan(DASH_STEP + 1e-6);

    const origin = r.shown.get(r.pressTick - 1)!;
    const early = r.pressTick + 5;
    expect(r.shown.get(early)!.x - origin.x).toBeCloseTo(3, 1);
    if (rtt >= 120) expect(r.netShown.get(early)!.x - origin.x).toBeLessThan(0.5);
  });

  it.each([0, 120])('slides smoothly when the authority clamps the dash at %i ms RTT', (rtt) => {
    const r = dashOnline(rtt / 2, { ticks: 9, dx: -0.8 });
    const afterClamp = r.steps.filter((s) => s.tick > r.pressTick + 9);
    expect(Math.max(...afterClamp.map((s) => s.step))).toBeLessThan(0.3);
    const settled = gapAt(r, r.pressTick + 40) ?? gapAt(r, r.pressTick + 41)!;
    expect(settled).toBeLessThan(0.01);
    expect(r.counts.rejected).toBe(0);
  });
});

describe('PredictedMotion', () => {
  const dash = SKILLS['thunder.dashSlash']!;
  const at = (x: number): MovementState => ({ ...createMovementState(x, 0), facing: Math.PI / 2 });

  function started(outcome: PredictionOutcome = 'pending') {
    return { skill: dash, simTick: 10, facing: Math.PI / 2, outcome };
  }

  it('hands back to the net prediction without a snap and eases out the difference', () => {
    const motion = new PredictedMotion();
    const p = started();
    motion.beginTick(at(0));
    let shown = motion.endTick({ predicted: at(0), simTick: 10, move: IDLE, started: p });
    for (let tick = 11; tick <= 16; tick++) {
      motion.beginTick(at(0));
      shown = motion.endTick({ predicted: at(0), simTick: tick, move: IDLE, started: undefined });
    }
    expect(motion.active).toBe(true);
    expect(shown.x).toBeCloseTo(4);
    p.outcome = 'confirmed';
    motion.beginTick(at(4.5));
    const handed = motion.endTick({ predicted: at(5.5), simTick: 17, move: IDLE, started: undefined });
    expect(motion.active).toBe(false);
    expect(handed.x).toBeCloseTo(5);
    let x = handed.x;
    for (let tick = 18; tick < 40; tick++) {
      motion.beginTick(at(5.5));
      const next = motion.endTick({ predicted: at(5.5), simTick: tick, move: IDLE, started: undefined }).x;
      expect(next).toBeGreaterThanOrEqual(x);
      expect(next - x).toBeLessThan(0.15);
      x = next;
    }
    expect(x).toBeCloseTo(5.5, 2);
  });

  it('slides back to the authority when the start is rolled back', () => {
    const motion = new PredictedMotion();
    const p = started();
    motion.beginTick(at(0));
    motion.endTick({ predicted: at(0), simTick: 10, move: IDLE, started: p });
    let shown = at(0);
    for (let tick = 11; tick <= 19; tick++) {
      motion.beginTick(at(0));
      shown = motion.endTick({ predicted: at(0), simTick: tick, move: IDLE, started: undefined });
    }
    expect(shown.x).toBeCloseTo(6);
    p.outcome = 'rejected';
    motion.beginTick(at(0));
    const first = motion.endTick({ predicted: at(0), simTick: 20, move: IDLE, started: undefined });
    expect(first.x).toBeGreaterThan(4);
    for (let tick = 21; tick < 60; tick++) {
      motion.beginTick(at(0));
      shown = motion.endTick({ predicted: at(0), simTick: tick, move: IDLE, started: undefined });
    }
    expect(shown.x).toBeCloseTo(0, 2);
  });

  it('absorbs reconcile corrections but snaps a teleport', () => {
    const motion = new PredictedMotion();
    motion.beginTick(at(0));
    motion.endTick({ predicted: at(0), simTick: 1, move: IDLE, started: undefined });
    motion.beginTick(at(0.5));
    expect(motion.endTick({ predicted: at(0.5), simTick: 2, move: IDLE, started: undefined }).x).toBeCloseTo(0);
    motion.beginTick(at(20));
    expect(motion.endTick({ predicted: at(20), simTick: 3, move: IDLE, started: undefined }).x).toBe(20);
  });
});
