import { describe, expect, it } from 'vitest';
import {
  createCombatWorld,
  createMovementState,
  getEntity,
  spawnPlayer,
  stepCombat,
  type CombatButton,
  type CombatEntityView,
  type CombatEvent,
  type CombatInput,
} from '@xianmi/shared';
import { OptimisticActions, type OptimisticTick } from './optimistic';

const DT = 1 / 30;
type Press = CombatButton | undefined;

function selfView(over: Partial<CombatEntityView> = {}): CombatEntityView {
  return {
    id: 'pl_me',
    team: 'player',
    kind: 'cultivator',
    movement: createMovementState(0, 0),
    hp: 1000,
    maxHp: 1000,
    action: 'idle',
    actionTime: 0,
    thunderMarks: 0,
    invulnerable: false,
    cooldowns: { attack: 0, skill1: 0, skill2: 0, dodge: 0 },
    ...over,
  };
}

function frame(n: number, over: Partial<OptimisticTick> = {}): OptimisticTick {
  return {
    frameTick: n,
    selfTick: 100 + n,
    confirmWithin: 30,
    self: selfView(),
    pressed: {},
    aimX: 0,
    aimZ: 1,
    moveX: 0,
    moveZ: 0,
    targets: [],
    ...over,
  };
}

const starts = (events: readonly CombatEvent[]) =>
  events.filter((e): e is Extract<CombatEvent, { type: 'skillStart' }> => e.type === 'skillStart');

describe('OptimisticActions against the real sim (zero latency)', () => {
  function run(presses: readonly Press[]) {
    const world = createCombatWorld({ seed: 7, idPrefix: 't' });
    const id = spawnPlayer(world, { x: 0, z: 0 });
    const opt = new OptimisticActions();
    const predicted: string[] = [];
    const actual: string[] = [];
    let cooldownGap = 0;
    let cooling = 0;
    let echoes: readonly CombatEvent[] = [];
    presses.forEach((press, i) => {
      const v = getEntity(world, id)!;
      const self = { ...v, actionTime: v.actionTime + DT, cooldowns: { ...v.cooldowns } };
      const pressed = press ? { [press]: true } : {};
      const r = opt.update(
        frame(i, { selfTick: world.tick, self, pressed }),
        echoes,
      );
      for (const e of starts(r.events)) predicted.push(`${e.tick}:${e.skillId}`);
      const input: CombatInput = {
        move: { moveX: 0, moveZ: 0, toggleFlight: false },
        aimX: 0,
        aimZ: 1,
        pressed,
      };
      echoes = stepCombat(world, new Map([[id, input]]));
      for (const e of starts(echoes)) if (e.caster === id) actual.push(`${e.tick}:${e.skillId}`);
      const sim = getEntity(world, id)!.cooldowns!;
      const local = opt.cooldowns(world.tick);
      for (const slot of ['attack', 'skill1', 'skill2', 'dodge'] as const) {
        cooldownGap = Math.max(cooldownGap, Math.abs((local[slot] ?? 0) - (sim[slot] ?? 0)));
        if ((sim[slot] ?? 0) > 0) cooling++;
      }
    });
    return { predicted, actual, counts: opt.counts, cooldownGap, cooling };
  }

  it('predicts the same starts as the sim for a combo, skills, a buffered press and cooldowns', () => {
    const presses: Press[] = Array.from({ length: 160 }, () => undefined);
    const at = (tick: number, press: CombatButton) => (presses[tick] = press);
    at(2, 'attack');
    at(12, 'attack');
    at(15, 'attack');
    at(60, 'skill1');
    at(100, 'skill1');
    at(110, 'dodge');
    at(150, 'skill2');
    const { predicted, actual, counts, cooldownGap, cooling } = run(presses);
    expect(actual.length).toBeGreaterThanOrEqual(5);
    expect(predicted).toEqual(actual);
    expect(counts.rejected).toBe(0);
    expect(counts.confirmed).toBe(predicted.length);
    expect(cooling).toBeGreaterThan(100);
    expect(cooldownGap).toBeLessThan(1e-9);
  });

  it('agrees with the sim when attack is mashed every other tick', () => {
    const presses: Press[] = Array.from({ length: 120 }, (_, i) => (i % 2 === 0 ? 'attack' : undefined));
    const { predicted, actual } = run(presses);
    expect(actual.length).toBeGreaterThan(4);
    expect(predicted).toEqual(actual);
  });
});

describe('OptimisticActions', () => {
  it('plays the attack at once and faces the aim', () => {
    const opt = new OptimisticActions();
    const r = opt.update(frame(0, { pressed: { attack: true }, aimX: 1, aimZ: 0 }), []);
    const [start] = starts(r.events);
    expect(start).toMatchObject({ skillId: 'sword.basic1', caster: 'pl_me', tick: 100 });
    expect(start!.facing).toBeCloseTo(Math.PI / 2);
    expect(r.self).toMatchObject({ action: 'cast', skillId: 'sword.basic1', actionTime: 0 });
    expect(r.self.movement.facing).toBeCloseTo(Math.PI / 2);
    const next = opt.update(frame(3), []);
    expect(next.self.actionTime).toBeCloseTo(3 * DT);
    expect(next.self.skillPhase).toBe('windup');
  });

  it('drops the server echo of a predicted start and keeps the local timeline', () => {
    const opt = new OptimisticActions();
    opt.update(frame(0, { pressed: { attack: true } }), []);
    const echo: CombatEvent = {
      type: 'skillStart',
      tick: 101,
      caster: 'pl_me',
      skillId: 'sword.basic1',
      x: 0,
      z: 0,
      facing: 0,
    };
    const hit: CombatEvent = {
      type: 'hit',
      tick: 105,
      attacker: 'pl_me',
      target: 'm1',
      skillId: 'sword.basic1',
      damage: 40,
      crit: false,
      element: 'none',
      weight: 'light',
      x: 0,
      z: 1,
      dirX: 0,
      dirZ: 1,
      knockback: 0,
    };
    const server = selfView({ action: 'cast', skillId: 'sword.basic1', actionTime: 3 * DT });
    const r = opt.update(frame(4, { self: server }), [echo, hit]);
    expect(r.events).toEqual([hit]);
    expect(opt.counts.confirmed).toBe(1);
    expect(r.self.actionTime).toBeCloseTo(4 * DT);
  });

  it('rolls back an unconfirmed start after the deadline', () => {
    const opt = new OptimisticActions();
    opt.update(frame(0, { pressed: { skill1: true } }), []);
    expect(opt.update(frame(2), []).self.skillId).toBe('thunder.dashSlash');
    const late = opt.update(frame(30), []);
    expect(late.self.action).toBe('idle');
    expect(opt.counts.rejected).toBe(1);
    const retry = opt.update(frame(31, { pressed: { skill1: true } }), []);
    expect(starts(retry.events)).toHaveLength(1);
  });

  it('ends the local action when the server shows a hit reaction', () => {
    const opt = new OptimisticActions();
    opt.update(frame(0, { pressed: { attack: true } }), []);
    const r = opt.update(frame(1, { self: selfView({ action: 'hitstun' }) }), []);
    expect(r.self.action).toBe('hitstun');
    expect(opt.counts.rejected).toBe(1);
  });

  it('does not predict while cooling down, airborne or stunned', () => {
    const cases: Partial<OptimisticTick>[] = [
      { pressed: { skill2: true }, self: selfView({ cooldowns: { skill2: 4 } }) },
      {
        pressed: { attack: true },
        self: selfView({ movement: { ...createMovementState(0, 0), mode: 'flight' } }),
      },
      { pressed: { attack: true }, self: selfView({ action: 'stunned' }) },
    ];
    for (const c of cases) {
      const opt = new OptimisticActions();
      expect(starts(opt.update(frame(0, c), []).events)).toHaveLength(0);
    }
  });

  it('auto-aims at the nearest hostile when there is no aim', () => {
    const opt = new OptimisticActions();
    const targets = [
      { movement: { x: -3, z: 0 }, action: 'idle' as const, hostile: true },
      { movement: { x: 1, z: 0 }, action: 'idle' as const, hostile: false },
    ];
    const r = opt.update(frame(0, { pressed: { attack: true }, aimX: 0, aimZ: 0, targets }), []);
    expect(starts(r.events)[0]!.facing).toBeCloseTo(-Math.PI / 2);
  });

  it('holds movement only until the move-cancel window', () => {
    const opt = new OptimisticActions();
    opt.update(frame(0, { pressed: { attack: true } }), []);
    expect(opt.holdsMovement()).toBe(true);
    opt.update(frame(10), []);
    expect(opt.holdsMovement()).toBe(true);
    opt.update(frame(11), []);
    expect(opt.holdsMovement()).toBe(false);
    const r = opt.update(frame(12, { moveX: 1 }), []);
    expect(r.self.action).toBe('idle');
  });
});

describe('OptimisticActions rollback', () => {
  it('restores the cooldown of a start the server never echoed, even after it finished locally', () => {
    const opt = new OptimisticActions();
    opt.update(frame(0, { pressed: { skill1: true }, confirmWithin: 40 }), []);
    expect(opt.update(frame(25), []).self.action).toBe('idle');
    expect(starts(opt.update(frame(26, { pressed: { skill1: true } }), []).events)).toHaveLength(0);
    opt.update(frame(40), []);
    expect(opt.counts.rejected).toBe(1);
    expect(starts(opt.update(frame(41, { pressed: { skill1: true } }), []).events)).toHaveLength(1);
  });

  it('starts the cooldown sweep at the press and rolls it back with the start', () => {
    const opt = new OptimisticActions();
    const pressed = opt.update(frame(0, { pressed: { skill1: true }, confirmWithin: 20 }), []);
    expect(pressed.started).toMatchObject({ simTick: 100, outcome: 'pending' });
    expect(opt.cooldowns(100).skill1).toBeCloseTo(150 / 30);
    expect(opt.cooldowns(110).skill1).toBeCloseTo(140 / 30);
    opt.update(frame(20), []);
    expect(pressed.started?.outcome).toBe('rejected');
    expect(opt.cooldowns(120)).toEqual({});
  });

  it('marks a confirmed start', () => {
    const opt = new OptimisticActions();
    const { started } = opt.update(frame(0, { pressed: { dodge: true }, moveX: 1 }), []);
    const echo: CombatEvent = { type: 'skillStart', tick: 100, caster: 'pl_me', skillId: 'move.dodge', x: 0, z: 0, facing: 0 };
    opt.update(frame(3), [echo]);
    expect(started).toMatchObject({ outcome: 'confirmed', facing: Math.PI / 2 });
    expect(opt.cooldowns(103).dodge).toBeCloseTo(21 / 30);
  });

  it('still swallows an echo that arrives after the deadline', () => {
    const opt = new OptimisticActions();
    opt.update(frame(0, { pressed: { attack: true }, confirmWithin: 5 }), []);
    opt.update(frame(6), []);
    const echo: CombatEvent = {
      type: 'skillStart',
      tick: 112,
      caster: 'pl_me',
      skillId: 'sword.basic1',
      x: 0,
      z: 0,
      facing: 0,
    };
    expect(opt.update(frame(12), [echo]).events).toEqual([]);
  });
});
