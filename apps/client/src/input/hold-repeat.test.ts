import { describe, expect, it } from 'vitest';
import { ATTACK_REPEAT, HoldRepeat } from './hold-repeat';

describe('HoldRepeat', () => {
  it('a quick tap is exactly one press', () => {
    const r = new HoldRepeat();
    r.down(0);
    r.up();
    expect(r.take(0.05)).toBe(1);
    expect(r.take(1)).toBe(0);
  });

  it('holding repeats after the initial delay at the interval', () => {
    const r = new HoldRepeat();
    r.down(0);
    let total = r.take(0);
    for (let t = 1 / 60; t <= 1; t += 1 / 60) total += r.take(t);
    const expected = 1 + 1 + Math.floor((1 - ATTACK_REPEAT.initialDelay) / ATTACK_REPEAT.interval);
    expect(total).toBe(expected);
  });

  it('repeats faster than the sim input buffer so combos keep chaining', () => {
    expect(ATTACK_REPEAT.interval).toBeLessThan(0.15);
  });

  it('two fingers on the button count as one hold', () => {
    const r = new HoldRepeat();
    r.down(0);
    r.down(0.01);
    expect(r.take(0.02)).toBe(1);
    r.up();
    expect(r.held).toBe(true);
    r.up();
    expect(r.held).toBe(false);
  });

  it('does not burst stale repeats after a stall', () => {
    const r = new HoldRepeat();
    r.down(0);
    r.take(0);
    expect(r.take(5)).toBeLessThanOrEqual(2);
    expect(r.take(5 + ATTACK_REPEAT.interval / 2)).toBe(0);
    expect(r.take(5 + ATTACK_REPEAT.interval * 1.01)).toBe(1);
  });

  it('reset releases the hold but keeps an unconsumed press', () => {
    const r = new HoldRepeat();
    r.down(0);
    r.reset();
    expect(r.held).toBe(false);
    expect(r.take(1)).toBe(1);
  });
});
