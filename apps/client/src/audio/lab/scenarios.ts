import type { CombatEvent, ElementKind, EntityId, GroundShape, HitWeight } from '@xianmi/shared';
import { mulberry32, type Rng, type Synth } from '../dsp';
import {
  charge,
  dash,
  dodge,
  impact,
  impactThump,
  markChirp,
  purify,
  stoneCrack,
  stunBuzz,
  swish,
  thunder,
  ting,
  warDrum,
} from '../sounds';
import type { SoundKind } from '../voices';

export const PLAYER: EntityId = 'lab:player';

export interface Point {
  x: number;
  z: number;
}

export interface Timeline {
  positions: Map<EntityId, Point>;
  ticks: { tick: number; events: CombatEvent[] }[];
}

export interface HitOptions {
  element: ElementKind;
  crit: boolean;
  onSelf: boolean;
}

export interface CatalogEntry {
  kind: SoundKind;
  seconds: number;
  build: (s: Synth) => number;
}

export const CATALOG: Readonly<Record<string, CatalogEntry>> = {
  'swish.light': { kind: 'swish', seconds: 1, build: (s) => swish(s, { heavy: false }) },
  'swish.heavy': { kind: 'swish', seconds: 1, build: (s) => swish(s, { heavy: true }) },
  'layer.thump.light': { kind: 'impact', seconds: 1, build: (s) => impactThump(s, 'light') },
  'layer.thump.heavy': { kind: 'impact', seconds: 1, build: (s) => impactThump(s, 'heavy') },
  'impact.light': {
    kind: 'impact',
    seconds: 1,
    build: (s) =>
      impact(s, { weight: 'light', element: 'none', crit: false, blade: true, hurt: false }),
  },
  'impact.light.crit': {
    kind: 'impact',
    seconds: 1,
    build: (s) =>
      impact(s, { weight: 'light', element: 'none', crit: true, blade: true, hurt: false }),
  },
  'impact.medium.thunder': {
    kind: 'impact',
    seconds: 1.5,
    build: (s) =>
      impact(s, { weight: 'medium', element: 'thunder', crit: false, blade: true, hurt: false }),
  },
  'impact.heavy': {
    kind: 'impact',
    seconds: 2,
    build: (s) =>
      impact(s, { weight: 'heavy', element: 'none', crit: false, blade: false, hurt: false }),
  },
  'impact.heavy.thunder': {
    kind: 'impact',
    seconds: 2,
    build: (s) =>
      impact(s, { weight: 'heavy', element: 'thunder', crit: false, blade: false, hurt: false }),
  },
  'impact.burst': {
    kind: 'impact',
    seconds: 2,
    build: (s) =>
      impact(s, { weight: 'burst', element: 'thunder', crit: false, blade: true, hurt: false }),
  },
  'impact.hurt': {
    kind: 'hurt',
    seconds: 1,
    build: (s) =>
      impact(s, { weight: 'light', element: 'none', crit: false, blade: false, hurt: true }),
  },
  'impact.earth': {
    kind: 'hurt',
    seconds: 2,
    build: (s) =>
      impact(s, { weight: 'heavy', element: 'earth', crit: false, blade: false, hurt: true }),
  },
  'thunder.big': { kind: 'thunder', seconds: 4, build: (s) => thunder(s, { big: true }) },
  'thunder.burst': { kind: 'burst', seconds: 3, build: (s) => thunder(s, { big: false }) },
  charge: { kind: 'charge', seconds: 1, build: (s) => charge(s, 0.3) },
  dash: { kind: 'dash', seconds: 1.5, build: dash },
  dodge: { kind: 'dodge', seconds: 1, build: dodge },
  evade: { kind: 'evade', seconds: 2.5, build: ting },
  stun: { kind: 'stun', seconds: 2, build: (s) => stunBuzz(s, 1.2) },
  'drum.small': { kind: 'drum', seconds: 1.5, build: (s) => warDrum(s, 0) },
  'drum.big': { kind: 'drum', seconds: 2.5, build: (s) => warDrum(s, 1) },
  stone: { kind: 'stone', seconds: 2, build: stoneCrack },
  'death.small': {
    kind: 'death',
    seconds: 2,
    build: (s) => purify(s, { big: false, chime: true }),
  },
  'death.big': { kind: 'death', seconds: 2.5, build: (s) => purify(s, { big: true, chime: true }) },
  'mark.1': { kind: 'mark', seconds: 0.6, build: (s) => markChirp(s, 1) },
  'mark.2': { kind: 'mark', seconds: 0.6, build: (s) => markChirp(s, 2) },
};

const WEIGHT_KNOCKBACK: Readonly<Record<HitWeight, number>> = {
  light: 0.4,
  medium: 1.6,
  heavy: 2,
  burst: 2,
};

function hit(
  tick: number,
  target: EntityId,
  at: Point,
  weight: HitWeight,
  element: ElementKind,
  skillId: string,
  crit = false,
  attacker: EntityId = PLAYER,
): CombatEvent {
  return {
    type: 'hit',
    tick,
    attacker,
    target,
    skillId,
    damage: 10,
    crit,
    element,
    weight,
    x: at.x,
    z: at.z,
    dirX: 0,
    dirZ: 1,
    knockback: WEIGHT_KNOCKBACK[weight],
  };
}

const skillStart = (
  tick: number,
  skillId: string,
  caster = PLAYER,
  at: Point = { x: 0, z: 0 },
): CombatEvent => ({
  type: 'skillStart',
  tick,
  caster,
  skillId,
  x: at.x,
  z: at.z,
  facing: 0,
});

function timeline(positions: [EntityId, Point][], ticks: Timeline['ticks']): Timeline {
  return { positions: new Map([[PLAYER, { x: 0, z: 0 }], ...positions]), ticks };
}

const one = (events: CombatEvent[], positions: [EntityId, Point][] = []) =>
  timeline(positions, [{ tick: 0, events }]);

function swarm(rng: Rng, n: number, near: Point): [EntityId, Point][] {
  return Array.from({ length: n }, (_, i) => {
    const a = rng() * Math.PI * 2;
    const d = 1.5 + rng() * 6;
    return [`lab:e${i}`, { x: near.x + Math.cos(a) * d, z: near.z + Math.sin(a) * d }];
  });
}

const GOLEM_SLAM: GroundShape = { kind: 'circle', x: 0, z: 0, radius: 2.8 };
const INKLING_BITE: GroundShape = { kind: 'rect', x: 0, z: 0, facing: 0, length: 2.4, width: 1 };

/** One-shot auditions; `at` is the source position relative to the listener at the origin. */
export const SINGLES: Readonly<Record<string, (at: Point, o: HitOptions) => Timeline>> = {
  'Sword 1': () => one([skillStart(0, 'sword.basic1')]),
  'Sword 2': () => one([skillStart(0, 'sword.basic2')]),
  'Sword 3 (thrust)': () => one([skillStart(0, 'sword.basic3')]),
  'Dash slash 驚雷步': () => one([skillStart(0, 'thunder.dashSlash')]),
  'Heaven call 天雷引': () => one([skillStart(0, 'thunder.heavenCall')]),
  'Dodge 閃避': () => one([skillStart(0, 'move.dodge')]),
  'Hit light': (at, o) => hitTimeline(at, o, 'light'),
  'Hit medium': (at, o) => hitTimeline(at, o, 'medium'),
  'Hit heavy': (at, o) => hitTimeline(at, o, 'heavy'),
  'Hit burst': (at, o) => hitTimeline(at, o, 'burst'),
  'Thunder burst 雷爆': (at) =>
    one(
      [{ type: 'thunderBurst', tick: 0, target: 'lab:e0', attacker: PLAYER, damage: 30, ...at }],
      [['lab:e0', at]],
    ),
  'Mark 1': (at) =>
    one([{ type: 'thunderMark', tick: 0, target: 'lab:e0', stacks: 1 }], [['lab:e0', at]]),
  'Mark 2': (at) =>
    one([{ type: 'thunderMark', tick: 0, target: 'lab:e0', stacks: 2 }], [['lab:e0', at]]),
  'Perfect dodge ting': () => one([{ type: 'evade', tick: 0, target: PLAYER, attacker: 'lab:e0' }]),
  'Stun 麻痺': (at) =>
    one([{ type: 'stun', tick: 0, target: 'lab:e0', duration: 1.2 }], [['lab:e0', at]]),
  'Poise break 破防': (at) =>
    one([{ type: 'poiseBreak', tick: 0, target: 'lab:e0' }], [['lab:e0', at]]),
  'Telegraph inkling': (at) =>
    one([
      {
        type: 'telegraph',
        tick: 0,
        caster: 'lab:e0',
        shape: { ...INKLING_BITE, ...at },
        duration: 0.4,
      },
    ]),
  'Telegraph golem': (at) =>
    one([
      {
        type: 'telegraph',
        tick: 0,
        caster: 'lab:e0',
        shape: { ...GOLEM_SLAM, ...at },
        duration: 0.9,
      },
    ]),
  'Death inkling': (at) =>
    one([{ type: 'death', tick: 0, target: 'lab:e0', kind: 'inkling', ...at }]),
  'Death player': () =>
    one([{ type: 'death', tick: 0, target: PLAYER, kind: 'cultivator', x: 0, z: 0 }]),
  'Death golem': (at) =>
    one([{ type: 'death', tick: 0, target: 'lab:e0', kind: 'stoneGolem', ...at }]),
};

function hitTimeline(at: Point, o: HitOptions, weight: HitWeight): Timeline {
  const target = o.onSelf ? PLAYER : 'lab:e0';
  const where = o.onSelf ? { x: 0, z: 0 } : at;
  const skill = o.onSelf ? (o.element === 'earth' ? 'golem.slam' : 'inkling.bite') : 'sword.basic1';
  return one(
    [hit(0, target, where, weight, o.element, skill, o.crit, o.onSelf ? 'lab:e0' : PLAYER)],
    [['lab:e0', at]],
  );
}

/** Multi-tick sequences, also rendered offline by scripts/audio-check.mjs. */
export const SCENARIOS: Readonly<Record<string, (seed: number) => Timeline>> = {
  'Combo 1-2-3': () => {
    const e: Point = { x: 1.5, z: -1 };
    return timeline(
      [['lab:e0', e]],
      [
        { tick: 0, events: [skillStart(0, 'sword.basic1')] },
        { tick: 4, events: [hit(4, 'lab:e0', e, 'light', 'none', 'sword.basic1')] },
        { tick: 14, events: [skillStart(14, 'sword.basic2')] },
        { tick: 18, events: [hit(18, 'lab:e0', e, 'light', 'none', 'sword.basic2', true)] },
        { tick: 28, events: [skillStart(28, 'sword.basic3')] },
        {
          tick: 34,
          events: [
            hit(34, 'lab:e0', e, 'medium', 'thunder', 'sword.basic3'),
            { type: 'thunderMark', tick: 34, target: 'lab:e0', stacks: 1 },
          ],
        },
      ],
    );
  },
  'Dash through 8': (seed) => {
    const rng = mulberry32(seed);
    const line: [EntityId, Point][] = Array.from({ length: 8 }, (_, i) => [
      `lab:e${i}`,
      { x: (rng() - 0.5) * 1.5, z: -0.8 * i },
    ]);
    const ticks: Timeline['ticks'] = [{ tick: 0, events: [skillStart(0, 'thunder.dashSlash')] }];
    line.forEach(([id, p], i) => {
      const tick = 3 + Math.floor(i * 0.85);
      let slot = ticks.find((t) => t.tick === tick);
      if (!slot) ticks.push((slot = { tick, events: [] }));
      slot.events.push(hit(tick, id, p, 'medium', 'thunder', 'thunder.dashSlash'));
      slot.events.push({ type: 'thunderMark', tick, target: id, stacks: 2 });
    });
    return timeline(line, ticks);
  },
  'Heaven call on swarm': (seed) => {
    const rng = mulberry32(seed);
    const enemies = swarm(rng, 20, { x: 0, z: 0 });
    const strike: CombatEvent[] = [];
    enemies.forEach(([id, p], i) => {
      const bursts = i % 3 === 0;
      strike.push(
        hit(9, id, p, bursts ? 'burst' : 'heavy', 'thunder', 'thunder.heavenCall', rng() < 0.2),
      );
      if (bursts)
        strike.push({
          type: 'thunderBurst',
          tick: 9,
          target: id,
          attacker: PLAYER,
          damage: 40,
          ...p,
        });
      if (i % 2 === 0) strike.push({ type: 'death', tick: 9, target: id, kind: 'inkling', ...p });
      else if (bursts) strike.push({ type: 'stun', tick: 9, target: id, duration: 1 });
    });
    return timeline(enemies, [
      { tick: 0, events: [skillStart(0, 'thunder.heavenCall')] },
      { tick: 9, events: strike },
    ]);
  },
  'Heaven call interrupted': () =>
    timeline(
      [['lab:e0', { x: 1, z: 0 }]],
      [
        { tick: 0, events: [skillStart(0, 'thunder.heavenCall')] },
        {
          tick: 4,
          events: [
            hit(4, PLAYER, { x: 0, z: 0 }, 'medium', 'earth', 'golem.sweep', false, 'lab:e0'),
          ],
        },
      ],
    ),
  '30 hits same tick': (seed) => {
    const rng = mulberry32(seed);
    const enemies = swarm(rng, 30, { x: 0, z: 0 });
    const weights: HitWeight[] = ['light', 'light', 'light', 'medium', 'medium', 'heavy'];
    const events = enemies.map(([id, p], i) =>
      hit(
        0,
        id,
        p,
        i === 0 ? 'burst' : weights[i % weights.length]!,
        i % 2 ? 'thunder' : 'none',
        'sword.basic1',
        rng() < 0.2,
      ),
    );
    return timeline(enemies, [{ tick: 0, events }]);
  },
  'Swarm 3 s sustained': (seed) => {
    const rng = mulberry32(seed);
    const enemies = swarm(rng, 40, { x: 0, z: 0 });
    const ticks: Timeline['ticks'] = [];
    for (let tick = 0; tick < 90; tick++) {
      const events: CombatEvent[] = [];
      for (let k = 0; k < 12; k++) {
        const [id, p] = enemies[Math.floor(rng() * enemies.length)]!;
        events.push(
          hit(
            tick,
            id,
            p,
            rng() < 0.8 ? 'light' : 'heavy',
            rng() < 0.5 ? 'thunder' : 'none',
            'sword.basic2',
            rng() < 0.15,
          ),
        );
      }
      if (tick % 4 === 0) {
        const [id, p] = enemies[Math.floor(rng() * enemies.length)]!;
        events.push({ type: 'death', tick, target: id, kind: 'inkling', ...p });
        events.push({
          type: 'telegraph',
          tick,
          caster: id,
          shape: { ...INKLING_BITE, ...p },
          duration: 0.4,
        });
      }
      if (tick % 10 === 0)
        events.push({
          type: 'thunderBurst',
          tick,
          target: enemies[0]![0],
          attacker: PLAYER,
          damage: 40,
          ...enemies[0]![1],
        });
      if (tick % 7 === 0)
        events.push(skillStart(tick, tick % 14 ? 'sword.basic1' : 'sword.basic3'));
      ticks.push({ tick, events });
    }
    return timeline(enemies, ticks);
  },
};
