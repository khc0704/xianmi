import { describe, expect, it } from 'vitest';
import { ClockSync } from './clock-sync';
import { seeded } from './test-harness';

describe('ClockSync', () => {
  it('recovers the offset from the lowest-RTT sample despite asymmetric delays', () => {
    const trueOffset = 12_345;
    const c = new ClockSync();
    const rnd = seeded(4);
    let now = 1000;
    for (let i = 0; i < 16; i++) {
      const up = 30 + rnd() * 80;
      const down = 30 + (i === 9 ? 0 : rnd() * 80);
      const serverAt = now + up + trueOffset;
      const recv = now + up + down;
      c.addSample(now, serverAt, recv);
      now = recv + 500;
    }
    expect(Math.abs(c.serverNow(now) - (now + trueOffset))).toBeLessThan(45);
    expect(c.rttMs).toBeGreaterThan(60);
  });

  it('snaps on the first sample and on large jumps, slews small changes', () => {
    const c = new ClockSync({ slewRate: 0.01, snapThresholdMs: 250 });
    c.addSample(0, 1050, 100);
    expect(c.offsetMs(100)).toBe(1000);

    c.addSample(108, 1099, 110);
    expect(c.offsetMs(110)).toBeCloseTo(999.9, 9);
    expect(c.offsetMs(610)).toBeCloseTo(994.9, 9);
    expect(c.offsetMs(2000)).toBe(990);

    c.addSample(3000, 3000 + 1 + 5000, 3002);
    expect(c.offsetMs(3002)).toBe(5000);
  });

  it('follows a real server clock jump even when older samples had a lower RTT', () => {
    const c = new ClockSync();
    for (let i = 0; i < 8; i++) c.addSample(i * 100, i * 100 + 5 + 1000, i * 100 + 10);
    for (let i = 8; i < 10; i++) c.addSample(i * 100, i * 100 + 40 + 1400, i * 100 + 80);
    expect(c.offsetMs(1000)).toBeCloseTo(1400, 6);
  });

  it('server time never runs backwards while slewing', () => {
    const c = new ClockSync();
    c.addSample(0, 500, 100);
    c.addSample(200, 200 + 50 + 300, 300);
    let prev = -Infinity;
    for (let t = 300; t < 5000; t += 16) {
      const s = c.serverNow(t);
      expect(s).toBeGreaterThan(prev);
      prev = s;
    }
  });
});
