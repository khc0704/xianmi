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
  it('pushes an enemy out of a player, at most bodyPushMaxPerTick per tick, without moving the player', () => {
    const w = newWorld();
    const p = spawnPlayer(w, { x: 0, z: 0 });
    const e = spawnEnemy(w, 'inkling', 0.1, 0);
    let previous = positionOf(w, e)[0];
    for (let t = 0; t < 10; t++) {
      run(w, 1, () => ({}), [p, e]);
      const x = positionOf(w, e)[0];
      expect(x - previous).toBeLessThanOrEqual(COMBAT.bodyPushMaxPerTick + 1e-12);
      previous = x;
    }
    expect(positionOf(w, p)).toEqual([0, 0]);
    expect(previous).toBeCloseTo(0.5 + 0.45, 12);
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

  it('keeps pushed enemies on walkable ground', () => {
    const radius = 5;
    const w = createCombatWorld({
      seed: 1,
      idPrefix: 'sep',
      walkable: { distanceToEdge: (x, z) => radius - Math.hypot(x, z) },
    });
    const p = spawnPlayer(w, { x: 3.9, z: 0 });
    const e = spawnEnemy(w, 'inkling', 4.2, 0);
    run(w, 10, () => ({}), [p, e]);
    const [x, z] = positionOf(w, e);
    expect(radius - Math.hypot(x, z)).toBeGreaterThanOrEqual(COMBAT.walkableEdgeMargin - 1e-6);
  });

  it('lets a walking player shove through a crowd without being blocked', () => {
    const w = newWorld();
    const p = spawnPlayer(w, { x: 0, z: 0 });
    const crowd = [0, 1, 2].map((i) => spawnEnemy(w, 'inkling', (i - 1) * 0.8, 1.5));
    run(w, 30, () => ({ [p]: input({ move: [0, 1] }) }), crowd);
    expect(positionOf(w, p)[1]).toBeGreaterThan(4.5);
  });
});
