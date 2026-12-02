import { describe, expect, it } from 'vitest';
import {
  COMBAT,
  MOVEMENT_DT,
  createCombatWorld,
  createMovementState,
  getEntity,
  spawnPlayer,
  stepCombat,
  stepMovement,
  type CombatButton,
  type CombatEvent,
  type MovementInput,
  type MovementState,
} from '@xianmi/shared';
import { combatViewOf, type CombatView } from '@xianmi/shared/protocol';
import { Prediction, Replay } from './prediction';
import { seeded } from './test-harness';

const RIGHT: MovementInput = { moveX: 1, moveZ: 0, toggleFlight: false };
const UP: MovementInput = { moveX: 0, moveZ: 1, toggleFlight: false };
const STILL: MovementInput = { moveX: 0, moveZ: 0, toggleFlight: false };
const IDLE: CombatView = { h: 1, hp: 1000, maxHp: 1000, action: 'idle', as: 0, marks: 0 };

function serverRun(start: MovementState, inputs: MovementInput[]): MovementState {
  return inputs.reduce((s, i) => stepMovement(s, i, MOVEMENT_DT), start);
}

describe('Prediction (movement)', () => {
  it('an authoritative state that agrees produces no correction', () => {
    const p = new Prediction(createMovementState(), 0);
    const inputs = Array.from({ length: 10 }, (_, i) => (i < 5 ? RIGHT : UP));
    inputs.forEach((inp, seq) => p.apply(seq, inp));
    const r = p.reconcile({ ack: 5, tick: 6, state: serverRun(createMovementState(), inputs.slice(0, 6)), combat: IDLE })!;
    expect(r.distance).toBe(0);
    expect(r.replayed).toBe(4);
    expect(p.pendingCount).toBe(4);
    expect(p.predictedTick).toBe(10);
  });

  it('a diverged authority is adopted and the unacknowledged inputs are replayed on top', () => {
    const p = new Prediction(createMovementState(), 0);
    for (let seq = 0; seq < 10; seq++) p.apply(seq, RIGHT);
    const pushed = { ...serverRun(createMovementState(), Array(4).fill(RIGHT)), z: 3 };
    const r = p.reconcile({ ack: 3, tick: 4, state: pushed, combat: IDLE })!;
    expect(r.correction.z).toBeCloseTo(3, 12);
    expect(r.correction.x).toBe(0);
    expect(p.state).toEqual(serverRun(pushed, Array(6).fill(RIGHT)));
  });

  it('ignores snapshots older than the last ack', () => {
    const p = new Prediction(createMovementState(), 0);
    for (let seq = 0; seq < 4; seq++) p.apply(seq, RIGHT);
    p.reconcile({ ack: 3, tick: 4, state: serverRun(createMovementState(), Array(4).fill(RIGHT)), combat: IDLE });
    expect(p.reconcile({ ack: 1, tick: 2, state: createMovementState(100, 100), combat: IDLE })).toBeUndefined();
    expect(p.state.x).toBeLessThan(10);
  });

  it('bounds the pending history', () => {
    const p = new Prediction(createMovementState(), 0, { maxPending: 8 });
    for (let seq = 0; seq < 50; seq++) p.apply(seq, RIGHT);
    expect(p.pendingCount).toBe(8);
  });

  it('applies the constrain hook after every predicted step', () => {
    const fence = (_from: MovementState, to: MovementState) => (to.x > 1 ? { ...to, x: 1, vx: 0 } : to);
    const p = new Prediction(createMovementState(), 0, { constrain: fence });
    for (let seq = 0; seq < 30; seq++) p.apply(seq, RIGHT);
    expect(p.state.x).toBe(1);
  });
});

describe('Prediction (combat-aware replay)', () => {
  it('replays skill root motion, natural skill end and move-cancel like the authoritative sim (bit-exact when free)', () => {
    const world = createCombatWorld({ seed: 3, idPrefix: 't' });
    const id = spawnPlayer(world, { id: 'p', x: 0, z: 0 });
    const rnd = seeded(11);
    const buttons: CombatButton[] = ['attack', 'skill1', 'dodge', 'skill2'];
    const states: MovementState[] = [];
    const combats: CombatView[] = [];
    const moves: MovementInput[] = [];
    const starts = new Set<number>();
    for (let t = 1; t <= 1500; t++) {
      const phase = Math.floor(t / 25) % 3;
      const move = phase === 0 ? STILL : { moveX: Math.cos(t / 40), moveZ: Math.sin(t / 40), toggleFlight: false };
      const press = rnd() < 0.08 ? buttons[Math.floor(rnd() * buttons.length)] : undefined;
      const aim = rnd() * 2 * Math.PI;
      const events: CombatEvent[] = stepCombat(
        world,
        new Map([[id, { move, aimX: Math.sin(aim), aimZ: Math.cos(aim), pressed: press ? { [press]: true } : {} }]]),
      );
      if (events.some((e) => e.type === 'skillStart')) starts.add(t);
      moves[t] = move;
      states[t] = getEntity(world, id)!.movement;
      combats[t] = combatViewOf(1, getEntity(world, id)!, t);
    }
    const WINDOW = 5;
    let checked = 0;
    let inSkill = 0;
    for (let T = 1; T + WINDOW <= 1500; T++) {
      let predictable = true;
      for (let t = T + 1; t <= T + WINDOW; t++) if (starts.has(t)) predictable = false;
      if (!predictable) continue;
      let s = states[T]!;
      const replay = new Replay(combats[T]);
      for (let t = T + 1; t <= T + WINDOW; t++) s = replay.step(s, moves[t]!, t);
      const want = states[T + WINDOW]!;
      if (combats[T]!.skillId) {
        expect(s.mode).toBe(want.mode);
        for (const k of ['x', 'z', 'altitude', 'facing', 'vx', 'vz'] as const) {
          expect(Math.abs(s[k] - want[k]), `${k} after tick ${T}`).toBeLessThan(1e-9);
        }
      } else {
        expect(s, `window after tick ${T}`).toEqual(want);
      }
      checked++;
      if (combats[T]!.skillId) inSkill++;
    }
    expect(checked).toBeGreaterThan(500);
    expect(inSkill).toBeGreaterThan(50);
  });

  it('holds still under crowd control and adds the known knockback in the 6-tick profile of the sim', () => {
    const stunned: CombatView = { ...IDLE, action: 'hitstun', as: 100 };
    let s = createMovementState(0, 0);
    const kb = { tick: 100, dirX: 0.6, dirZ: 0.8, distance: 2.1 };
    const xs: number[] = [];
    const replay = new Replay(stunned, kb);
    for (let t = 101; t <= 110; t++) {
      s = replay.step(s, RIGHT, t);
      xs.push(s.x);
    }
    expect(Math.hypot(s.x, s.z)).toBeCloseTo(2.1, 12);
    expect(xs[0]! / 0.6).toBeCloseTo((2.1 * COMBAT.knockbackTicks) / 21, 12);
    expect(xs[6]).toBe(xs[9]);

    const p = new Prediction(createMovementState(), 100);
    p.noteKnockback(kb);
    p.noteKnockback({ ...kb, tick: 90, distance: 9 });
    p.reconcile({ ack: -1, tick: 100, state: createMovementState(), combat: stunned });
    for (let seq = 0; seq < 8; seq++) p.apply(seq, RIGHT);
    expect(Math.hypot(p.state.x, p.state.z)).toBeCloseTo(2.1, 12);
  });

  it('a dead player does not move', () => {
    const dead: CombatView = { ...IDLE, hp: 0, action: 'dead', as: 5 };
    const s = new Replay(dead).step(createMovementState(3, 4), RIGHT, 10);
    expect([s.x, s.z]).toEqual([3, 4]);
  });
});
