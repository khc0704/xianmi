import { describe, expect, it } from 'vitest';
import type { MovementInput } from '@xianmi/shared';
import { InputQueue } from './input-queue';

const RIGHT: MovementInput = { moveX: 1, moveZ: 0, toggleFlight: false };
const TOGGLE: MovementInput = { moveX: 0, moveZ: 0, toggleFlight: true };

function queue(max = 8) {
  return new InputQueue({ max, starveDecay: 0.5, starveMaxRepeat: 3, driftWindowTicks: 10_000 });
}

describe('InputQueue', () => {
  it('applies exactly one input per tick, in order, and acks it', () => {
    const q = queue();
    for (let s = 0; s < 5; s++) q.push(s, { moveX: s / 10, moveZ: 0, toggleFlight: false });
    for (let s = 0; s < 5; s++) {
      expect(q.next().moveX).toBe(s / 10);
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
    q.push(1, RIGHT); // overflow: drops seq 0, carries its toggle
    expect(q.next()).toEqual({ ...RIGHT, toggleFlight: true });

    const q2 = queue(1);
    q2.push(0, TOGGLE);
    q2.push(1, TOGGLE);
    expect(q2.next().toggleFlight).toBe(false);
  });

  it('starvation repeats the last move with decay, then stops; toggles never repeat', () => {
    const q = queue();
    q.push(0, { moveX: 1, moveZ: -1, toggleFlight: true });
    q.next();
    expect(q.next()).toEqual({ moveX: 0.5, moveZ: -0.5, toggleFlight: false });
    expect(q.next()).toEqual({ moveX: 0.25, moveZ: -0.25, toggleFlight: false });
    expect(q.next()).toEqual({ moveX: 0.125, moveZ: -0.125, toggleFlight: false });
    expect(q.next()).toEqual({ moveX: 0, moveZ: 0, toggleFlight: false });
    expect(q.ackSeq).toBe(0);
    expect(q.stats.starvedTicks).toBe(4);
  });

  it('drift control: a persistent backlog is trimmed so added latency stays small', () => {
    const q = new InputQueue({ max: 8, starveDecay: 0.5, starveMaxRepeat: 3, driftWindowTicks: 60 });
    let seq = 0;
    let maxLen = 0;
    // The client clock runs 1% fast: 101 inputs per 100 ticks, plus bursty delivery (jitter).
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
