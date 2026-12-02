import { describe, expect, it } from 'vitest';
import { MOVEMENT_DT, createMovementState } from '@xianmi/shared';
import { EdgeLatch, FixedStepClock, interpolate } from './sim-clock';

/** Simulate `seconds` of frames at `hz`, pressing once at `pressAt` seconds; count toggles. */
function runFrames(hz: number, seconds: number, pressAt: number) {
  const clock = new FixedStepClock(MOVEMENT_DT);
  const latch = new EdgeLatch();
  let ticks = 0;
  let toggles = 0;
  let pressed = false;
  let pressFrameTicks = -1;
  const frames = Math.round(seconds * hz);
  for (let i = 0; i < frames; i++) {
    const t = i / hz;
    const press = !pressed && t >= pressAt;
    if (press) {
      latch.press();
      pressed = true;
    }
    const n = clock.advance(1 / hz);
    if (press) pressFrameTicks = n;
    for (let k = 0; k < n; k++) {
      ticks++;
      if (latch.consume()) toggles++;
    }
  }
  return { ticks, toggles, pressFrameTicks, pending: latch.pending };
}

describe('FixedStepClock', () => {
  it('runs 30 ticks per second regardless of frame rate', () => {
    for (const hz of [30, 60, 75, 120, 144, 240]) {
      const { ticks } = runFrames(hz, 2, 99);
      expect(Math.abs(ticks - 60)).toBeLessThanOrEqual(1);
    }
  });

  it('runs several ticks per frame at low frame rates', () => {
    const clock = new FixedStepClock(MOVEMENT_DT);
    expect(clock.advance(0.1)).toBe(3);
  });

  it('clamps catch-up after a stall (no spiral of death)', () => {
    const clock = new FixedStepClock(MOVEMENT_DT, 0.25, 5);
    expect(clock.advance(10)).toBe(5);
    expect(clock.alpha).toBeGreaterThanOrEqual(0);
    expect(clock.alpha).toBeLessThan(1);
    // The backlog is gone: a normal frame afterwards runs a normal number of ticks.
    expect(clock.advance(1 / 60)).toBeLessThanOrEqual(1);
  });

  it('ignores negative / non-finite frame times and resets', () => {
    const clock = new FixedStepClock(MOVEMENT_DT);
    expect(clock.advance(Number.NaN)).toBe(0);
    expect(clock.advance(-1)).toBe(0);
    expect(clock.advance(Number.POSITIVE_INFINITY)).toBe(0);
    clock.advance(MOVEMENT_DT * 0.5);
    expect(clock.alpha).toBeCloseTo(0.5, 9);
    clock.reset();
    expect(clock.alpha).toBe(0);
  });
});

describe('EdgeLatch (flight toggle)', () => {
  it('a press on a frame that runs no tick is kept for the next tick (144 Hz)', () => {
    // At 144 Hz most frames run no tick; try many press phases.
    for (let phase = 0; phase < 12; phase++) {
      const r = runFrames(144, 1, 0.2 + phase / 144);
      expect(r.toggles).toBe(1);
      expect(r.pending).toBe(0);
    }
    expect(runFrames(144, 1, 0.2 + 1 / 144).pressFrameTicks).toBe(0); // the case is exercised
  });

  it('a press on a frame that runs several ticks toggles exactly once (10 fps)', () => {
    const r = runFrames(10, 1, 0.3);
    expect(r.pressFrameTicks).toBeGreaterThan(1);
    expect(r.toggles).toBe(1);
  });

  it('two presses before a tick are both delivered, on consecutive ticks', () => {
    const latch = new EdgeLatch();
    latch.press();
    latch.press();
    expect([latch.consume(), latch.consume(), latch.consume()]).toEqual([true, true, false]);
  });

  it('collapses a burst beyond the cap', () => {
    const latch = new EdgeLatch(2);
    for (let i = 0; i < 10; i++) latch.press();
    expect(latch.pending).toBe(2);
  });
});

describe('interpolate', () => {
  it('blends position and altitude linearly', () => {
    const a = { ...createMovementState(0, 0), altitude: 0 };
    const b = { ...createMovementState(2, -4), altitude: 6 };
    const r = interpolate(a, b, 0.25);
    expect(r.x).toBeCloseTo(0.5, 12);
    expect(r.z).toBeCloseTo(-1, 12);
    expect(r.altitude).toBeCloseTo(1.5, 12);
  });

  it('takes the short way round across the ±PI seam', () => {
    const a = { ...createMovementState(), facing: Math.PI - 0.05 };
    const b = { ...createMovementState(), facing: -Math.PI + 0.05 };
    const mid = interpolate(a, b, 0.5);
    expect(Math.abs(Math.abs(mid.facing) - Math.PI)).toBeLessThan(1e-9);
    const quarter = interpolate(a, b, 0.25);
    expect(quarter.facing).toBeCloseTo(Math.PI - 0.025, 9);
  });

  it('clamps alpha to [0, 1]', () => {
    const a = createMovementState(0, 0);
    const b = createMovementState(1, 0);
    expect(interpolate(a, b, -1).x).toBe(0);
    expect(interpolate(a, b, 2).x).toBe(1);
  });
});
