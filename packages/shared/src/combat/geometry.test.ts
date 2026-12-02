import { describe, expect, it } from 'vitest';
import {
  circleHitsShape,
  fromGroundShape,
  groundShapeHitsCircle,
  placeShape,
  toGroundShape,
  type ShapeDef,
} from './geometry';

const deg = (d: number) => (d * Math.PI) / 180;

describe('circle', () => {
  const s = placeShape({ kind: 'circle', radius: 2, offset: 1 }, 0, 0, 0, 1);
  it('is centred at anchor + dir * offset', () => {
    expect([s.x, s.z]).toEqual([0, 1]);
  });
  it('hits inside, touching, and misses outside', () => {
    expect(circleHitsShape(s, 0, 2, 0.1)).toBe(true);
    expect(circleHitsShape(s, 2.5, 1, 0.5)).toBe(true);
    expect(circleHitsShape(s, 2.6, 1, 0.5)).toBe(false);
  });
});

describe('arc', () => {
  const s = placeShape({ kind: 'arc', radius: 2, angle: deg(90) }, 0, 0, 0, 1);
  it('hits along the facing up to radius + target radius', () => {
    expect(circleHitsShape(s, 0, 2.4, 0.5)).toBe(true);
    expect(circleHitsShape(s, 0, 2.6, 0.5)).toBe(false);
  });
  it('misses outside the opening angle', () => {
    expect(circleHitsShape(s, 2, 0, 0.5)).toBe(false);
    expect(circleHitsShape(s, 1.5, 0.3, 0.5)).toBe(false);
    expect(circleHitsShape(s, 0, -1, 0.5)).toBe(false);
  });
  it('hits a target outside the angle that overlaps an edge', () => {
    expect(circleHitsShape(s, 1.2, 0.9, 0.5)).toBe(true);
  });
  it('hits a target covering the apex', () => {
    expect(circleHitsShape(s, 0, -0.4, 0.5)).toBe(true);
  });
  it('handles reflex angles (golem sweep)', () => {
    const wide = placeShape({ kind: 'arc', radius: 3.8, angle: deg(210) }, 0, 0, 0, 1);
    expect(circleHitsShape(wide, 2, -0.3, 0.3)).toBe(true);
    expect(circleHitsShape(wide, 0, -2, 0.3)).toBe(false);
  });
});

describe('rect', () => {
  const s = placeShape({ kind: 'rect', back: 0, front: 3, width: 1 }, 0, 0, 1, 0);
  it('covers [back, front] along dir and width across it', () => {
    expect(circleHitsShape(s, 2, 0.7, 0.3)).toBe(true);
    expect(circleHitsShape(s, 2, 0.9, 0.3)).toBe(false);
    expect(circleHitsShape(s, 3.25, 0, 0.3)).toBe(true);
    expect(circleHitsShape(s, 3.35, 0, 0.3)).toBe(false);
    expect(circleHitsShape(s, -0.4, 0, 0.3)).toBe(false);
  });
  it('sweep extends the back edge by the distance moved this tick', () => {
    const def: ShapeDef = { kind: 'rect', back: 0, front: 1, width: 1, sweep: true };
    expect(circleHitsShape(placeShape(def, 0, 0, 1, 0, 0), -1.5, 0, 0.2)).toBe(false);
    expect(circleHitsShape(placeShape(def, 0, 0, 1, 0, 2), -1.5, 0, 0.2)).toBe(true);
  });
});

describe('GroundShape conversion', () => {
  const defs: ShapeDef[] = [
    { kind: 'circle', radius: 2.8, offset: 2 },
    { kind: 'arc', radius: 3.8, angle: deg(210) },
    { kind: 'rect', back: -0.3, front: 2.1, width: 1 },
  ];
  it('rect GroundShape is centred, with length = front - back', () => {
    const g = toGroundShape(placeShape(defs[2]!, 1, 1, 0, 1));
    expect(g).toMatchObject({ kind: 'rect', x: 1, length: 2.4, width: 1 });
    if (g.kind === 'rect') expect(g.z).toBeCloseTo(1.9, 12);
  });
  it('round-trips with the same hit results', () => {
    const dir = [Math.SQRT1_2, -Math.SQRT1_2] as const;
    for (const def of defs) {
      const placed = placeShape(def, 3, -2, dir[0], dir[1]);
      const g = toGroundShape(placed);
      const back = fromGroundShape(g);
      for (let x = -4; x <= 10; x += 0.37) {
        for (let z = -9; z <= 5; z += 0.41) {
          expect(groundShapeHitsCircle(g, x, z, 0.45)).toBe(circleHitsShape(placed, x, z, 0.45));
          expect(circleHitsShape(back, x, z, 0.45)).toBe(circleHitsShape(placed, x, z, 0.45));
        }
      }
    }
  });
});
