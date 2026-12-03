import { describe, expect, it } from 'vitest';
import { RuneOrbit } from './character-rig';

function run(dt: number, frames: number, marks = 3): number[][] {
  const orbit = new RuneOrbit(0, 1.4);
  const out: number[][] = [];
  for (let f = 0; f < frames; f++) {
    orbit.update(dt, marks);
    out.push([orbit.scales.x, orbit.scales.y, orbit.scales.z]);
  }
  return out;
}

describe('RuneOrbit', () => {
  it.each([1 / 15, 0.1, 0.25])('stays bounded at a frame time of %f s', (dt) => {
    for (const frame of run(dt, 60)) for (const s of frame) expect(Math.abs(s)).toBeLessThan(2);
  });

  it('settles at full size', () => {
    for (const dt of [1 / 60, 0.25]) for (const s of run(dt, 120).at(-1)!) expect(s).toBeCloseTo(1, 2);
  });

  it('keeps the 60 fps pop unchanged', () => {
    const dt = 1 / 60;
    let s = 0;
    let v = 0;
    for (const frame of run(dt, 60, 1)) {
      v += ((1 - s) * 420 - v * 16) * dt;
      s += v * dt;
      expect(frame[0]).toBeCloseTo(s, 6);
    }
  });

  it('shrinks to zero when the marks are consumed', () => {
    const orbit = new RuneOrbit(0, 1.4);
    for (let f = 0; f < 30; f++) orbit.update(0.25, 3);
    for (let f = 0; f < 4; f++) orbit.update(0.25, 0);
    expect([orbit.scales.x, orbit.scales.y, orbit.scales.z]).toEqual([0, 0, 0]);
  });

  it('recovers from a non-finite frame time', () => {
    const orbit = new RuneOrbit(0, 1.4);
    orbit.update(Number.NaN, 2);
    for (let f = 0; f < 120; f++) orbit.update(1 / 60, 2);
    expect(orbit.scales.x).toBeCloseTo(1, 2);
    expect(orbit.scales.y).toBeCloseTo(1, 2);
  });
});
