import { describe, expect, it } from 'vitest';
import { CooldownTracker } from './cooldown-tracker';

describe('CooldownTracker', () => {
  it('learns the full length when a cooldown starts and reports the remaining fraction', () => {
    const t = new CooldownTracker();
    expect(t.update(0)).toBe(0);
    expect(t.update(4)).toBe(1);
    expect(t.update(3)).toBeCloseTo(0.75, 12);
    expect(t.update(1)).toBeCloseTo(0.25, 12);
    expect(t.update(0)).toBe(0);
  });

  it('restarts on a jump up, even before the previous cooldown ended', () => {
    const t = new CooldownTracker();
    t.update(4);
    t.update(1);
    expect(t.update(6)).toBe(1);
    expect(t.update(3)).toBeCloseTo(0.5, 12);
  });

  it('treats missing or invalid values as ready', () => {
    const t = new CooldownTracker();
    expect(t.update(undefined)).toBe(0);
    expect(t.update(Number.NaN)).toBe(0);
    expect(t.update(-2)).toBe(0);
  });
});
