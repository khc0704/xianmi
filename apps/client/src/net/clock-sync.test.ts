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

    c.addSample(200, 1300 - 10, 300);
    expect(c.offsetMs(300)).toBe(1000);
    c.reset();
    c.addSample(0, 1050, 100);
    for (let i = 0; i < 16; i++) c.addSample(1000 + i, 1000 + i + 990 + 1, 1002 + i);
    const before = c.offsetMs(2000);
    const after = c.offsetMs(3000);
    expect(after - before).toBeLessThanOrEqual(10 + 1e-9);
    expect(after).toBeLessThan(before);

    c.addSample(5000, 5000 + 50 + 5000, 5100);
    expect(c.offsetMs(5100)).toBeCloseTo(5000, 6);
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
