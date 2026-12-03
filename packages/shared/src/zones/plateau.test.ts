import { describe, expect, it } from 'vitest';
import { exactCos, exactSin } from './exact-math';
import {
  CLEAR_RADIUS,
  LAKE,
  PLATEAU_OBSTACLES,
  PLATEAU_PROPS,
  PLATEAU_WALKABLE,
  STREAM,
  STREAM_DIR,
  STREAM_ORIGIN,
  WALK_EDGE_MARGIN,
  isLand,
  obstacleDistance,
  rimDistance,
  rimRadius,
  walkableDistance,
  waterDistance,
} from './index';

function referenceRim(theta: number): number {
  const north = Math.max(0, -Math.sin(theta));
  const wobble =
    2.6 * Math.sin(3 * theta + 0.7) + 1.7 * Math.sin(5 * theta + 2.1) + 0.9 * Math.sin(9 * theta + 0.3);
  return 66 - 24 * Math.pow(north, 1.5) + wobble * (1 - 0.35 * north);
}

function lcg(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

const RIM_SAMPLES = Array.from({ length: 20000 }, (_, i) => {
  const t = (i / 20000) * Math.PI * 2;
  const r = referenceRim(t) - WALK_EDGE_MARGIN;
  return [r * Math.cos(t), r * Math.sin(t)] as const;
});

function bruteEdgeDistance(x: number, z: number): number {
  let best = Infinity;
  for (const [px, pz] of RIM_SAMPLES) best = Math.min(best, Math.hypot(px - x, pz - z));
  return best;
}

describe('exact trig', () => {
  it('matches Math.sin / Math.cos', () => {
    for (let x = -60; x <= 60; x += 0.0137) {
      expect(Math.abs(exactSin(x) - Math.sin(x))).toBeLessThan(1e-9);
      expect(Math.abs(exactCos(x) - Math.cos(x))).toBeLessThan(1e-9);
    }
  });
});

describe('plateau rim', () => {
  it('follows the reference shape', () => {
    for (let t = -Math.PI; t <= Math.PI; t += 0.001) {
      expect(Math.abs(rimRadius(t) - referenceRim(t))).toBeLessThan(1e-7);
    }
  });

  it('keeps the clear zone on the plateau and the north rim near 40 m', () => {
    for (let t = -Math.PI; t <= Math.PI; t += 0.01) expect(rimRadius(t)).toBeGreaterThan(CLEAR_RADIUS + 10);
    expect(rimRadius(-Math.PI / 2)).toBeGreaterThan(38);
    expect(rimRadius(-Math.PI / 2)).toBeLessThan(46);
    expect(rimDistance(0, 0)).toBeGreaterThan(CLEAR_RADIUS);
  });

  it('signs the walkable edge', () => {
    expect(walkableDistance(0, 0)).toBeGreaterThan(0);
    expect(walkableDistance(0, -60)).toBeLessThan(0);
    expect(walkableDistance(80, 0)).toBeLessThan(0);
    expect(PLATEAU_WALKABLE.distanceToEdge(3, 4)).toBe(walkableDistance(3, 4));
  });

  it('approximates the Euclidean distance near the edge', () => {
    const rand = lcg(7);
    for (let i = 0; i < 400; i++) {
      const t = rand() * Math.PI * 2;
      const r = referenceRim(t) - WALK_EDGE_MARGIN + (rand() - 0.5) * 6;
      const x = r * Math.cos(t);
      const z = r * Math.sin(t);
      const d = walkableDistance(x, z);
      if (obstacleDistance(x, z) <= Math.abs(d) + 0.5) continue;
      const brute = bruteEdgeDistance(x, z);
      expect(Math.abs(Math.abs(d) - brute)).toBeLessThan(0.08 + 0.06 * brute);
    }
  });
});

describe('plateau water', () => {
  it('finds the lake and the stream', () => {
    expect(waterDistance(LAKE.x, LAKE.z)).toBeLessThan(-LAKE.radius * 0.7);
    const centre = STREAM.wiggleA * Math.sin(STREAM.phaseA) + STREAM.wiggleB * Math.sin(STREAM.phaseB);
    const x = STREAM_ORIGIN.x - STREAM_DIR.z * centre;
    const z = STREAM_ORIGIN.z + STREAM_DIR.x * centre;
    expect(waterDistance(x, z)).toBeLessThan(-0.5);
    expect(isLand(x, z)).toBe(false);
    expect(isLand(0, 0)).toBe(true);
  });
});

describe('plateau obstacles', () => {
  it('carves every obstacle out of the walkable area', () => {
    expect(PLATEAU_OBSTACLES.length).toBeGreaterThan(PLATEAU_PROPS.length - 1);
    for (const o of PLATEAU_OBSTACLES) {
      expect(walkableDistance(o.x, o.z)).toBeLessThan(0);
      expect(walkableDistance(o.x, o.z)).toBeCloseTo(Math.min(-o.r, walkableDistance(o.x, o.z)), 9);
      expect(isLand(o.x, o.z)).toBe(false);
      expect(walkableDistance(o.x + o.r + 0.3, o.z)).toBeLessThan(0.31);
    }
  });

  it('blocks a walk through an obstacle with keepOnWalkable', async () => {
    const { keepOnWalkable } = await import('../combat/walkable');
    const lantern = PLATEAU_PROPS.find((p) => p.kind === 'lantern')!;
    const from = { x: lantern.x - 1.5, z: lantern.z, vx: 0, vz: 0, mode: 'ground' } as const;
    const to = { ...from, x: lantern.x, vx: 6 };
    const kept = keepOnWalkable(PLATEAU_WALKABLE, from as never, to as never, 0.3);
    expect(Math.hypot(kept.x - lantern.x, kept.z - lantern.z)).toBeGreaterThan(0.45 + 0.29);
  });

  it('keeps the spawn point and the plaza clear', () => {
    expect(obstacleDistance(0, 0)).toBeGreaterThan(2);
    for (const radius of [1.5, 4.5]) {
      for (let t = 0; t < Math.PI * 2; t += 0.05) {
        expect(walkableDistance(Math.cos(t) * radius, Math.sin(t) * radius)).toBeGreaterThan(0.5);
      }
    }
  });

  it('keeps every obstacle on the plateau and off the water', () => {
    for (const o of PLATEAU_OBSTACLES) {
      expect(rimDistance(o.x, o.z)).toBeGreaterThan(o.r);
      expect(waterDistance(o.x, o.z)).toBeGreaterThan(o.r * 0.5);
    }
  });
});
