import { describe, expect, it } from 'vitest';
import { buttonBits, NO_BUTTONS, type DecodedInput } from '@xianmi/shared/protocol';
import { IDLE_INPUT, InputQueue } from './input-queue';

const input = (moveX: number, moveZ = 0, extra: Partial<DecodedInput> = {}): DecodedInput => ({
  ...IDLE_INPUT,
  move: { moveX, moveZ, toggleFlight: false },
  ...extra,
});
const RIGHT = input(1);
const TOGGLE: DecodedInput = { ...IDLE_INPUT, move: { moveX: 0, moveZ: 0, toggleFlight: true } };
const ATTACK = buttonBits({ attack: true });
const DODGE = buttonBits({ dodge: true });

function queue(max = 8) {
  return new InputQueue({ max, starveDecay: 0.5, starveMaxRepeat: 3, driftWindowTicks: 10_000 });
}

describe('InputQueue', () => {
  it('applies exactly one input per tick, in order, and acks it', () => {
    const q = queue();
    for (let s = 0; s < 5; s++) q.push(s, input(s / 10));
    for (let s = 0; s < 5; s++) {
      expect(q.next().move.moveX).toBe(s / 10);
      expect(q.ackSeq).toBe(s);
    }
  });

  it('rejects stale and duplicate sequence numbers, accepts gaps', () => {
    const q = queue();
    expect(q.push(5, RIGHT)).toBe('queued');
    expect(q.push(5, RIGHT)).toBe('stale');
    expect(q.push(3, RIGHT)).toBe('stale');
    expect(q.push(9, RIGHT)).toBe('queued');
    expect(q.length).toBe(2);
  });

  it('is bounded: overflow drops the oldest input', () => {
    const q = queue(4);
    for (let s = 0; s < 10; s++) q.push(s, RIGHT);
    expect(q.length).toBe(4);
    q.next();
    expect(q.ackSeq).toBe(6);
    expect(q.stats.overflowDrops).toBe(6);
  });

  it('a dropped flight toggle is folded into the next input (two toggles cancel)', () => {
    const q = queue(1);
    q.push(0, TOGGLE);
    q.push(1, RIGHT);
    expect(q.next().move).toEqual({ ...RIGHT.move, toggleFlight: true });

    const q2 = queue(1);
    q2.push(0, TOGGLE);
    q2.push(1, TOGGLE);
    expect(q2.next().move.toggleFlight).toBe(false);
  });

  it('dropped button presses survive (OR-folded) with their aim, but never multiply', () => {
    const q = queue(1);
    q.push(0, input(0, 0, { buttons: ATTACK, aimX: 0, aimZ: 1 }));
    q.push(1, input(0, 0, { buttons: DODGE }));
    q.push(2, RIGHT);
    const out = q.next();
    expect(out.buttons).toBe(ATTACK | DODGE);
    expect([out.aimX, out.aimZ]).toEqual([0, 1]);
    expect(q.next().buttons).toBe(NO_BUTTONS);
  });

  it('starvation repeats the last move with decay, then stops; toggles, presses and aim never repeat', () => {
    const q = queue();
    q.push(0, { move: { moveX: 1, moveZ: -1, toggleFlight: true }, aimX: 1, aimZ: 0, buttons: ATTACK, viewTick: 40 });
    q.next();
    const repeat = (k: number) => ({
      move: { moveX: k, moveZ: -k, toggleFlight: false },
      aimX: 0,
      aimZ: 0,
      buttons: NO_BUTTONS,
      viewTick: 40,
    });
    expect(q.next()).toEqual(repeat(0.5));
    expect(q.next()).toEqual(repeat(0.25));
    expect(q.next()).toEqual(repeat(0.125));
    expect(q.next()).toEqual({ ...IDLE_INPUT, viewTick: 40 });
    expect(q.ackSeq).toBe(0);
    expect(q.stats.starvedTicks).toBe(4);
  });

  it('starvation without a prior view tick repeats none', () => {
    const q = queue();
    q.push(0, RIGHT);
    q.next();
    expect(q.next().viewTick).toBeUndefined();
  });

  it('drift control: a persistent backlog is trimmed so added latency stays small', () => {
    const q = new InputQueue({ max: 8, starveDecay: 0.5, starveMaxRepeat: 3, driftWindowTicks: 60 });
    let seq = 0;
    let maxLen = 0;
    for (let t = 0; t < 30 * 120; t++) {
      if (t % 3 === 0) for (let i = 0; i < 3; i++) q.push(seq++, RIGHT);
      if (t % 100 === 0) q.push(seq++, RIGHT);
      q.next();
      maxLen = Math.max(maxLen, q.length);
    }
    expect(maxLen).toBeLessThanOrEqual(4);
    expect(q.stats.overflowDrops).toBe(0);
    expect(q.stats.driftDrops).toBeGreaterThan(0);
  });

  it('a client flooding inputs stays bounded and still gets one input per tick', () => {
    const q = new InputQueue({ max: 8, starveDecay: 0.5, starveMaxRepeat: 3 });
    let seq = 0;
    for (let t = 0; t < 300; t++) {
      for (let i = 0; i < 5; i++) q.push(seq++, RIGHT);
      q.next();
      expect(q.length).toBeLessThanOrEqual(8);
    }
    expect(q.stats.applied).toBe(300);
  });
});
