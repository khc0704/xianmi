import { describe, expect, it } from 'vitest';
import { createAutoplay, type AutoplayOptions, type AutoplayWorld } from './autoplay';
import { SKILLS } from './skills';
import { actorOf, IDLE, input, ofType } from './test-helpers';
import type { CombatButton, CombatEvent, CombatInput, EntityId } from './types';
import {
  createCombatWorld,
  getEntities,
  getEntity,
  sanitizeCombatInput,
  spawnEnemy,
  spawnPlayer,
  stepCombat,
  type CombatWorld,
} from './world';

const ANCHOR = { x: 0, z: 0 };
const SLAM = SKILLS['golem.slam']!;
const BUTTONS: readonly CombatButton[] = ['attack', 'skill1', 'skill2', 'dodge'];

interface Session {
  events: CombatEvent[];
  inputs: CombatInput[];
  ticks: number;
  maxDistanceFromAnchor: number;
  slamsResolved: number;
}

function play(
  world: CombatWorld,
  player: EntityId,
  opts: Partial<AutoplayOptions> & {
    maxTicks: number;
    passive?: readonly EntityId[];
    script?: (tick: number) => Map<EntityId, CombatInput>;
    untilCleared?: boolean;
  },
): Session {
  const { maxTicks, passive = [], script, untilCleared = !script, ...autoplayOptions } = opts;
  const autoplay = createAutoplay({ anchor: ANCHOR, leashRadius: 15, ...autoplayOptions });
  const anchor = autoplayOptions.anchor ?? ANCHOR;
  const session: Session = {
    events: [],
    inputs: [],
    ticks: 0,
    maxDistanceFromAnchor: 0,
    slamsResolved: 0,
  };
  for (; session.ticks < maxTicks; session.ticks++) {
    const inputs = script ? script(world.tick) : new Map<EntityId, CombatInput>();
    for (const id of passive) inputs.set(id, IDLE);
    const decided = autoplay.decide(world, player);
    session.inputs.push(decided);
    inputs.set(player, decided);
    session.events.push(...stepCombat(world, inputs));

    const me = getEntity(world, player)!;
    const d = Math.hypot(me.movement.x - anchor.x, me.movement.z - anchor.z);
    session.maxDistanceFromAnchor = Math.max(session.maxDistanceFromAnchor, d);
    for (const v of getEntities(world)) {
      const resolving =
        v.skillId === SLAM.id && Math.round(v.actionTime * 30) === SLAM.activeFromTick;
      if (resolving) session.slamsResolved++;
    }
    if (me.action === 'dead') break;
    const fighting = [...getEntities(world)].some(
      (v) => v.team === 'enemy' && v.action !== 'dead' && !passive.includes(v.id),
    );
    if (!fighting && untilCleared) break;
  }
  return session;
}

function packWorld(seed: number) {
  const w = createCombatWorld({ seed, idPrefix: 'ap' });
  const player = spawnPlayer(w, { x: 0, z: 0 });
  for (let i = 0; i < 6; i++) {
    const angle = seed * 1.3 + i * 1.05;
    const radius = 5 + ((i * 7 + seed) % 7);
    spawnEnemy(w, 'inkling', Math.sin(angle) * radius, Math.cos(angle) * radius);
  }
  return { w, player };
}

function golemWorld(seed: number, golemHp?: number) {
  const w = createCombatWorld({ seed, idPrefix: 'ap' });
  const player = spawnPlayer(w, { x: 0, z: 0 });
  const golem = spawnEnemy(w, 'stoneGolem', Math.sin(seed) * 7, Math.cos(seed) * 7);
  if (golemHp !== undefined) actorOf(w, golem).hp = golemHp;
  return { w, player, golem };
}

function mixedWorld(seed: number) {
  const w = createCombatWorld({ seed, idPrefix: 'ap' });
  const player = spawnPlayer(w, { x: 0, z: 0 });
  spawnEnemy(w, 'stoneGolem', Math.sin(seed) * 7, Math.cos(seed) * 7);
  for (let i = 0; i < 8; i++) {
    const angle = seed + (i * Math.PI) / 4;
    spawnEnemy(w, 'inkling', Math.sin(angle) * (5 + i), Math.cos(angle) * (5 + i));
  }
  return { w, player };
}

function hitsOn(s: Session, target: EntityId, skillId?: string) {
  return ofType(s.events, 'hit').filter(
    (e) => e.target === target && (skillId === undefined || e.skillId === skillId),
  );
}

function pressesOf(s: Session): CombatButton[] {
  return s.inputs.flatMap((i) => BUTTONS.filter((b) => i.pressed[b] === true));
}

function isLegal(i: CombatInput): boolean {
  const finite = [i.move.moveX, i.move.moveZ, i.aimX, i.aimZ].every(Number.isFinite);
  const moveLength = Math.hypot(i.move.moveX, i.move.moveZ);
  const aimLength = Math.hypot(i.aimX, i.aimZ);
  const pressed = Object.entries(i.pressed);
  const sanitized = sanitizeCombatInput(i);
  return (
    finite &&
    moveLength <= 1 + 1e-9 &&
    (aimLength === 0 || Math.abs(aimLength - 1) < 1e-9) &&
    pressed.length <= 1 &&
    pressed.every(([b, v]) => BUTTONS.includes(b as CombatButton) && v === true) &&
    Math.abs(sanitized.move.moveX - i.move.moveX) < 1e-9 &&
    Math.abs(sanitized.move.moveZ - i.move.moveZ) < 1e-9 &&
    Math.abs(sanitized.aimX - i.aimX) < 1e-9 &&
    Math.abs(sanitized.aimZ - i.aimZ) < 1e-9 &&
    JSON.stringify(sanitized.pressed) === JSON.stringify(i.pressed) &&
    sanitized.move.toggleFlight === i.move.toggleFlight
  );
}

describe('autoplay', () => {
  it('clears a pack of 6 inklings without dying', () => {
    for (const seed of [1, 2, 3, 4, 5, 6]) {
      const { w, player } = packWorld(seed);
      const s = play(w, player, { maxTicks: 30 * 30 });
      expect(getEntity(w, player)!.action).not.toBe('dead');
      expect(ofType(s.events, 'death')).toHaveLength(6);
      expect(s.ticks).toBeLessThan(20 * 30);
    }
  });

  it('defeats a stone golem and dodges at least 80% of its slams', () => {
    let resolved = 0;
    let slamHits = 0;
    const fights = [
      ...[1, 2, 3, 4, 5, 6].map((seed) => golemWorld(seed)),
      ...[1, 2, 3, 4, 5].map((seed) => golemWorld(seed, 20000)),
    ];
    for (const { w, player, golem } of fights) {
      const s = play(w, player, { maxTicks: 90 * 30 });
      expect(getEntity(w, golem)?.action ?? 'dead').toBe('dead');
      expect(getEntity(w, player)!.action).not.toBe('dead');
      const hits = hitsOn(s, player, SLAM.id).length;
      expect(hits).toBeLessThanOrEqual(1);
      resolved += s.slamsResolved;
      slamHits += hits;
    }
    expect(resolved).toBeGreaterThanOrEqual(15);
    expect(slamHits / resolved).toBeLessThanOrEqual(0.2);
  });

  it('dodges scripted slams and sweeps from every melee position and combo phase', () => {
    const cases: { skill: CombatButton; distance: number; angle: number; at: number }[] = [];
    for (const skill of ['attack', 'skill1'] as const) {
      for (const distance of [1.5, 2.5, 3.5, 4.5]) {
        for (const angle of [0, 1.2, 2.5]) {
          for (const at of [2, 9, 17, 26]) cases.push({ skill, distance, angle, at });
        }
      }
    }
    for (const c of cases) {
      const w = createCombatWorld({ seed: 3, idPrefix: 'ap' });
      const player = spawnPlayer(w, { x: 0, z: 0 });
      const golem = spawnEnemy(
        w,
        'stoneGolem',
        Math.sin(c.angle) * c.distance,
        Math.cos(c.angle) * c.distance,
      );
      const aimAtPlayer = (): CombatInput => {
        const me = getEntity(w, player)!.movement;
        const g = getEntity(w, golem)!.movement;
        return input({ aim: [me.x - g.x, me.z - g.z], press: c.skill });
      };
      const s = play(w, player, {
        maxTicks: c.at + 60,
        script: (tick) => new Map([[golem, tick === c.at ? aimAtPlayer() : IDLE]]),
      });
      const golemSkill = c.skill === 'attack' ? 'golem.sweep' : 'golem.slam';
      expect(ofType(s.events, 'skillStart').some((e) => e.skillId === golemSkill)).toBe(true);
      expect(hitsOn(s, player, golemSkill), JSON.stringify(c)).toHaveLength(0);
    }
  });

  it('presses the escape inside the last 0.3 s of a telegraph', () => {
    for (const at of [20, 25, 30, 35]) {
      const w = createCombatWorld({ seed: 4, idPrefix: 'ap' });
      const player = spawnPlayer(w, { x: 0, z: 0 });
      const golem = spawnEnemy(w, 'stoneGolem', 0, 3);
      const slamAtPlayer = (): CombatInput => {
        const me = getEntity(w, player)!.movement;
        const g = getEntity(w, golem)!.movement;
        return input({ aim: [me.x - g.x, me.z - g.z], press: 'skill1' });
      };
      const s = play(w, player, {
        maxTicks: at + 40,
        script: (tick) => new Map([[golem, tick === at ? slamAtPlayer() : IDLE]]),
      });
      const slam = ofType(s.events, 'skillStart').find((e) => e.skillId === SLAM.id)!;
      const escape = ofType(s.events, 'skillStart').find(
        (e) => e.caster === player && e.tick > slam.tick && e.skillId === 'move.dodge',
      )!;
      const remaining = slam.tick + SLAM.activeFromTick - escape.tick;
      expect(remaining).toBeGreaterThan(0);
      expect(remaining).toBeLessThanOrEqual(9);
      expect(hitsOn(s, player)).toHaveLength(0);
    }
  });

  it('stays inside the leash and leaves enemies beyond it alone', () => {
    for (const seed of [1, 2, 3]) {
      const w = createCombatWorld({ seed, idPrefix: 'ap' });
      const player = spawnPlayer(w, { x: 0, z: 0 });
      for (let i = 0; i < 5; i++) {
        const angle = seed + i * 1.25;
        spawnEnemy(w, 'inkling', Math.sin(angle) * (9 + i), Math.cos(angle) * (9 + i));
      }
      const bystander = spawnEnemy(w, 'inkling', 0, -11);
      const far = spawnEnemy(w, 'stoneGolem', 40, 0);
      const s = play(w, player, {
        leashRadius: 6,
        maxTicks: 40 * 30,
        passive: [bystander, far],
      });
      expect(s.maxDistanceFromAnchor).toBeLessThanOrEqual(6);
      expect(ofType(s.events, 'death')).toHaveLength(5);
      expect(getEntity(w, bystander)!.hp).toBe(getEntity(w, bystander)!.maxHp);
      expect(getEntity(w, far)!.hp).toBe(getEntity(w, far)!.maxHp);

      const rest = play(w, player, {
        leashRadius: 6,
        maxTicks: 90,
        passive: [bystander, far],
        untilCleared: false,
      });
      expect(rest.maxDistanceFromAnchor).toBeLessThanOrEqual(6);
      const home = getEntity(w, player)!.movement;
      expect(Math.hypot(home.x, home.z)).toBeLessThanOrEqual(1.3);
    }
  });

  it('keeps the leash around a non-origin anchor in a mixed fight', () => {
    const anchor = { x: 20, z: -10 };
    const w = createCombatWorld({ seed: 9, idPrefix: 'ap' });
    const player = spawnPlayer(w, { x: 21, z: -9 });
    spawnEnemy(w, 'stoneGolem', 26, -10);
    for (let i = 0; i < 6; i++)
      spawnEnemy(w, 'inkling', 20 + Math.sin(i) * 9, -10 + Math.cos(i) * 9);
    const s = play(w, player, { anchor, leashRadius: 8, maxTicks: 90 * 30 });
    expect(s.maxDistanceFromAnchor).toBeLessThanOrEqual(8);
    expect(ofType(s.events, 'death')).toHaveLength(7);
  });

  it('is deterministic', () => {
    const runOnce = () => {
      const { w, player } = mixedWorld(4);
      const s = play(w, player, { maxTicks: 60 * 30 });
      return JSON.stringify([s.inputs, s.events, [...getEntities(w)]]);
    };
    expect(runOnce()).toBe(runOnce());
  });

  it('produces only legal inputs', () => {
    const sessions = [
      (() => {
        const { w, player } = mixedWorld(2);
        return play(w, player, { maxTicks: 60 * 30 });
      })(),
      (() => {
        const { w, player } = golemWorld(5, 8000);
        return play(w, player, { maxTicks: 60 * 30 });
      })(),
    ];
    for (const s of sessions) {
      expect(s.inputs.length).toBeGreaterThan(100);
      for (const i of s.inputs) expect(isLegal(i), JSON.stringify(i)).toBe(true);
    }
  });

  it('reads only what a client can see', () => {
    const { w, player } = mixedWorld(6);
    const visible: (keyof AutoplayWorld)[] = ['tick', 'entities', 'options'];
    const guarded = new Proxy(w, {
      get(target, key, receiver) {
        if (!visible.includes(key as keyof AutoplayWorld)) {
          throw new Error(`autoplay read world.${String(key)}`);
        }
        return Reflect.get(target, key, receiver) as unknown;
      },
    });
    const shadow = mixedWorld(6);
    const a = createAutoplay({ anchor: ANCHOR, leashRadius: 15 });
    const b = createAutoplay({ anchor: ANCHOR, leashRadius: 15 });
    for (let t = 0; t < 300; t++) {
      const fromGuarded = a.decide(guarded, player);
      const fromSnapshot = b.decide(
        { tick: shadow.w.tick, entities: new Map(shadow.w.entities), options: shadow.w.options },
        shadow.player,
      );
      expect(fromSnapshot).toEqual(fromGuarded);
      stepCombat(w, new Map([[player, fromGuarded]]));
      stepCombat(shadow.w, new Map([[shadow.player, fromSnapshot]]));
    }
  });

  it('builds 雷印 with the combo and dash and detonates them with 天雷引', () => {
    const { w, player } = golemWorld(2, 8000);
    const s = play(w, player, { maxTicks: 60 * 30 });
    const casts = ofType(s.events, 'skillStart').filter((e) => e.caster === player);
    const used = new Set(casts.map((e) => e.skillId));
    for (const id of ['sword.basic3', 'thunder.dashSlash', 'thunder.heavenCall']) {
      expect(used.has(id), id).toBe(true);
    }
    const heavenCalls = casts.filter((e) => e.skillId === 'thunder.heavenCall');
    const detonations = ofType(s.events, 'thunderBurst').filter((e) =>
      heavenCalls.some((h) => e.tick >= h.tick && e.tick <= h.tick + 12),
    );
    expect(detonations.length).toBeGreaterThan(0);
  });

  it('retreats and kites while HP is low, then resumes', () => {
    const w = createCombatWorld({ seed: 2, idPrefix: 'ap' });
    const player = spawnPlayer(w, { x: 0, z: 0 });
    for (let i = 0; i < 4; i++) {
      spawnEnemy(w, 'inkling', Math.sin(i * 1.57) * 9, Math.cos(i * 1.57) * 9);
    }
    actorOf(w, player).hp = 200;
    stepCombat(w, new Map());
    const autoplay = createAutoplay({ anchor: ANCHOR, leashRadius: 15 });
    const presses: CombatButton[] = [];
    for (let t = 0; t < 300; t++) {
      const decided = autoplay.decide(w, player);
      presses.push(...BUTTONS.filter((b) => decided.pressed[b] === true));
      stepCombat(w, new Map([[player, decided]]));
    }
    expect(presses.filter((b) => b !== 'dodge')).toHaveLength(0);
    expect(getEntity(w, player)!.hp).toBeGreaterThanOrEqual(120);

    actorOf(w, player).hp = 1000;
    let resumed = 0;
    for (let t = 0; t < 120; t++) {
      const decided = autoplay.decide(w, player);
      if (decided.pressed.attack || decided.pressed.skill1 || decided.pressed.skill2) resumed++;
      stepCombat(w, new Map([[player, decided]]));
    }
    expect(resumed).toBeGreaterThan(0);
  });

  it('plugs in other kits as data', () => {
    const comboOnly = { combo: 'attack' as const, escapes: ['dodge' as const], skills: [] };
    const { w, player } = packWorld(3);
    const s = play(w, player, { kit: comboOnly, maxTicks: 30 * 30 });
    expect(ofType(s.events, 'death')).toHaveLength(6);
    expect(pressesOf(s).filter((b) => b === 'skill1' || b === 'skill2')).toHaveLength(0);
  });

  it('lands before fighting', () => {
    const w = createCombatWorld({ seed: 1, idPrefix: 'ap' });
    const player = spawnPlayer(w, { x: 0, z: 0 });
    stepCombat(w, new Map([[player, input({ toggleFlight: true })]]));
    for (let t = 0; t < 120 && getEntity(w, player)!.movement.mode !== 'flight'; t++) {
      stepCombat(w, new Map());
    }
    expect(getEntity(w, player)!.movement.mode).toBe('flight');
    const autoplay = createAutoplay({ anchor: ANCHOR, leashRadius: 10 });
    expect(autoplay.decide(w, player).move.toggleFlight).toBe(true);
    stepCombat(w, new Map([[player, autoplay.decide(w, player)]]));
    expect(getEntity(w, player)!.movement.mode).toBe('landing');
    expect(autoplay.decide(w, player).move.toggleFlight).toBe(false);
  });

  it('rejects an invalid leash', () => {
    expect(() => createAutoplay({ anchor: ANCHOR, leashRadius: 0 })).toThrow(RangeError);
    expect(() => createAutoplay({ anchor: { x: NaN, z: 0 }, leashRadius: 5 })).toThrow(RangeError);
  });
});
