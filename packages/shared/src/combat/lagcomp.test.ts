import { describe, expect, it } from 'vitest';
import { rewindTickFor } from './hits';
import { COMBAT } from './stats';
import { IDLE, actorOf, input, ofType, run } from './test-helpers';
import type { CombatEvent, CombatInput } from './types';
import { createCombatWorld, getEntities, spawnEnemy, spawnPlayer, stepCombat } from './world';

const ATTACK_TICK = 10;
const FIRST_ACTIVE_TICK = ATTACK_TICK + 4;

function fleeingInkling(
  viewTickAt: (tick: number) => number | undefined,
  attackTick = ATTACK_TICK,
) {
  const w = createCombatWorld({ seed: 1, idPrefix: 'lag' });
  const hero = spawnPlayer(w, { x: 0, z: 0 });
  const ink = spawnEnemy(w, 'inkling', 0, 2);
  actorOf(w, ink).hp = 1e6;
  const events = run(w, attackTick + 8, (t) => {
    const viewTick = viewTickAt(t);
    return {
      [hero]: input({
        aim: [0, 1],
        press: t === attackTick ? 'attack' : undefined,
        ...(viewTick !== undefined ? { viewTick } : {}),
      }),
      [ink]: t >= 5 ? input({ move: [0, 1] }) : IDLE,
    };
  });
  return { w, hero, ink, events };
}

describe('lag compensation', () => {
  it('hits a target that was in range at viewTick but has moved out since', () => {
    const live = fleeingInkling(() => undefined);
    expect(ofType(live.events, 'hit')).toHaveLength(0);

    const compensated = fleeingInkling(() => 4);
    const hits = ofType(compensated.events, 'hit');
    expect(hits).toHaveLength(1);
    expect(hits[0]).toMatchObject({ tick: FIRST_ACTIVE_TICK, target: compensated.ink });
  });

  it('applies the hit to the target where it is now', () => {
    const { events, ink, w } = fleeingInkling(() => 4);
    const hit = ofType(events, 'hit')[0]!;
    const now = [...getEntities(w)].find((v) => v.id === ink)!.movement;
    expect(hit.z).toBeGreaterThan(3);
    expect(now.z).toBeGreaterThan(hit.z);
  });

  it('clamps the rewind to maxRewindTicks', () => {
    const a = actorOf(fleeingInkling(() => undefined).w, 'lag:1');
    a.intent.viewTick = -1000;
    expect(rewindTickFor(a, 50)).toBe(50 - COMBAT.maxRewindTicks);
    a.intent.viewTick = 49;
    expect(rewindTickFor(a, 50)).toBe(49);
    a.intent.viewTick = 1e9;
    expect(rewindTickFor(a, 50)).toBe(50);
    a.intent.viewTick = undefined;
    expect(rewindTickFor(a, 50)).toBe(50);

    const late = 26;
    const ancient = fleeingInkling(() => 0, late);
    const atCap = fleeingInkling((t) => t - COMBAT.maxRewindTicks, late);
    expect(ofType(ancient.events, 'hit')).toHaveLength(0);
    expect(JSON.stringify(ancient.events)).toBe(JSON.stringify(atCap.events));
  });

  it('a viewTick at or after the current tick is identical to no viewTick', () => {
    const none = fleeingInkling(() => undefined);
    const current = fleeingInkling((t) => t);
    const future = fleeingInkling((t) => t + 100);
    expect(JSON.stringify(current.events)).toBe(JSON.stringify(none.events));
    expect(JSON.stringify(future.events)).toBe(JSON.stringify(none.events));
  });
});

describe('lag compensation and invulnerability', () => {
  function duel(opts: {
    targetStart: [number, number];
    dodgeTick: number;
    viewTick: number | undefined;
  }): CombatEvent[] {
    const w = createCombatWorld({ seed: 1, idPrefix: 'duel', pvp: { mode: 'duel' } });
    const a = spawnPlayer(w, { id: 'a', x: 0, z: 0 });
    const b = spawnPlayer(w, { id: 'b', x: opts.targetStart[0], z: opts.targetStart[1] });
    actorOf(w, b).hp = 1e6;
    const all: CombatEvent[] = [];
    for (let t = 0; t <= FIRST_ACTIVE_TICK + 2; t++) {
      const inputs = new Map<string, CombatInput>([
        [
          a,
          input({
            aim: [0, 1],
            press: t === ATTACK_TICK ? 'attack' : undefined,
            ...(opts.viewTick !== undefined ? { viewTick: opts.viewTick } : {}),
          }),
        ],
        [b, t === opts.dodgeTick ? input({ press: 'dodge', move: [1, 0] }) : IDLE],
      ]);
      all.push(...stepCombat(w, inputs));
    }
    return all;
  }

  it('evades when the target was invulnerable at viewTick, even though it is hittable now', () => {
    const now = duel({ targetStart: [-2, 1.5], dodgeTick: 2, viewTick: undefined });
    expect(ofType(now, 'hit').map((h) => h.target)).toEqual(['b']);

    const rewound = duel({ targetStart: [-2, 1.5], dodgeTick: 2, viewTick: 5 });
    expect(ofType(rewound, 'hit')).toHaveLength(0);
    expect(ofType(rewound, 'evade')).toEqual([
      { type: 'evade', tick: FIRST_ACTIVE_TICK, target: 'b', attacker: 'a' },
    ]);
  });

  it('hits when the target was vulnerable at viewTick, even though it is dodging now', () => {
    const now = duel({ targetStart: [0, 2], dodgeTick: 12, viewTick: undefined });
    expect(ofType(now, 'evade')).toHaveLength(1);
    expect(ofType(now, 'hit')).toHaveLength(0);

    const rewound = duel({ targetStart: [0, 2], dodgeTick: 12, viewTick: 10 });
    expect(ofType(rewound, 'hit').map((h) => h.target)).toEqual(['b']);
    expect(ofType(rewound, 'evade')).toHaveLength(0);
  });
});
