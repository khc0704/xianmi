import { describe, expect, it } from 'vitest';
import { COMBAT } from './stats';
import { input, newWorld, run } from './test-helpers';
import {
  createCombatWorld,
  getEntity,
  spawnEnemy,
  spawnPlayer,
  stepCombat,
  type CombatWorld,
} from './world';
import type { EntityId } from './types';

function positionOf(w: CombatWorld, id: EntityId): [number, number] {
  const m = getEntity(w, id)!.movement;
  return [m.x, m.z];
}

describe('body separation', () => {
  it('splits an overlap by inverse weight: an inkling yields twice as much as a player', () => {
    const w = newWorld();
    const p = spawnPlayer(w, { x: 0, z: 0 });
    const e = spawnEnemy(w, 'inkling', 0.8, 0);
    run(w, 1, () => ({}), [p, e]);
    expect(positionOf(w, e)[0] - 0.8).toBeCloseTo(0.1, 12);
    expect(positionOf(w, p)).toEqual([expect.closeTo(-0.05, 12), 0]);
  });

  it('moves each body at most bodyPushMaxPerTick per tick until the overlap is gone', () => {
    const w = newWorld();
    const p = spawnPlayer(w, { x: 0, z: 0 });
    const e = spawnEnemy(w, 'inkling', 0.1, 0);
    let [previousP] = positionOf(w, p);
    let [previousE] = positionOf(w, e);
    for (let t = 0; t < 10; t++) {
      run(w, 1, () => ({}), [p, e]);
      const [x] = positionOf(w, p);
      const [y] = positionOf(w, e);
      expect(previousP - x).toBeLessThanOrEqual(COMBAT.bodyPushMaxPerTick + 1e-12);
      expect(y - previousE).toBeLessThanOrEqual(COMBAT.bodyPushMaxPerTick + 1e-12);
      previousP = x;
      previousE = y;
    }
    expect(previousE - previousP).toBeCloseTo(0.5 + 0.45, 12);
  });

  it('a stone golem never yields: a player walking into it is blocked at its surface', () => {
    const w = newWorld();
    const p = spawnPlayer(w, { x: 0, z: 0 });
    const g = spawnEnemy(w, 'stoneGolem', 0, 3);
    run(w, 60, () => ({ [p]: input({ move: [0, 1] }) }), [g]);
    expect(positionOf(w, g)).toEqual([0, 3]);
    const [x, z] = positionOf(w, p);
    expect(x).toBeCloseTo(0, 12);
    expect(3 - z).toBeGreaterThanOrEqual(0.5 + 1.2 - 1e-9);
  });

  it('pushes a player out of an overlapping golem, at most bodyPushMaxPerTick per tick', () => {
    const w = newWorld();
    const p = spawnPlayer(w, { x: 0, z: 0 });
    const g = spawnEnemy(w, 'stoneGolem', 0.3, 0);
    let previous = positionOf(w, p)[0];
    for (let t = 0; t < 10; t++) {
      run(w, 1, () => ({}), [g]);
      const x = positionOf(w, p)[0];
      expect(previous - x).toBeLessThanOrEqual(COMBAT.bodyPushMaxPerTick + 1e-12);
      previous = x;
    }
    expect(positionOf(w, g)).toEqual([0.3, 0]);
    expect(previous).toBeCloseTo(0.3 - 1.7, 12);
  });

  it('golems do not shove each other or inklings off them', () => {
    const w = newWorld();
    const a = spawnEnemy(w, 'stoneGolem', 0, 0);
    const b = spawnEnemy(w, 'stoneGolem', 1, 0);
    const e = spawnEnemy(w, 'inkling', 0, 1);
    run(w, 10, () => ({}), [a, b, e]);
    expect(positionOf(w, a)).toEqual([0, 0]);
    expect(positionOf(w, b)).toEqual([1, 0]);
    const [x, z] = positionOf(w, e);
    expect(Math.hypot(x, z)).toBeGreaterThanOrEqual(1.2 + 0.45 - 1e-9);
  });

  it('splits exactly overlapping enemies in opposite directions', () => {
    const w = newWorld();
    const a = spawnEnemy(w, 'inkling', 5, 5);
    const b = spawnEnemy(w, 'inkling', 5, 5);
    run(w, 1, () => ({}), [a, b]);
    const [ax, az] = positionOf(w, a);
    const [bx, bz] = positionOf(w, b);
    expect(ax - 5).toBeCloseTo(-(bx - 5), 12);
    expect(az - 5).toBeCloseTo(-(bz - 5), 12);
    run(w, 10, () => ({}), [a, b]);
    const [cx, cz] = positionOf(w, a);
    const [dx, dz] = positionOf(w, b);
    expect(Math.hypot(cx - dx, cz - dz)).toBeCloseTo(0.9, 9);
  });

  it('never pushes players apart, so PvP bodies are unaffected', () => {
    const w = createCombatWorld({ seed: 1, idPrefix: 'sep', pvp: { mode: 'duel' } });
    const a = spawnPlayer(w, { x: 1, z: 1 });
    const b = spawnPlayer(w, { x: 1, z: 1 });
    run(w, 10, () => ({}));
    expect(positionOf(w, a)).toEqual([1, 1]);
    expect(positionOf(w, b)).toEqual([1, 1]);
  });

  it('ignores airborne bodies', () => {
    const w = newWorld();
    const p = spawnPlayer(w, { x: 0, z: 0 });
    stepCombat(w, new Map([[p, input({ toggleFlight: true })]]));
    run(w, 40, () => ({}));
    expect(getEntity(w, p)!.movement.mode).toBe('flight');
    const e = spawnEnemy(w, 'inkling', 0.1, 0);
    run(w, 5, () => ({}), [e]);
    expect(positionOf(w, e)).toEqual([0.1, 0]);
  });

  it('keeps pushed bodies on walkable ground', () => {
    const radius = 5;
    const w = createCombatWorld({
      seed: 1,
      idPrefix: 'sep',
      walkable: { distanceToEdge: (x, z) => radius - Math.hypot(x, z) },
    });
    const p = spawnPlayer(w, { x: 3.9, z: 0 });
    const e = spawnEnemy(w, 'inkling', 4.2, 0);
    const g = spawnEnemy(w, 'stoneGolem', -2.5, 0);
    const q = spawnPlayer(w, { x: -3.9, z: 0 });
    run(w, 10, () => ({}), [p, e, g, q]);
    for (const id of [e, q]) {
      const [x, z] = positionOf(w, id);
      expect(radius - Math.hypot(x, z)).toBeGreaterThanOrEqual(COMBAT.walkableEdgeMargin - 1e-6);
    }
  });

  it('slows but does not block a player walking into a crowd of inklings', () => {
    const w = newWorld();
    const p = spawnPlayer(w, { x: 0, z: 0 });
    const crowd = [0, 1, 2].map((i) => spawnEnemy(w, 'inkling', (i - 1) * 0.8, 1.5));
    run(w, 30, () => ({ [p]: input({ move: [0, 1] }) }), crowd);
    const z = positionOf(w, p)[1];
    expect(z).toBeGreaterThan(3.5);
    expect(z).toBeLessThan(6);
  });
});
