import { describe, expect, it } from 'vitest';
import type { EntityView } from '@xianmi/shared/protocol';
import { RemoteEntities } from './interpolation';

function view(h: number, x: number, extra: Partial<EntityView> = {}): EntityView {
  return { h, x, z: 0, altitude: 0, facing: 0, mode: 'ground', vx: 0, vz: 0, ...extra };
}

describe('RemoteEntities', () => {
  it('interpolates between snapshots', () => {
    const r = new RemoteEntities();
    r.enter(10, [{ id: 'a', kind: 'player', name: 'A', view: view(1, 0, { vx: 6 }) }]);
    r.snapshot(12, [view(1, 0.4, { vx: 6 })]);
    r.snapshot(14, [view(1, 0.8, { vx: 6 })]);
    expect(r.sample(11)[0]!.x).toBeCloseTo(0.2, 12);
    expect(r.sample(13.5)[0]!.x).toBeCloseTo(0.7, 12);
  });

  it('an entity absent from a snapshot holds still instead of gliding toward its next update', () => {
    const r = new RemoteEntities();
    r.enter(10, [{ id: 'a', kind: 'player', name: 'A', view: view(1, 5) }]);
    for (let t = 12; t <= 30; t += 2) r.snapshot(t, []);
    r.snapshot(32, [view(1, 5.4, { vx: 6 })]);
    expect(r.sample(20)[0]!.x).toBe(5);
    expect(r.sample(30)[0]!.x).toBe(5);
    expect(r.sample(31)[0]!.x).toBeCloseTo(5.2, 12);
  });

  it('extrapolates briefly past the newest sample, then holds', () => {
    const r = new RemoteEntities({ maxExtrapolationTicks: 3 });
    r.enter(10, [{ id: 'a', kind: 'player', name: 'A', view: view(1, 0, { vx: 3 }) }]);
    expect(r.sample(11)[0]!.x).toBeCloseTo(0.1, 12);
    expect(r.sample(100)[0]!.x).toBeCloseTo(0.3, 12);
  });

  it('turns the short way round', () => {
    const r = new RemoteEntities();
    r.enter(0, [{ id: 'a', kind: 'player', name: 'A', view: view(1, 0, { facing: 3.1 }) }]);
    r.snapshot(2, [view(1, 0, { facing: -3.1 })]);
    const f = r.sample(1)[0]!.facing;
    expect(Math.abs(Math.abs(f) - Math.PI)).toBeLessThan(0.01);
  });

  it('removes a leaving entity once the render time reaches the leave tick', () => {
    const r = new RemoteEntities();
    r.enter(10, [{ id: 'a', kind: 'player', name: 'A', view: view(1, 0) }]);
    r.leave(20, [1]);
    expect(r.sample(19).length).toBe(1);
    expect(r.sample(20).length).toBe(0);
    expect(r.size).toBe(0);
  });

  it('a re-entering entity replaces its old record', () => {
    const r = new RemoteEntities();
    r.enter(10, [{ id: 'a', kind: 'player', name: 'A', view: view(1, 0) }]);
    r.leave(20, [1]);
    r.enter(24, [{ id: 'a', kind: 'player', name: 'A', view: view(1, 9) }]);
    expect(r.sample(30)[0]!.x).toBe(9);
  });
});
