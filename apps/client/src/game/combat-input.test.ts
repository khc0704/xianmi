import { describe, expect, it } from 'vitest';
import { MOVEMENT_DT } from '@xianmi/shared';
import { CombatButtonLatch, aimLookAhead, aimToward, screenToWorld } from './combat-input';
import { FixedStepClock } from './sim-clock';

describe('CombatButtonLatch', () => {
  it('keeps a press made on a frame that runs no tick for the next tick', () => {
    const latch = new CombatButtonLatch();
    latch.press({ attack: 1 });
    expect(latch.pending('attack')).toBe(1);
    expect(latch.consume()).toEqual({ attack: true });
    expect(latch.consume()).toEqual({});
  });

  it('hands a press to the first tick only when a frame runs several ticks', () => {
    const latch = new CombatButtonLatch();
    latch.press({ skill2: 1 });
    const ticks = [latch.consume(), latch.consume(), latch.consume()];
    expect(ticks.filter((p) => p.skill2)).toHaveLength(1);
    expect(ticks[0]).toEqual({ skill2: true });
  });

  it('latches slots independently and delivers simultaneous presses on one tick', () => {
    const latch = new CombatButtonLatch();
    latch.press({ attack: 1, dodge: 1 });
    latch.press({ skill1: 1 });
    expect(latch.consume()).toEqual({ attack: true, skill1: true, dodge: true });
  });

  it('spreads a double tap over consecutive ticks and caps the backlog', () => {
    const latch = new CombatButtonLatch(2);
    latch.press({ attack: 5 });
    expect(latch.pending('attack')).toBe(2);
    expect(latch.consume().attack).toBe(true);
    expect(latch.consume().attack).toBe(true);
    expect(latch.consume().attack).toBeUndefined();
  });

  it('never drops or doubles a press at any frame rate', () => {
    for (const hz of [24, 30, 60, 144, 240]) {
      for (let phase = 0; phase < 20; phase++) {
        const clock = new FixedStepClock(MOVEMENT_DT);
        const latch = new CombatButtonLatch();
        const pressFrame = 10 + phase;
        let delivered = 0;
        for (let f = 0; f < 120; f++) {
          if (f === pressFrame) latch.press({ attack: 1 });
          const ticks = clock.advance(1 / hz);
          for (let i = 0; i < ticks; i++) if (latch.consume().attack) delivered++;
        }
        expect(delivered).toBe(1);
      }
    }
  });
});

describe('screenToWorld', () => {
  it('maps screen up to world -Z and right to +X at yaw 0', () => {
    const up = screenToWorld(0, 1, 0);
    expect(up.x).toBeCloseTo(0, 12);
    expect(up.z).toBeCloseTo(-1, 12);
    const right = screenToWorld(1, 0, 0);
    expect(right.x).toBeCloseTo(1, 12);
    expect(right.z).toBeCloseTo(0, 12);
  });

  it('rotates with the camera yaw and preserves length', () => {
    const v = screenToWorld(0.6, 0.8, Math.PI / 2);
    expect(Math.hypot(v.x, v.z)).toBeCloseTo(1, 12);
    expect(v.x).toBeCloseTo(-0.8, 12);
    expect(v.z).toBeCloseTo(-0.6, 12);
  });
});

describe('aimToward', () => {
  it('returns a unit direction toward the target point', () => {
    const a = aimToward(1, 1, 4, 5);
    expect(a.x).toBeCloseTo(0.6, 12);
    expect(a.z).toBeCloseTo(0.8, 12);
  });

  it('returns zero (auto-target) inside the dead radius or for non-finite input', () => {
    expect(aimToward(0, 0, 0.2, 0.1)).toEqual({ x: 0, z: 0 });
    expect(aimToward(0, 0, Number.NaN, 3)).toEqual({ x: 0, z: 0 });
    expect(aimToward(0, 0, Infinity, 3)).toEqual({ x: 0, z: 0 });
  });
});

describe('aimLookAhead', () => {
  it('is zero without aim and near the screen centre', () => {
    expect(aimLookAhead(undefined, 16 / 9, 0)).toEqual({ x: 0, z: 0 });
    const near = aimLookAhead({ kind: 'pointer', ndcX: 0.02, ndcY: 0.03 }, 16 / 9, 0);
    expect(Math.hypot(near.x, near.z)).toBe(0);
  });

  it('points a pointer toward its screen direction with full strength at the edge', () => {
    const right = aimLookAhead({ kind: 'pointer', ndcX: 1, ndcY: 0 }, 16 / 9, 0);
    expect(right.x).toBeCloseTo(1);
    expect(right.z).toBeCloseTo(0);
    const up = aimLookAhead({ kind: 'pointer', ndcX: 0, ndcY: 0.5 }, 16 / 9, 0);
    expect(up.x).toBeCloseTo(0);
    expect(up.z).toBeLessThan(0);
    expect(Math.hypot(up.x, up.z)).toBeLessThan(1);
  });

  it('uses the stick tilt as strength, capped at 1', () => {
    const half = aimLookAhead({ kind: 'stick', x: 0.5, y: 0 }, 1, 0);
    expect(half.x).toBeCloseTo(0.5);
    const over = aimLookAhead({ kind: 'stick', x: 1, y: 1 }, 1, 0);
    expect(Math.hypot(over.x, over.z)).toBeCloseTo(1);
  });
});
