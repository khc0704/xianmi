import { describe, expect, it } from 'vitest';
import { createRng, rngNext } from './rng';
import { COMBAT } from './stats';
import { IDLE, actorOf, input, ofType } from './test-helpers';
import type { CombatButton, CombatEvent, CombatInput, CombatWorldOptions, EntityId } from './types';
import {
  areHostile,
  createCombatWorld,
  getEntities,
  getEntity,
  spawnEnemy,
  spawnPlayer,
  stepCombat,
  type CombatWorld,
} from './world';

type Pvp = CombatWorldOptions['pvp'];

function roster(pvp: Pvp) {
  const w = createCombatWorld({ seed: 1, idPrefix: 'pvp', ...(pvp ? { pvp } : {}) });
  spawnPlayer(w, { id: 'red1', x: 0, z: 0, faction: 'red' });
  spawnPlayer(w, { id: 'red2', x: 1, z: 0, faction: 'red' });
  spawnPlayer(w, { id: 'blue', x: 2, z: 0, faction: 'blue' });
  spawnPlayer(w, { id: 'loner', x: 3, z: 0 });
  spawnEnemy(w, 'inkling', 4, 0);
  spawnEnemy(w, 'stoneGolem', 5, 0);
  return w;
}

function hostilityMatrix(w: CombatWorld): string[] {
  const views = [...getEntities(w)];
  return views.map((a) => views.map((b) => (areHostile(w, a, b) ? 'X' : '.')).join(''));
}

describe('hostility', () => {
  it('PvE: players are never hostile to each other', () => {
    const w = roster(undefined);
    expect(hostilityMatrix(w)).toEqual([
      '....XX',
      '....XX',
      '....XX',
      '....XX',
      'XXXX..',
      'XXXX..',
    ]);
  });

  it('duel: every other player is hostile, factions ignored', () => {
    const w = roster({ mode: 'duel' });
    expect(hostilityMatrix(w)).toEqual([
      '.XXXXX',
      'X.XXXX',
      'XX.XXX',
      'XXX.XX',
      'XXXX..',
      'XXXX..',
    ]);
  });

  it('teams: different factions are hostile; a player without a faction is hostile to all', () => {
    const w = roster({ mode: 'teams' });
    expect(hostilityMatrix(w)).toEqual([
      '..XXXX',
      '..XXXX',
      'XX.XXX',
      'XXX.XX',
      'XXXX..',
      'XXXX..',
    ]);
  });

  it('exposes the faction on the view', () => {
    const w = roster({ mode: 'teams' });
    expect(getEntity(w, 'red1')!.faction).toBe('red');
    expect('faction' in getEntity(w, 'loner')!).toBe(false);
  });

  it('天雷引 hits exactly the hostile entities in range', () => {
    const hitsBy = (pvp: Pvp) => {
      const w = roster(pvp);
      const ev = stepUntil(w, 12, (t) => ({
        red1: input({ press: t === 0 ? 'skill2' : undefined }),
      }));
      return ofType(ev, 'hit')
        .map((h) => h.target)
        .sort();
    };
    expect(hitsBy(undefined)).toEqual(['pvp:1', 'pvp:2']);
    expect(hitsBy({ mode: 'teams' })).toEqual(['blue', 'loner', 'pvp:1', 'pvp:2']);
    expect(hitsBy({ mode: 'duel' })).toEqual(['blue', 'loner', 'pvp:1', 'pvp:2', 'red2']);
  });

  it('auto-aim skips allies and picks the nearest hostile player', () => {
    const w = createCombatWorld({ seed: 1, idPrefix: 'aim', pvp: { mode: 'teams' } });
    spawnPlayer(w, { id: 'me', x: 0, z: 0, faction: 'red' });
    spawnPlayer(w, { id: 'ally', x: 0, z: 2, faction: 'red' });
    spawnPlayer(w, { id: 'foe', x: 1, z: 4, faction: 'blue' });
    const ev = stepCombat(w, new Map([['me', input({ press: 'skill1' })]]));
    expect(ofType(ev, 'skillStart')[0]!.facing).toBeCloseTo(Math.atan2(1, 4), 12);
  });
});

function stepUntil(
  w: CombatWorld,
  ticks: number,
  script: (tick: number) => Record<EntityId, CombatInput>,
): CombatEvent[] {
  const all: CombatEvent[] = [];
  for (let i = 0; i < ticks; i++) {
    const inputs = new Map<EntityId, CombatInput>();
    for (const v of getEntities(w)) if (v.team === 'enemy') inputs.set(v.id, IDLE);
    for (const [id, inp] of Object.entries(script(w.tick))) inputs.set(id, inp);
    all.push(...stepCombat(w, inputs));
  }
  return all;
}

describe('PvP tuning', () => {
  it('scales player-vs-player damage, including 雷爆', () => {
    const w = createCombatWorld({ seed: 3, idPrefix: 'dmg', pvp: { mode: 'duel' } });
    spawnPlayer(w, { id: 'a', x: 0, z: 0 });
    spawnPlayer(w, { id: 'b', x: 0, z: 3 });
    actorOf(w, 'b').thunderMarks = 2;
    actorOf(w, 'b').thunderMarksExpireTick = 1000;
    const ev = stepUntil(w, 12, (t) => ({
      a: input({ press: t === 0 ? 'skill1' : undefined, aim: [0, 1] }),
    }));
    const hit = ofType(ev, 'hit')[0]!;
    const burst = ofType(ev, 'thunderBurst')[0]!;
    const scale = COMBAT.pvpDamageScale;
    expect(hit.damage).toBeGreaterThanOrEqual(Math.round(100 * 2.2 * 0.95 * scale));
    expect(hit.damage).toBeLessThanOrEqual(Math.round(100 * 2.2 * 1.05 * 1.5 * scale));
    expect(burst.damage).toBeGreaterThanOrEqual(Math.round(100 * 0.8 * 3 * 0.95 * scale));
    expect(burst.damage).toBeLessThanOrEqual(Math.round(100 * 0.8 * 3 * 1.05 * scale));
  });

  it('diminishes repeated stuns: full, half, quarter, then immune; resets after the window', () => {
    const w = createCombatWorld({ seed: 1, idPrefix: 'dr', pvp: { mode: 'teams' } });
    const casters = ['c1', 'c2', 'c3', 'c4', 'c5'];
    for (const id of casters) spawnPlayer(w, { id, x: 0, z: 0, faction: 'red' });
    spawnPlayer(w, { id: 'target', x: 0, z: 3, faction: 'blue' });
    actorOf(w, 'target').hp = 1e6;

    const castAt = [0, 60, 120, 180, 129 + 9 + COMBAT.pvpStunDiminishWindowTicks];
    const outcomes: string[] = [];
    for (let round = 0; round < castAt.length; round++) {
      const start = castAt[round]!;
      stepUntil(w, start - w.tick, () => ({}));
      const target = actorOf(w, 'target');
      target.thunderMarks = 3;
      target.thunderMarksExpireTick = start + 100;
      target.movement = { ...target.movement, x: 0, z: 3 };
      const ev = stepUntil(w, 10, (t) => ({
        [casters[round]!]: input({ press: t === start ? 'skill2' : undefined }),
      }));
      const stun = ofType(ev, 'stun')[0];
      outcomes.push(
        stun ? `stun ${Math.round(stun.duration * 30)}` : getEntity(w, 'target')!.action,
      );
    }
    expect(outcomes).toEqual(['stun 30', 'stun 15', 'stun 8', 'hitstun', 'stun 30']);
  });

  it('does not diminish stuns on enemies, or outside PvP', () => {
    const stuns = (pvp: Pvp, kind: 'player' | 'inkling') => {
      const w = createCombatWorld({ seed: 1, idPrefix: 'x', ...(pvp ? { pvp } : {}) });
      const casters = ['c1', 'c2', 'c3', 'c4'];
      for (const id of casters) spawnPlayer(w, { id, x: 0, z: 0, faction: 'red' });
      const target =
        kind === 'player'
          ? spawnPlayer(w, { id: 't', x: 0, z: 3, faction: 'blue' })
          : spawnEnemy(w, 'inkling', 0, 3);
      actorOf(w, target).hp = 1e6;
      const durations: number[] = [];
      for (let round = 0; round < casters.length; round++) {
        const a = actorOf(w, target);
        a.thunderMarks = 3;
        a.thunderMarksExpireTick = w.tick + 100;
        a.movement = { ...a.movement, x: 0, z: 3 };
        const start = w.tick;
        const ev = stepUntil(w, 60, (t) => ({
          [casters[round]!]: input({ press: t === start ? 'skill2' : undefined }),
          ...(kind === 'inkling' ? { [target]: IDLE } : {}),
        }));
        durations.push(...ofType(ev, 'stun').map((s) => Math.round(s.duration * 30)));
      }
      return durations;
    };
    expect(stuns({ mode: 'duel' }, 'inkling')).toEqual([30, 30, 30, 30]);
    expect(stuns(undefined, 'inkling')).toEqual([30, 30, 30, 30]);
    expect(stuns({ mode: 'teams' }, 'player')).toEqual([30, 15, 8]);
  });
});

describe('PvP determinism', () => {
  function teamBattle(seed: number) {
    const w = createCombatWorld({ seed, idPrefix: 'arena', pvp: { mode: 'teams' } });
    const players = ['r1', 'r2', 'b1', 'b2'];
    players.forEach((id, i) =>
      spawnPlayer(w, { id, x: (i % 2) * 3, z: i < 2 ? -3 : 3, faction: i < 2 ? 'red' : 'blue' }),
    );
    for (let i = 0; i < 6; i++) spawnEnemy(w, 'inkling', i * 2 - 5, 9);
    const script = createRng(77);
    const buttons: (CombatButton | undefined)[] = ['attack', 'attack', 'skill1', 'skill2', 'dodge'];
    const trace: string[] = [];
    const events: CombatEvent[] = [];
    for (let t = 0; t < 600; t++) {
      const inputs = new Map<EntityId, CombatInput>();
      for (const id of players) {
        const press = rngNext(script) < 0.25 ? buttons[Math.floor(rngNext(script) * 5)] : undefined;
        inputs.set(
          id,
          input({
            move: [rngNext(script) * 2 - 1, rngNext(script) * 2 - 1],
            aim:
              rngNext(script) < 0.5 ? [0, 0] : [rngNext(script) * 2 - 1, rngNext(script) * 2 - 1],
            press,
            viewTick: t - Math.floor(rngNext(script) * 16),
          }),
        );
      }
      const ev = stepCombat(w, inputs);
      events.push(...ev);
      trace.push(JSON.stringify(ev), JSON.stringify([...getEntities(w)]));
    }
    const internals = JSON.stringify(
      { rng: w.rng, actors: [...w.actors.values()] },
      (_k, v: unknown) =>
        v instanceof Set
          ? [...(v as Set<unknown>)]
          : ArrayBuffer.isView(v)
            ? Array.from(v as Float64Array)
            : v,
    );
    return { trace, internals, events };
  }

  it('same seed + inputs (with viewTick) ⇒ identical PvP battles', () => {
    const a = teamBattle(5);
    const b = teamBattle(5);
    expect(b.trace).toEqual(a.trace);
    expect(b.internals).toBe(a.internals);
    const pvpHits = ofType(a.events, 'hit').filter(
      (h) => h.attacker.length === 2 && h.target.length === 2,
    );
    expect(pvpHits.length).toBeGreaterThan(5);
  });
});
