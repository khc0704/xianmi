import { describe, expect, it } from 'vitest';
import type { CombatView, EntityEnter, EntityView } from '@xianmi/shared/protocol';
import { RemoteEntities } from './interpolation';

function view(h: number, x: number, extra: Partial<EntityView> = {}): EntityView {
  return { h, x, z: 0, altitude: 0, facing: 0, mode: 'ground', vx: 0, vz: 0, ...extra };
}

function combat(h: number, extra: Partial<CombatView> = {}): CombatView {
  return { h, hp: 1000, maxHp: 1000, action: 'idle', as: 0, marks: 0, ...extra };
}

function ent(h: number, x: number, extra: Partial<EntityEnter> = {}, v: Partial<EntityView> = {}): EntityEnter {
  return { id: `e${h}`, kind: 'cultivator', team: 'player', name: 'A', view: view(h, x, v), combat: combat(h), ...extra };
}

describe('RemoteEntities', () => {
  it('interpolates between snapshots', () => {
    const r = new RemoteEntities();
    r.enter(10, [ent(1, 0, {}, { vx: 6 })]);
    r.snapshot(12, [view(1, 0.4, { vx: 6 })]);
    r.snapshot(14, [view(1, 0.8, { vx: 6 })]);
    expect(r.sample(11)[0]!.movement.x).toBeCloseTo(0.2, 12);
    expect(r.sample(13.5)[0]!.movement.x).toBeCloseTo(0.7, 12);
  });

  it('an entity absent from a snapshot holds still instead of gliding toward its next update', () => {
    const r = new RemoteEntities();
    r.enter(10, [ent(1, 5)]);
    for (let t = 12; t <= 30; t += 2) r.snapshot(t, []);
    r.snapshot(32, [view(1, 5.4, { vx: 6 })]);
    expect(r.sample(20)[0]!.movement.x).toBe(5);
    expect(r.sample(30)[0]!.movement.x).toBe(5);
    expect(r.sample(31)[0]!.movement.x).toBeCloseTo(5.2, 12);
  });

  it('extrapolates briefly past the newest sample, then holds', () => {
    const r = new RemoteEntities({ maxExtrapolationTicks: 3 });
    r.enter(10, [ent(1, 0, {}, { vx: 3 })]);
    expect(r.sample(11)[0]!.movement.x).toBeCloseTo(0.1, 12);
    expect(r.sample(100)[0]!.movement.x).toBeCloseTo(0.3, 12);
  });

  it('turns the short way round', () => {
    const r = new RemoteEntities();
    r.enter(0, [ent(1, 0, {}, { facing: 3.1 })]);
    r.snapshot(2, [view(1, 0, { facing: -3.1 })]);
    const f = r.sample(1)[0]!.movement.facing;
    expect(Math.abs(Math.abs(f) - Math.PI)).toBeLessThan(0.01);
  });

  it('removes a leaving entity once the render time reaches the leave tick', () => {
    const r = new RemoteEntities();
    r.enter(10, [ent(1, 0)]);
    r.leave(20, [1]);
    expect(r.sample(19).length).toBe(1);
    expect(r.idOf(1)).toBe('e1');
    expect(r.sample(20).length).toBe(0);
    expect(r.size).toBe(0);
  });

  it('a re-entering entity replaces its old record', () => {
    const r = new RemoteEntities();
    r.enter(10, [ent(1, 0)]);
    r.leave(20, [1]);
    r.enter(24, [ent(1, 9)]);
    expect(r.sample(30)[0]!.movement.x).toBe(9);
  });

  it('combat state follows the render tick: actionTime from the start tick, skill phase, telegraph countdown', () => {
    const r = new RemoteEntities();
    r.enter(100, [ent(1, 0, { kind: 'stoneGolem', team: 'enemy', name: '' })]);
    const shape = { kind: 'circle' as const, x: 1, z: 2, radius: 3 };
    r.snapshot(104, [], [combat(1, { action: 'cast', skillId: 'golem.slam', as: 103, telegraph: { shape, ticks: 30 }, poise: 50, maxPoise: 80 })]);
    r.snapshot(110, [], [combat(1, { hp: 700, action: 'hitstun', as: 109 })]);
    const before = r.sample(103.5)[0]!;
    expect(before.action).toBe('idle');
    const a = r.sample(106)[0]!;
    expect(a).toMatchObject({ kind: 'stoneGolem', team: 'enemy', action: 'cast', skillId: 'golem.slam', poise: 50, maxPoise: 80 });
    expect(a.actionTime).toBeCloseTo(3 / 30, 12);
    expect(a.skillPhase).toBe('windup');
    expect(a.telegraph!.remaining).toBeCloseTo(27 / 30, 12);
    expect(a.telegraph!.total).toBeCloseTo(1, 12);
    expect(a.hostile).toBe(true);
    const b = r.sample(111)[0]!;
    expect(b).toMatchObject({ hp: 700, action: 'hitstun' });
    expect(b.skillId).toBeUndefined();
    expect(b.telegraph).toBeUndefined();
  });

  it('a respawn cuts interpolation so the body does not glide across the map', () => {
    const r = new RemoteEntities();
    r.enter(10, [ent(1, 0)]);
    r.snapshot(12, [view(1, 1)]);
    r.respawned(1, 13);
    r.snapshot(14, [view(1, 50)]);
    expect(r.sample(12.5)[0]!.movement.x).toBe(50);
  });

  it('a reduced update rate interpolates across skipped snapshots, holds only on due ones, and renders a little later', () => {
    const r = new RemoteEntities();
    r.ticksPerSnapshot = 2;
    r.enter(10, [ent(1, 0, {}, { vx: 6 })]);
    r.snapshot(12, [], [], [{ h: 1, every: 3 }]);
    r.snapshot(14, []);
    r.snapshot(16, [view(1, 1.2, { vx: 6 })]);
    expect(r.sample(17)[0]!.movement.x).toBeCloseTo(0.6, 12);
    r.snapshot(18, []);
    r.snapshot(20, []);
    r.snapshot(22, []);
    expect(r.sample(26)[0]!.movement.x).toBeCloseTo(1.2, 12);

    const flat = new RemoteEntities();
    flat.enter(10, [ent(1, 0, {}, { vx: 6 })]);
    flat.snapshot(12, []);
    flat.snapshot(14, []);
    flat.snapshot(16, [view(1, 1.2, { vx: 6 })]);
    expect(flat.sample(13)[0]!.movement.x).toBe(0);
  });

  it('a rate change on a known entity eases the extra render delay instead of jumping', () => {
    const r = new RemoteEntities({ delaySlewPerSample: 0.5 });
    r.ticksPerSnapshot = 2;
    r.enter(0, [ent(1, 0, {}, { vx: 3 })]);
    for (let t = 2; t <= 40; t += 2) r.snapshot(t, [view(1, t / 10, { vx: 3 })]);
    r.snapshot(42, [view(1, 4.2, { vx: 3 })], [], [{ h: 1, every: 3 }]);
    const xs = [30, 31, 32, 33, 34, 35, 36, 37, 38, 39, 40].map((t) => r.sample(t)[0]!.movement.x);
    const steps = xs.slice(1).map((x, i) => x - xs[i]!);
    expect(Math.min(...steps)).toBeGreaterThan(0);
    expect(xs.at(-1)).toBeCloseTo(3.6, 9);
  });

  it('mode changes restart modeTime; hostility is delegated', () => {
    const r = new RemoteEntities();
    r.hostility = (v) => v.faction !== 'azure';
    r.enter(10, [ent(1, 0, { faction: 'azure' }), ent(2, 0, { faction: 'crimson' })]);
    r.snapshot(12, [view(1, 0, { mode: 'takeoff' })]);
    const [a, b] = r.sample(15);
    expect(a!.movement.mode).toBe('takeoff');
    expect(a!.movement.modeTime).toBeCloseTo(3 / 30, 12);
    expect(a!.hostile).toBe(false);
    expect(b!.hostile).toBe(true);
    expect(b!.faction).toBe('crimson');
  });
});
