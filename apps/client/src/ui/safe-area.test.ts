import { describe, expect, it } from 'vitest';
import { clampIntoView } from './safe-area';

const view = { width: 800, height: 400 };
const none = { top: 0, right: 0, bottom: 0, left: 0 };
const notch = { top: 0, right: 0, bottom: 21, left: 47 };

describe('clampIntoView', () => {
  it('leaves boxes that fit untouched', () => {
    expect(clampIntoView(400, 200, 30, 12, view, none, 6)).toEqual({ x: 400, y: 200 });
  });

  it('pushes a box clipped by the top edge back inside', () => {
    expect(clampIntoView(400, 4, 30, 12, view, none, 6)).toEqual({ x: 400, y: 18 });
  });

  it('respects safe-area insets', () => {
    const c = clampIntoView(20, 395, 30, 12, view, notch, 6);
    expect(c.x).toBe(47 + 6 + 30);
    expect(c.y).toBe(400 - 21 - 6 - 12);
  });

  it('centres a box larger than the safe area', () => {
    expect(clampIntoView(10, 10, 500, 12, view, none, 6).x).toBe(400);
  });
});
