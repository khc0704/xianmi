import { describe, expect, it } from 'vitest';
import { MOVEMENT_DT, createMovementState, stepMovement, type MovementInput, type MovementState } from '@xianmi/shared';
import { Prediction } from './prediction';

const RIGHT: MovementInput = { moveX: 1, moveZ: 0, toggleFlight: false };
const UP: MovementInput = { moveX: 0, moveZ: 1, toggleFlight: false };

function serverRun(start: MovementState, inputs: MovementInput[]): MovementState {
  return inputs.reduce((s, i) => stepMovement(s, i, MOVEMENT_DT), start);
}

describe('Prediction', () => {
  it('an authoritative state that agrees produces no correction', () => {
    const p = new Prediction(createMovementState());
    const inputs = Array.from({ length: 10 }, (_, i) => (i < 5 ? RIGHT : UP));
    inputs.forEach((inp, seq) => p.apply(seq, inp));
    const r = p.reconcile(5, serverRun(createMovementState(), inputs.slice(0, 6)))!;
    expect(r.distance).toBe(0);
    expect(r.replayed).toBe(4);
    expect(p.pendingCount).toBe(4);
  });

  it('a diverged authority is adopted and the unacknowledged inputs are replayed on top', () => {
    const p = new Prediction(createMovementState());
    for (let seq = 0; seq < 10; seq++) p.apply(seq, RIGHT);
    const pushed = { ...serverRun(createMovementState(), Array(4).fill(RIGHT)), z: 3 };
    const r = p.reconcile(3, pushed)!;
    expect(r.correction.z).toBeCloseTo(3, 12);
    expect(r.correction.x).toBe(0);
    expect(p.state).toEqual(serverRun(pushed, Array(6).fill(RIGHT)));
  });

  it('ignores snapshots older than the last ack', () => {
    const p = new Prediction(createMovementState());
    for (let seq = 0; seq < 4; seq++) p.apply(seq, RIGHT);
    p.reconcile(3, serverRun(createMovementState(), Array(4).fill(RIGHT)));
    expect(p.reconcile(1, createMovementState(100, 100))).toBeUndefined();
    expect(p.state.x).toBeLessThan(10);
  });

  it('bounds the pending history', () => {
    const p = new Prediction(createMovementState(), 8);
    for (let seq = 0; seq < 50; seq++) p.apply(seq, RIGHT);
    expect(p.pendingCount).toBe(8);
  });
});
