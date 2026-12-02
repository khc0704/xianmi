import { describe, expect, it } from 'vitest';
import { groundShapeHitsCircle } from './geometry';
import { SKILLS } from './skills';
import { COMBAT, ENTITY_STATS } from './stats';
import { IDLE, actorOf, input, newWorld, ofType, run } from './test-helpers';
import type { CombatEvent } from './types';
import { getActiveHitShapes, getEntity, spawnEnemy, spawnPlayer, stepCombat } from './world';

const starts = (events: readonly CombatEvent[], caster: string) =>
  ofType(events, 'skillStart')
    .filter((e) => e.caster === caster)
    .map((e) => [e.tick, e.skillId] as const);

describe('skill data', () => {
  it('has consistent phases, hitboxes and windows', () => {
    for (const s of Object.values(SKILLS)) {
      expect(s.activeFromTick).toBeLessThanOrEqual(s.recoveryFromTick);
      expect(s.recoveryFromTick).toBeLessThanOrEqual(s.durationTicks);
      expect(s.cancelFromTick).toBeLessThanOrEqual(s.durationTicks);
      expect(s.moveCancelFromTick).toBeGreaterThanOrEqual(s.cancelFromTick);
      for (const hb of s.hitboxes) {
        expect(hb.fromTick).toBeGreaterThanOrEqual(s.activeFromTick);
        expect(hb.toTick).toBeLessThanOrEqual(s.recoveryFromTick);
      }
      for (const m of s.rootMotion) {
        expect(m.distance / (m.toTick - m.fromTick)).toBeLessThanOrEqual(
          COMBAT.maxRootMotionSpeed / COMBAT.tickRate,
        );
      }
    }
  });

  it('gives every enemy attack a readable windup and golem attacks a ≥ 0.6 s telegraph', () => {
    for (const kind of ['inkling', 'stoneGolem'] as const) {
      for (const id of Object.values(ENTITY_STATS[kind].kit)) {
        const s = SKILLS[id!]!;
        expect(s.activeFromTick).toBeGreaterThanOrEqual(12);
        expect(s.telegraph).toBeDefined();
        if (kind === 'stoneGolem') expect(s.activeFromTick / 30).toBeGreaterThanOrEqual(0.6);
      }
    }
  });
});

describe('basic combo and input buffer', () => {
  it('chains 斬 → 斬 → 突刺 at the cancel window, then restarts', () => {
    const w = newWorld();
    const p = spawnPlayer(w, { x: 0, z: 0 });
    const presses = new Set([0, 5, 13, 40]);
    const events = run(w, 70, (t) => (presses.has(t) ? { [p]: input({ press: 'attack' }) } : {}));
    expect(starts(events, p)).toEqual([
      [0, 'sword.basic1'],
      [8, 'sword.basic2'],
      [16, 'sword.basic3'],
      [40, 'sword.basic1'],
    ]);
  });

  it('drops a press older than the buffer window', () => {
    const w = newWorld();
    const p = spawnPlayer(w, { x: 0, z: 0 });
    const events = run(w, 30, (t) =>
      t === 0 || t === 2 ? { [p]: input({ press: 'attack' }) } : {},
    );
    expect(starts(events, p)).toEqual([[0, 'sword.basic1']]);
  });

  it('continues the combo within the combo window after the swing ends, and resets after it', () => {
    const w = newWorld();
    const p = spawnPlayer(w, { x: 0, z: 0 });
    const presses = new Set([0, 20, 70]);
    const events = run(w, 100, (t) => (presses.has(t) ? { [p]: input({ press: 'attack' }) } : {}));
    expect(starts(events, p)).toEqual([
      [0, 'sword.basic1'],
      [20, 'sword.basic2'],
      [70, 'sword.basic1'],
    ]);
  });

  it('shows windup → active → recovery with actionTime in seconds', () => {
    const w = newWorld();
    const p = spawnPlayer(w, { x: 0, z: 0 });
    const phases: string[] = [];
    run(w, 17, (t) => {
      const v = getEntity(w, p)!;
      if (t > 0) phases.push(`${v.skillPhase}@${Math.round(v.actionTime * 30)}`);
      return t === 0 ? { [p]: input({ press: 'attack' }) } : {};
    });
    expect(phases[0]).toBe('windup@0');
    expect(phases[4]).toBe('active@4');
    expect(phases[6]).toBe('recovery@6');
    expect(getEntity(w, p)!.action).toBe('idle');
  });
});

describe('cancel windows', () => {
  it('a dodge pressed in the windup waits for the cancel window if still buffered', () => {
    const w = newWorld();
    const p = spawnPlayer(w, { x: 0, z: 0 });
    const presses: Record<number, ReturnType<typeof input>> = {
      0: input({ press: 'skill2' }),
      3: input({ press: 'dodge' }),
      18: input({ press: 'dodge', move: [1, 0] }),
    };
    const events = run(w, 40, (t) => (presses[t] ? { [p]: presses[t]! } : {}));
    expect(starts(events, p)).toEqual([
      [0, 'thunder.heavenCall'],
      [21, 'move.dodge'],
    ]);
  });

  it('movement cancels late recovery but not earlier', () => {
    const w = newWorld();
    const p = spawnPlayer(w, { x: 0, z: 0 });
    run(w, 1, () => ({ [p]: input({ press: 'attack' }) }));
    run(w, 10, () => ({ [p]: input({ move: [1, 0] }) }));
    expect(getEntity(w, p)!.action).toBe('cast');
    run(w, 2, () => ({ [p]: input({ move: [1, 0] }) }));
    expect(getEntity(w, p)!.action).toBe('move');
  });

  it('attack cancels the dodge tail into a new combo', () => {
    const w = newWorld();
    const p = spawnPlayer(w, { x: 0, z: 0 });
    const events = run(w, 12, (t) =>
      t === 0
        ? { [p]: input({ press: 'dodge' }) }
        : t === 6
          ? { [p]: input({ press: 'attack' }) }
          : {},
    );
    expect(starts(events, p)).toEqual([
      [0, 'move.dodge'],
      [8, 'sword.basic1'],
    ]);
  });
});

describe('cooldowns', () => {
  it('blocks re-use until ready, reports seconds remaining, and honours a buffered press', () => {
    const w = newWorld();
    const p = spawnPlayer(w, { x: 0, z: 0 });
    run(w, 1, () => ({ [p]: input({ press: 'skill1', aim: [1, 0] }) }));
    expect(getEntity(w, p)!.cooldowns!.skill1).toBeCloseTo(149 / 30, 9);
    expect(getEntity(w, p)!.cooldowns!.attack).toBe(0);
    const events = run(w, 160, (t) =>
      t === 60 || t === 147 ? { [p]: input({ press: 'skill1', aim: [1, 0] }) } : {},
    );
    expect(starts(events, p)).toEqual([[150, 'thunder.dashSlash']]);
    run(w, 200);
    expect(getEntity(w, p)!.cooldowns).toEqual({ attack: 0, skill1: 0, skill2: 0, dodge: 0 });
  });
});

describe('hits', () => {
  it('a hitbox instance hits each target once even while live on several ticks', () => {
    const w = newWorld();
    const p = spawnPlayer(w, { x: 0, z: 0 });
    const golems = [spawnEnemy(w, 'stoneGolem', 0, 2), spawnEnemy(w, 'stoneGolem', 3, 0)];
    const events = run(w, 34, (t) => (t === 0 ? { [p]: input({ press: 'skill2' }) } : {}), golems);
    const hits = ofType(events, 'hit');
    expect(hits.map((h) => h.target).sort()).toEqual([...golems].sort());
    expect(hits.every((h) => h.tick === 9 && h.weight === 'heavy' && h.element === 'thunder')).toBe(
      true,
    );
  });

  it('驚雷步 dashes 6 m and slashes every enemy on its path exactly once', () => {
    const w = newWorld();
    const p = spawnPlayer(w, { x: 0, z: 0 });
    const line = [1, 2, 3, 4, 5].map((z) => spawnEnemy(w, 'stoneGolem', 0.3, z * 1.1));
    const events = run(
      w,
      21,
      (t) => (t === 0 ? { [p]: input({ press: 'skill1', aim: [0, 1] }) } : {}),
      line,
    );
    expect(new Set(ofType(events, 'hit').map((h) => h.target))).toEqual(new Set(line));
    expect(ofType(events, 'hit')).toHaveLength(5);
    const open = newWorld();
    const q = spawnPlayer(open, { x: 0, z: 0 });
    run(open, 21, (t) => (t === 0 ? { [q]: input({ press: 'skill1', aim: [0, 1] }) } : {}));
    expect(getEntity(open, q)!.movement.z).toBeCloseTo(6, 9);
  });

  it('damage stays within attack × power × (1 ± variance) × crit', () => {
    const w = newWorld(7);
    const p = spawnPlayer(w, { x: 0, z: 0 });
    const g = spawnEnemy(w, 'stoneGolem', 0, 2);
    const damages: number[] = [];
    for (let i = 0; i < 40; i++) {
      actorOf(w, g).hp = 1e9;
      actorOf(w, g).poise = 300;
      actorOf(w, p).movement = { ...actorOf(w, p).movement, x: 0, z: 0 };
      run(w, 1, () => ({ [p]: input({ press: 'attack', aim: [0, 1] }) }), [g]);
      const ev = run(w, 30, () => ({}), [g]);
      for (const h of ofType(ev, 'hit')) {
        expect(h.skillId).toBe('sword.basic1');
        damages.push(h.damage);
      }
    }
    expect(damages).toHaveLength(40);
    expect(damages.some((d) => d > 105)).toBe(true);
    for (const d of damages) {
      expect(d).toBeGreaterThanOrEqual(Math.round(100 * 0.95));
      expect(d).toBeLessThanOrEqual(Math.round(100 * 1.05 * COMBAT.critMultiplier));
    }
  });
});

describe('knockback and stagger', () => {
  it('突刺 knocks an inkling forward by the reported distance over a few ticks and staggers it', () => {
    const w = newWorld();
    const p = spawnPlayer(w, { x: 0, z: 0 });
    const ink = spawnEnemy(w, 'inkling', 0.4, 2.5);
    actorOf(w, ink).hp = 1e6;
    actorOf(w, p).comboNextSkill = 'sword.basic3';
    actorOf(w, p).comboExpireTick = 100;
    const events = run(
      w,
      7,
      (t) => (t === 0 ? { [p]: input({ press: 'attack', aim: [0, 1] }) } : {}),
      [ink],
    );
    const hit = ofType(events, 'hit')[0]!;
    expect(hit).toMatchObject({ skillId: 'sword.basic3', weight: 'medium', element: 'thunder' });
    expect(hit.knockback).toBeCloseTo(1.6 * 1.2, 12);
    expect([hit.dirX, hit.dirZ]).toEqual([0, 1]);
    expect(getEntity(w, ink)!.action).toBe('hitstun');
    const before = getEntity(w, ink)!.movement;
    run(w, COMBAT.knockbackTicks, () => ({}), [ink]);
    const after = getEntity(w, ink)!.movement;
    const moved = Math.hypot(after.x - before.x, after.z - before.z);
    expect(moved).toBeCloseTo(hit.knockback, 9);
    run(w, 10, () => ({}), [ink]);
    expect(getEntity(w, ink)!.action).toBe('idle');
  });

  it('elites with poise and players hit by light attacks have super armour', () => {
    const w = newWorld();
    const p = spawnPlayer(w, { x: 0, z: 0 });
    const g = spawnEnemy(w, 'stoneGolem', 0, 2);
    const events = run(
      w,
      10,
      (t) => (t === 0 ? { [p]: input({ press: 'attack', aim: [0, 1] }) } : {}),
      [g],
    );
    expect(ofType(events, 'hit')[0]!.knockback).toBe(0);
    expect(getEntity(w, g)!.action).toBe('idle');

    const w2 = newWorld();
    const p2 = spawnPlayer(w2, { x: 0, z: 1.5 });
    const ink = spawnEnemy(w2, 'inkling', 0, 0);
    const ev2 = run(
      w2,
      20,
      (t) => (t === 0 ? { [ink]: input({ press: 'attack', aim: [0, 1] }) } : { [ink]: IDLE }),
      [p2],
    );
    const bite = ofType(ev2, 'hit')[0]!;
    expect(bite.target).toBe(p2);
    expect(bite.knockback).toBe(0);
    expect(getEntity(w2, p2)!.action).toBe('idle');
    expect(getEntity(w2, p2)!.hp).toBeLessThan(1000);
  });
});

describe('golem slam: telegraph, i-frames and evade', () => {
  const setup = () => {
    const w = newWorld();
    const p = spawnPlayer(w, { x: 0, z: 3 });
    const g = spawnEnemy(w, 'stoneGolem', 0, 0);
    actorOf(w, p).hp = 1e6;
    return { w, p, g };
  };

  it('telegraphs the exact ground shape and lands where it said', () => {
    const { w, p, g } = setup();
    const events = run(w, 40, (t) => ({
      [g]: t === 0 ? input({ press: 'skill1', aim: [0, 1] }) : IDLE,
      [p]: IDLE,
    }));
    const tg = ofType(events, 'telegraph')[0]!;
    expect(tg.duration).toBeCloseTo(0.9, 12);
    expect(tg.shape).toEqual({ kind: 'circle', x: 0, z: 2, radius: 2.8 });
    expect(groundShapeHitsCircle(tg.shape, 0, 3, ENTITY_STATS.cultivator.bodyRadius)).toBe(true);
    const hit = ofType(events, 'hit')[0]!;
    expect(hit).toMatchObject({ tick: 27, attacker: g, target: p, weight: 'heavy' });
    expect(getEntity(w, p)!.action).toBe('hitstun');
  });

  it('exposes the telegraph on the view only during the windup, counting down', () => {
    const { w, p, g } = setup();
    run(w, 1, () => ({ [g]: input({ press: 'skill1', aim: [0, 1] }), [p]: IDLE }));
    expect(getEntity(w, g)!.telegraph).toMatchObject({ remaining: 0.9, total: 0.9 });
    run(w, 20, () => ({ [g]: IDLE, [p]: IDLE }));
    expect(getEntity(w, g)!.telegraph!.remaining).toBeCloseTo(7 / 30, 12);
    expect(getEntity(w, g)!.skillPhase).toBe('windup');
    run(w, 7, () => ({ [g]: IDLE, [p]: IDLE }));
    expect(getEntity(w, g)!.telegraph).toBeUndefined();
    expect(getActiveHitShapes(w)).toHaveLength(1);
  });

  it('a well-timed dodge evades instead of getting hit', () => {
    const { w, p, g } = setup();
    const events = run(w, 40, (t) => ({
      [g]: t === 0 ? input({ press: 'skill1', aim: [0, 1] }) : IDLE,
      [p]: t === 24 ? input({ press: 'dodge', move: [0, -1] }) : IDLE,
    }));
    expect(ofType(events, 'hit')).toHaveLength(0);
    expect(ofType(events, 'evade')).toEqual([{ type: 'evade', tick: 27, target: p, attacker: g }]);
    expect(getEntity(w, p)!.hp).toBe(1e6);
  });

  it('a dodge without movement input rolls 4 m forward, invulnerable on its first 7 ticks', () => {
    const w = newWorld();
    const p = spawnPlayer(w, { x: 0, z: 0 });
    const flags: boolean[] = [];
    for (let t = 0; t < 12; t++) {
      stepCombat(w, new Map([[p, t === 0 ? input({ press: 'dodge' }) : IDLE]]));
      flags.push(getEntity(w, p)!.invulnerable);
    }
    expect(flags).toEqual([...Array(7).fill(true), ...Array(5).fill(false)]);
    expect(getEntity(w, p)!.movement.z).toBeCloseTo(4, 9);
  });
});

describe('雷印 / 雷爆', () => {
  it('突刺 and 驚雷步 add marks; marks decay after the duration', () => {
    const w = newWorld();
    const p = spawnPlayer(w, { x: 0, z: 0 });
    const g = spawnEnemy(w, 'stoneGolem', 0, 2.5);
    const presses = new Set([0, 8, 16]);
    const ev = run(
      w,
      30,
      (t) => (presses.has(t) ? { [p]: input({ press: 'attack', aim: [0, 1] }) } : {}),
      [g],
    );
    expect(ofType(ev, 'thunderMark')).toEqual([
      { type: 'thunderMark', tick: 22, target: g, stacks: 1 },
    ]);
    expect(getEntity(w, g)!.thunderMarks).toBe(1);
    const decay = run(w, COMBAT.thunderMarkDurationTicks, () => ({}), [g]);
    expect(ofType(decay, 'thunderMark')).toEqual([
      { type: 'thunderMark', tick: 22 + COMBAT.thunderMarkDurationTicks, target: g, stacks: 0 },
    ]);
    expect(getEntity(w, g)!.thunderMarks).toBe(0);
  });

  it('the third mark bursts: bonus damage, stun, marks cleared', () => {
    const w = newWorld();
    const p = spawnPlayer(w, { x: 0, z: 0 });
    const ink = spawnEnemy(w, 'inkling', 0, 3);
    const a = actorOf(w, ink);
    a.hp = 1e6;
    a.thunderMarks = 2;
    a.thunderMarksExpireTick = 1000;
    const ev = run(
      w,
      14,
      (t) => (t === 0 ? { [p]: input({ press: 'skill1', aim: [0, 1] }) } : {}),
      [ink],
    );
    const types = ev
      .filter((e) => e.type !== 'spawn' && e.type !== 'skillStart')
      .map((e) => e.type);
    expect(types).toEqual(['hit', 'thunderMark', 'thunderBurst', 'thunderMark', 'stun']);
    expect(ofType(ev, 'hit')[0]!.weight).toBe('burst');
    expect(ofType(ev, 'thunderMark').map((e) => e.stacks)).toEqual([3, 0]);
    const burst = ofType(ev, 'thunderBurst')[0]!;
    expect(burst.damage).toBeGreaterThanOrEqual(Math.round(100 * 0.8 * 3 * 0.95));
    expect(burst.damage).toBeLessThanOrEqual(Math.round(100 * 0.8 * 3 * 1.05));
    expect(ofType(ev, 'stun')[0]!.duration).toBeCloseTo(1, 12);
    expect(getEntity(w, ink)!.action).toBe('stunned');
    expect(getEntity(w, ink)!.thunderMarks).toBe(0);
    const stunTick = ofType(ev, 'stun')[0]!.tick;
    run(w, stunTick + 30 - (w.tick - 1), () => ({}), [ink]);
    expect(getEntity(w, ink)!.action).toBe('stunned');
    run(w, 1, () => ({}), [ink]);
    expect(getEntity(w, ink)!.action).toBe('idle');
  });

  it('天雷引 detonates any marks with damage scaled by stacks; no marks, no burst', () => {
    const burstFor = (stacks: number) => {
      const w = newWorld(3);
      const p = spawnPlayer(w, { x: 0, z: 0 });
      const g = spawnEnemy(w, 'stoneGolem', 0, 3);
      actorOf(w, g).thunderMarks = stacks;
      actorOf(w, g).thunderMarksExpireTick = 1000;
      const ev = run(w, 12, (t) => (t === 0 ? { [p]: input({ press: 'skill2' }) } : {}), [g]);
      return { ev, g: getEntity(w, g)! };
    };
    expect(ofType(burstFor(0).ev, 'thunderBurst')).toHaveLength(0);
    const one = burstFor(1);
    const two = burstFor(2);
    const d1 = ofType(one.ev, 'thunderBurst')[0]!.damage;
    const d2 = ofType(two.ev, 'thunderBurst')[0]!.damage;
    expect(d2 / d1).toBeGreaterThan(1.8);
    expect(d2 / d1).toBeLessThan(2.2);
    expect(ofType(one.ev, 'stun')[0]!.duration).toBeCloseTo(Math.round(18 * 0.6) / 30, 12);
    expect(one.g.action).toBe('stunned');
    expect(one.g.thunderMarks).toBe(0);
  });
});

describe('poise', () => {
  it('breaking poise knocks the elite down; it gets up with full poise', () => {
    const w = newWorld();
    const p = spawnPlayer(w, { x: 0, z: 0 });
    const g = spawnEnemy(w, 'stoneGolem', 0, 2);
    actorOf(w, g).poise = 20;
    const ev = run(
      w,
      14,
      (t) => (t === 0 || t === 6 ? { [p]: input({ press: 'attack', aim: [0, 1] }) } : {}),
      [g],
    );
    expect(ofType(ev, 'poiseBreak')).toEqual([{ type: 'poiseBreak', tick: 12, target: g }]);
    expect(ofType(ev, 'hit').map((h) => h.knockback > 0)).toEqual([false, true]);
    expect(getEntity(w, g)!.action).toBe('knockdown');
    expect(getEntity(w, g)!.poise).toBe(0);
    run(w, ENTITY_STATS.stoneGolem.knockdownTicks + 1, () => ({}), [g]);
    expect(getEntity(w, g)!.action).toBe('idle');
    expect(getEntity(w, g)!.poise).toBe(300);
  });

  it('regenerates after a delay without poise damage', () => {
    const w = newWorld();
    const g = spawnEnemy(w, 'stoneGolem', 0, 0);
    actorOf(w, g).poise = 100;
    actorOf(w, g).lastPoiseDamageTick = 0;
    run(w, ENTITY_STATS.stoneGolem.poiseRegenDelayTicks, () => ({}), [g]);
    expect(getEntity(w, g)!.poise).toBe(100);
    run(w, 10, () => ({}), [g]);
    expect(getEntity(w, g)!.poise).toBe(120);
  });
});

describe('death and removal', () => {
  it('emits death, stays dead for corpseTicks, then disappears', () => {
    const w = newWorld();
    const p = spawnPlayer(w, { x: 0, z: 0 });
    const ink = spawnEnemy(w, 'inkling', 0, 3);
    const ev = run(
      w,
      12,
      (t) => (t === 0 ? { [p]: input({ press: 'skill1', aim: [0, 1] }) } : {}),
      [ink],
    );
    const death = ofType(ev, 'death')[0]!;
    expect(death).toMatchObject({ target: ink, kind: 'inkling' });
    expect(ev.indexOf(death)).toBe(ev.findIndex((e) => e.type === 'hit') + 1);
    expect(getEntity(w, ink)!.action).toBe('dead');
    expect(getEntity(w, ink)!.hp).toBe(0);
    run(w, death.tick + COMBAT.corpseTicks - w.tick, () => ({}));
    expect(getEntity(w, ink)!.action).toBe('dead');
    run(w, 1);
    expect(getEntity(w, ink)).toBeUndefined();
  });

  it('dead players stay in the world as dead', () => {
    const w = newWorld();
    const p = spawnPlayer(w, { x: 0, z: 1.5 });
    const ink = spawnEnemy(w, 'inkling', 0, 0);
    actorOf(w, p).hp = 1;
    run(w, 20, (t) => ({ [ink]: t === 0 ? input({ press: 'attack', aim: [0, 1] }) : IDLE }));
    run(w, 100, () => ({ [ink]: IDLE }));
    expect(getEntity(w, p)!.action).toBe('dead');
  });
});

describe('aim', () => {
  const setup = () => {
    const w = newWorld();
    const p = spawnPlayer(w, { x: 0, z: 0 });
    return { w, p };
  };
  const dashFacing = (w: ReturnType<typeof newWorld>, p: string, aim?: [number, number]) => {
    const dummies = [...w.actors.keys()].filter((id) => id !== p);
    const ev = run(w, 1, () => ({ [p]: input({ press: 'skill1', aim }) }), dummies);
    return ofType(ev, 'skillStart')[0]!;
  };

  it('prefers the facing cone over enemies elsewhere that are not much closer', () => {
    const { w, p } = setup();
    spawnEnemy(w, 'inkling', 0, -3);
    spawnEnemy(w, 'inkling', 5, 1);
    spawnEnemy(w, 'inkling', 3, 6);
    spawnEnemy(w, 'inkling', 2, 4);
    expect(dashFacing(w, p).facing).toBeCloseTo(Math.atan2(2, 4), 12);
  });

  it('takes a much closer enemy behind or to the side', () => {
    const { w, p } = setup();
    spawnEnemy(w, 'inkling', 2, 4);
    spawnEnemy(w, 'inkling', 0, -2);
    expect(dashFacing(w, p).facing).toBeCloseTo(Math.PI, 12);
  });

  it('acquires an enemy in any direction within 6 m when the cone is empty', () => {
    const { w, p } = setup();
    spawnEnemy(w, 'inkling', -5.5, 0);
    expect(dashFacing(w, p).facing).toBeCloseTo(-Math.PI / 2, 12);
  });

  it('falls back to facing when nothing is in the cone within 9 m or elsewhere within 6 m', () => {
    const { w, p } = setup();
    spawnEnemy(w, 'inkling', 0, -7);
    spawnEnemy(w, 'inkling', 6.5, 0);
    spawnEnemy(w, 'inkling', 0, 20);
    expect(dashFacing(w, p).facing).toBe(0);
  });

  it('explicit aim overrides auto-target', () => {
    const { w, p } = setup();
    spawnEnemy(w, 'inkling', 0, 3);
    expect(dashFacing(w, p, [-5, 0]).facing).toBeCloseTo(-Math.PI / 2, 12);
  });
});

describe('flight', () => {
  it('blocks attacks, skills and dodge while airborne, and they work again after landing', () => {
    const w = newWorld();
    const p = spawnPlayer(w, { x: 0, z: 0 });
    run(w, 1, () => ({ [p]: input({ toggleFlight: true }) }));
    const blocked = run(w, 60, (t) => {
      const b = (['attack', 'skill1', 'skill2', 'dodge'] as const)[t % 4];
      return { [p]: input({ press: b }) };
    });
    expect(ofType(blocked, 'skillStart')).toHaveLength(0);
    run(w, 1, () => ({ [p]: input({ toggleFlight: true }) }));
    run(w, 60);
    expect(getEntity(w, p)!.movement.mode).toBe('ground');
    const ok = run(w, 1, () => ({ [p]: input({ press: 'attack' }) }));
    expect(ofType(ok, 'skillStart')).toHaveLength(1);
  });

  it('flying players cannot be hit', () => {
    const w = newWorld();
    const p = spawnPlayer(w, { x: 0, z: 1.5 });
    const ink = spawnEnemy(w, 'inkling', 0, 0);
    run(w, 1, () => ({ [p]: input({ toggleFlight: true }), [ink]: IDLE }));
    run(w, 40, () => ({ [ink]: IDLE }));
    const t0 = w.tick;
    const ev = run(w, 30, (t) => ({
      [ink]: t === t0 ? input({ press: 'attack', aim: [0, 1] }) : IDLE,
    }));
    expect(ofType(ev, 'skillStart')).toHaveLength(1);
    expect(ofType(ev, 'hit')).toHaveLength(0);
  });
});

describe('enemy AI', () => {
  it('inklings chase the nearest player and bite', () => {
    const w = newWorld(5);
    const p = spawnPlayer(w, { x: 0, z: 0 });
    spawnEnemy(w, 'inkling', 0, 8);
    const ev = run(w, 150);
    expect(ofType(ev, 'skillStart').some((s) => s.skillId === 'inkling.bite')).toBe(true);
    expect(getEntity(w, p)!.hp).toBeLessThan(1000);
  });

  it('a swarm spawned on one spot spreads out', () => {
    const w = newWorld(5);
    const ids = Array.from({ length: 8 }, () => spawnEnemy(w, 'inkling', 10, 10));
    run(w, 60);
    let minDist = Infinity;
    for (const a of ids) {
      for (const b of ids) {
        if (a >= b) continue;
        const ma = getEntity(w, a)!.movement;
        const mb = getEntity(w, b)!.movement;
        minDist = Math.min(minDist, Math.hypot(ma.x - mb.x, ma.z - mb.z));
      }
    }
    expect(minDist).toBeGreaterThan(0.6);
  });

  it('the golem alternates telegraphed sweeps and slams, every telegraph ≥ 0.6 s and honest', () => {
    const w = newWorld(11);
    const p = spawnPlayer(w, { x: 0, z: 0 });
    spawnEnemy(w, 'stoneGolem', 0, 5);
    actorOf(w, p).hp = 1e9;
    const telegraphs: Extract<CombatEvent, { type: 'telegraph' }>[] = [];
    let honest = 0;
    for (let t = 0; t < 900; t++) {
      const ev = stepCombat(w, new Map());
      telegraphs.push(...ofType(ev, 'telegraph'));
      for (const h of ofType(ev, 'hit')) {
        const tg = telegraphs.filter((x) => x.caster === h.attacker).at(-1)!;
        const { x, z } = getEntity(w, p)!.movement;
        expect(groundShapeHitsCircle(tg.shape, x, z, ENTITY_STATS.cultivator.bodyRadius)).toBe(
          true,
        );
        honest++;
      }
    }
    const kinds = new Set(telegraphs.map((t) => t.shape.kind));
    expect(kinds).toEqual(new Set(['arc', 'circle']));
    expect(telegraphs.every((t) => t.duration >= 0.6)).toBe(true);
    expect(honest).toBeGreaterThan(3);
  });
});
