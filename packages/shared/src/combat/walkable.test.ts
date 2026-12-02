import { describe, expect, it } from 'vitest';
import { COMBAT } from './stats';
import { actorOf, input, run } from './test-helpers';
import type { CombatInput, CombatWorldOptions, EntityId } from './types';
import {
  createCombatWorld,
  getEntities,
  getEntity,
  spawnEnemy,
  spawnPlayer,
  stepCombat,
} from './world';

type Walkable = NonNullable<CombatWorldOptions['walkable']>;

const halfPlane = (maxX: number): Walkable => ({ distanceToEdge: (x) => maxX - x });
const disc = (radius: number): Walkable => ({
  distanceToEdge: (x, z) => radius - Math.hypot(x, z),
});
const wobblyDisc: Walkable = {
  distanceToEdge: (x, z) => 12 + 1.5 * Math.sin(3 * Math.atan2(z, x)) - Math.hypot(x, z),
};
const corner: Walkable = { distanceToEdge: (x, z) => Math.min(10 - x, 10 - z) };

const MARGIN = COMBAT.walkableEdgeMargin;
const TOLERANCE = 1e-6;

function worldOn(walkable: Walkable | undefined, seed = 1) {
  return createCombatWorld({ seed, idPrefix: 'w', ...(walkable ? { walkable } : {}) });
}

function groundedClearance(w: ReturnType<typeof worldOn>, walkable: Walkable): number {
  let min = Infinity;
  for (const v of getEntities(w)) {
    if (v.movement.mode !== 'ground') continue;
    min = Math.min(min, walkable.distanceToEdge(v.movement.x, v.movement.z));
  }
  return min;
}

describe('walkable area', () => {
  it('changes nothing when every position is deep inside', () => {
    const trace = (walkable: Walkable | undefined) => {
      const w = worldOn(walkable, 9);
      const p = spawnPlayer(w, { id: 'hero', x: 0, z: 0 });
      for (let i = 0; i < 6; i++) spawnEnemy(w, 'inkling', i * 2 - 5, 7);
      spawnEnemy(w, 'stoneGolem', 0, -6);
      const out: string[] = [];
      for (let t = 0; t < 300; t++) {
        const press = (['attack', undefined, 'skill1', 'dodge', 'skill2'] as const)[t % 5];
        const ev = stepCombat(w, new Map([[p, input({ move: [Math.sin(t / 15), 1], press })]]));
        out.push(JSON.stringify(ev), JSON.stringify([...getEntities(w)]));
      }
      return out;
    };
    expect(trace({ distanceToEdge: () => 1e6 })).toEqual(trace(undefined));
  });

  it('without the option entities walk past where an edge would be', () => {
    const w = worldOn(undefined);
    const p = spawnPlayer(w, { x: 8, z: 0 });
    run(w, 60, () => ({ [p]: input({ move: [1, 0] }) }));
    expect(getEntity(w, p)!.movement.x).toBeGreaterThan(15);
  });

  it('walking diagonally into the edge slides along it instead of stopping', () => {
    const walkable = halfPlane(10);
    const w = worldOn(walkable);
    const p = spawnPlayer(w, { x: 8, z: 0 });
    run(w, 60, () => {
      expect(groundedClearance(w, walkable)).toBeGreaterThanOrEqual(MARGIN - TOLERANCE);
      return { [p]: input({ move: [1, 1] }) };
    });
    const m = getEntity(w, p)!.movement;
    expect(m.x).toBeLessThanOrEqual(10 - MARGIN + TOLERANCE);
    expect(m.x).toBeGreaterThan(10 - MARGIN - 0.05);
    expect(m.z).toBeGreaterThan(6);
    expect(m.vx).toBeLessThanOrEqual(1e-9);
    expect(getEntity(w, p)!.action).toBe('move');
  });

  it('stops a dash and a dodge at the edge', () => {
    const walkable = disc(10);
    for (const press of ['skill1', 'dodge'] as const) {
      const w = worldOn(walkable);
      const p = spawnPlayer(w, { x: 7, z: 0 });
      run(w, 25, (t) => {
        expect(groundedClearance(w, walkable)).toBeGreaterThanOrEqual(MARGIN - TOLERANCE);
        return t === 0 ? { [p]: input({ press, aim: [1, 0], move: [1, 0] }) } : {};
      });
      expect(getEntity(w, p)!.movement.x).toBeCloseTo(10 - MARGIN, 2);
    }
  });

  it('knockback slides corpses and staggered enemies along the edge, never off it', () => {
    const walkable = disc(10);
    const w = worldOn(walkable);
    const p = spawnPlayer(w, { x: 6, z: 0 });
    const ids: EntityId[] = [];
    for (let i = 0; i < 6; i++) ids.push(spawnEnemy(w, 'inkling', 8.5, -2.5 + i));
    ids.forEach((id, i) => (actorOf(w, id).hp = i % 2 === 0 ? 1e6 : 1));
    run(
      w,
      40,
      (t) => {
        expect(groundedClearance(w, walkable)).toBeGreaterThanOrEqual(MARGIN - TOLERANCE);
        return t === 0 ? { [p]: input({ press: 'skill2' }) } : {};
      },
      ids,
    );
    const pushed = ids.map((id) => getEntity(w, id)?.movement).filter((m) => m !== undefined);
    expect(pushed.some((m) => Math.hypot(m.x, m.z) > 9.4)).toBe(true);
  });

  it('enemy AI and a fighting player stay inside an irregular rim', () => {
    const w = worldOn(wobblyDisc, 4);
    const p = spawnPlayer(w, { x: 9, z: 0 });
    actorOf(w, p).hp = 1e9;
    for (let i = 0; i < 20; i++) {
      const a = i * 2.4;
      spawnEnemy(w, i % 10 === 0 ? 'stoneGolem' : 'inkling', Math.cos(a) * 8, Math.sin(a) * 8);
    }
    const buttons = ['attack', undefined, 'skill1', 'dodge', 'skill2', undefined] as const;
    for (let t = 0; t < 600; t++) {
      const inp: CombatInput = input({
        move: [Math.cos(t / 40), Math.sin(t / 40)],
        aim: [Math.cos(t / 40), Math.sin(t / 40)],
        press: buttons[t % buttons.length],
      });
      stepCombat(w, new Map([[p, inp]]));
      expect(groundedClearance(w, wobblyDisc)).toBeGreaterThanOrEqual(MARGIN - TOLERANCE);
    }
  });

  it('settles cleanly into a concave corner', () => {
    const w = worldOn(corner);
    const p = spawnPlayer(w, { x: 5, z: 5 });
    run(w, 90, () => ({ [p]: input({ move: [1, 1] }) }));
    const m = getEntity(w, p)!.movement;
    expect(corner.distanceToEdge(m.x, m.z)).toBeGreaterThanOrEqual(MARGIN - TOLERANCE);
    expect(m.x).toBeGreaterThan(9.4);
    expect(m.z).toBeGreaterThan(9.4);
    expect(Number.isFinite(m.vx) && Number.isFinite(m.vz)).toBe(true);
  });

  it('does not clamp airborne entities, and pulls them back in once grounded', () => {
    const walkable = halfPlane(10);
    const w = worldOn(walkable);
    const p = spawnPlayer(w, { x: 8, z: 0 });
    run(w, 1, () => ({ [p]: input({ toggleFlight: true }) }));
    run(w, 60, () => ({ [p]: input({ move: [1, 0] }) }));
    expect(getEntity(w, p)!.movement.mode).toBe('flight');
    expect(getEntity(w, p)!.movement.x).toBeGreaterThan(15);
    run(w, 1, () => ({ [p]: input({ toggleFlight: true }) }));
    run(w, 60);
    expect(getEntity(w, p)!.movement.mode).toBe('ground');
    expect(walkable.distanceToEdge(getEntity(w, p)!.movement.x, 0)).toBeGreaterThanOrEqual(
      MARGIN - TOLERANCE,
    );
  });
});
