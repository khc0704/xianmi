import { describe, expect, it } from 'vitest';
import { createMovementState, type CombatEntityView } from '@xianmi/shared';
import { EntityHistory } from './entity-history';

function view(x: number, extra: Partial<CombatEntityView> = {}): CombatEntityView {
  return {
    id: 'e',
    team: 'enemy',
    kind: 'inkling',
    movement: { ...createMovementState(x, 0), vx: x },
    hp: 100,
    maxHp: 100,
    action: 'move',
    actionTime: 0,
    thunderMarks: 0,
    invulnerable: false,
    ...extra,
  };
}

describe('EntityHistory', () => {
  it('interpolates continuous values between ticks', () => {
    const h = new EntityHistory();
    h.push(10, view(0));
    h.push(11, view(1));
    const s = h.sample(10.25)!;
    expect(s.x).toBeCloseTo(0.25, 12);
    expect(s.vx).toBeCloseTo(0.25, 12);
  });

  it('takes discrete state from the older snapshot', () => {
    const h = new EntityHistory();
    h.push(1, view(0, { hp: 100, action: 'move' }));
    h.push(2, view(0, { hp: 60, action: 'hitstun' }));
    const s = h.sample(1.9)!;
    expect(s.hp).toBe(100);
    expect(s.action).toBe('move');
    expect(h.sample(2)!.hp).toBe(60);
  });

  it('clamps outside the stored range', () => {
    const h = new EntityHistory();
    h.push(5, view(2));
    h.push(6, view(3));
    expect(h.sample(0)!.x).toBe(2);
    expect(h.sample(99)!.x).toBe(3);
    expect(new EntityHistory().sample(1)).toBeUndefined();
  });

  it('turns the short way round across ±π', () => {
    const h = new EntityHistory();
    const a = view(0);
    const b = view(0);
    a.movement.facing = Math.PI - 0.1;
    b.movement.facing = -Math.PI + 0.1;
    h.push(0, a);
    h.push(1, b);
    expect(Math.abs(h.sample(0.5)!.facing)).toBeCloseTo(Math.PI, 9);
  });

  it('copies views so in-place sim mutation does not rewrite history', () => {
    const h = new EntityHistory();
    const v = view(0);
    h.push(0, v);
    v.movement.x = 50;
    v.hp = 1;
    expect(h.sample(0)!.x).toBe(0);
    expect(h.sample(0)!.hp).toBe(100);
  });

  it('keeps at most `capacity` ticks and replaces a re-pushed tick', () => {
    const h = new EntityHistory(4);
    for (let t = 0; t < 10; t++) h.push(t, view(t));
    expect(h.size).toBe(4);
    h.push(9, view(100));
    expect(h.size).toBe(4);
    expect(h.latest!.movement.x).toBe(100);
  });
});
