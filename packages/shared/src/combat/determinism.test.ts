import { describe, expect, it } from 'vitest';
import { createRng, rngNext } from './rng';
import { actorOf, input, ofType } from './test-helpers';
import type { CombatButton, CombatEvent, CombatInput, EntityId } from './types';
import {
  createCombatWorld,
  getEntities,
  getEntity,
  sanitizeCombatInput,
  spawnEnemy,
  spawnPlayer,
  stepCombat,
} from './world';

function scriptedBattle(seed: number, ticks = 600) {
  const w = createCombatWorld({ seed, idPrefix: 'zone1' });
  const hero = spawnPlayer(w, { id: 'hero', x: 0, z: 0 });
  actorOf(w, hero).hp = 1e5;
  for (let i = 0; i < 15; i++)
    spawnEnemy(w, 'inkling', ((i % 5) - 2) * 3, 6 + Math.floor(i / 5) * 2);
  spawnEnemy(w, 'stoneGolem', 0, -8);

  const script = createRng(999);
  const buttons: (CombatButton | undefined)[] = ['attack', 'attack', 'skill1', 'skill2', 'dodge'];
  const trace: string[] = [];
  const all: CombatEvent[] = [];
  for (let t = 0; t < ticks; t++) {
    const r = rngNext(script);
    const press = r < 0.3 ? buttons[Math.floor(rngNext(script) * buttons.length)] : undefined;
    const move: [number, number] = [rngNext(script) * 2 - 1, rngNext(script) * 2 - 1];
    const aim: [number, number] =
      rngNext(script) < 0.5 ? [0, 0] : [rngNext(script) * 2 - 1, rngNext(script) * 2 - 1];
    const events = stepCombat(w, new Map([[hero, input({ move, aim, press })]]));
    all.push(...events);
    trace.push(JSON.stringify(events), JSON.stringify([...getEntities(w)]));
  }
  const internals = JSON.stringify(
    { rng: w.rng, tick: w.tick, actors: [...w.actors.values()] },
    (_k, v: unknown) => (v instanceof Set ? [...(v as Set<unknown>)] : v),
  );
  return { trace, internals, events: all };
}

describe('determinism', () => {
  it('same seed + same inputs for 600 ticks ⇒ identical state and events', () => {
    const a = scriptedBattle(42);
    const b = scriptedBattle(42);
    expect(b.trace).toEqual(a.trace);
    expect(b.internals).toBe(a.internals);

    const types = new Set(a.events.map((e) => e.type));
    for (const t of ['hit', 'skillStart', 'thunderMark', 'death', 'telegraph'] as const) {
      expect(types).toContain(t);
    }
  });

  it('a different seed changes the rolls', () => {
    const a = scriptedBattle(42, 200);
    const b = scriptedBattle(43, 200);
    const damages = (e: CombatEvent[]) => ofType(e, 'hit').map((h) => h.damage);
    expect(damages(b.events)).not.toEqual(damages(a.events));
  });
});

describe('untrusted input', () => {
  const garbage: unknown[] = [
    undefined,
    null,
    42,
    'attack',
    {},
    { move: null, aimX: NaN, aimZ: Infinity, pressed: null },
    {
      move: { moveX: NaN, moveZ: -Infinity, toggleFlight: 'yes' },
      aimX: 'left',
      aimZ: {},
      pressed: { attack: 1, skill1: 'true', skill2: {}, jump: true, ultimate: true },
    },
    { move: { moveX: '1', moveZ: [1] }, aimX: -Infinity, aimZ: NaN, pressed: ['attack'] },
  ];

  it('sanitizes garbage into a harmless input', () => {
    for (const g of garbage) {
      const s = sanitizeCombatInput(g);
      expect(s).toEqual({
        move: { moveX: 0, moveZ: 0, toggleFlight: false },
        aimX: 0,
        aimZ: 0,
        pressed: {},
      });
    }
  });

  it('clamps huge finite values to unit vectors', () => {
    const s = sanitizeCombatInput({
      move: { moveX: 1e308, moveZ: 1e308, toggleFlight: true },
      aimX: 1e308,
      aimZ: -1e308,
      pressed: { dodge: true, attack: false },
    });
    expect(Math.hypot(s.move.moveX, s.move.moveZ)).toBeCloseTo(1, 12);
    expect(Math.hypot(s.aimX, s.aimZ)).toBeCloseTo(1, 12);
    expect(s.move.toggleFlight).toBe(true);
    expect(s.pressed).toEqual({ dodge: true });
  });

  it('garbage fed to stepCombat never throws, acts, or produces non-finite state', () => {
    const w = createCombatWorld({ seed: 1, idPrefix: 'g' });
    const p = spawnPlayer(w, { x: NaN, z: Infinity });
    const g = spawnEnemy(w, 'inkling', 0, 3);
    const all: CombatEvent[] = [];
    for (let t = 0; t < 120; t++) {
      const inputs = new Map<EntityId, CombatInput>([
        [p, garbage[t % garbage.length] as CombatInput],
        [g, garbage[(t + 3) % garbage.length] as CombatInput],
        ['nobody', input({ press: 'attack' })],
      ]);
      all.push(...stepCombat(w, inputs));
    }
    expect(ofType(all, 'skillStart')).toHaveLength(0);
    for (const v of [getEntity(w, p)!, getEntity(w, g)!]) {
      const m = v.movement;
      for (const n of [m.x, m.z, m.vx, m.vz, m.facing, v.hp, v.actionTime]) {
        expect(Number.isFinite(n)).toBe(true);
      }
      expect([m.x, m.z]).toEqual([0, v.id === p ? 0 : 3]);
    }
  });
});
