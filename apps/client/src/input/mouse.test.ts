import { describe, expect, it } from 'vitest';
import { wheelSteps } from './mouse';

describe('wheelSteps', () => {
  it('maps one notch of each delta mode to about one step', () => {
    expect(wheelSteps({ deltaY: 100, deltaMode: 0 })).toBeCloseTo(1);
    expect(wheelSteps({ deltaY: -3, deltaMode: 1 })).toBeCloseTo(-1);
  });

  it('caps fast flicks and ignores garbage', () => {
    expect(wheelSteps({ deltaY: 5000, deltaMode: 0 })).toBe(3);
    expect(wheelSteps({ deltaY: -2, deltaMode: 2 })).toBe(-3);
    expect(wheelSteps({ deltaY: Number.NaN, deltaMode: 0 })).toBe(0);
  });
});
