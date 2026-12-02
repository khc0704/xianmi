import { describe, expect, it } from 'vitest';
import type { CombatEvent } from '@xianmi/shared';
import { combatTexts } from './combat-text';

const hit = (extra: Partial<Extract<CombatEvent, { type: 'hit' }>>): CombatEvent => ({
  type: 'hit',
  tick: 0,
  attacker: 'p',
  target: 'e',
  skillId: 'sword.basic1',
  damage: 41.6,
  crit: false,
  element: 'none',
  weight: 'light',
  x: 1,
  z: 2,
  dirX: 1,
  dirZ: 0,
  knockback: 0,
  ...extra,
});

describe('combatTexts', () => {
  it('styles hits by who was struck, crit and weight', () => {
    const out = combatTexts(
      [
        hit({}),
        hit({ weight: 'heavy' }),
        hit({ crit: true, weight: 'heavy' }),
        hit({ attacker: 'e', target: 'p' }),
        hit({ element: 'thunder', weight: 'heavy' }),
        hit({ element: 'thunder', crit: true }),
        hit({ element: 'thunder', attacker: 'e', target: 'p' }),
      ],
      'p',
    );
    expect(out.map((t) => t.style)).toEqual([
      'normal',
      'heavy',
      'crit',
      'hurt',
      'thunder',
      'crit',
      'hurt',
    ]);
    expect(out[0]!.text).toBe('42');
    expect(out[0]).toMatchObject({ x: 1, z: 2, target: 'e' });
  });

  it('labels thunder bursts, poise breaks, evades and stuns', () => {
    const out = combatTexts(
      [
        { type: 'thunderBurst', tick: 0, target: 'e', attacker: 'p', damage: 300, x: 0, z: 0 },
        { type: 'poiseBreak', tick: 0, target: 'g' },
        { type: 'evade', tick: 0, target: 'p', attacker: 'e' },
        { type: 'stun', tick: 0, target: 'e', duration: 1 },
      ],
      'p',
    );
    expect(out.map((t) => t.style)).toEqual(['burst', 'break', 'evade', 'stun']);
    expect(out[0]!.caption).toBeTruthy();
    expect(out[0]!.text).toBe('300');
    expect(out.slice(1).every((t) => t.x === undefined && t.text.length > 0)).toBe(true);
  });

  it('skips zero-damage hits and events without text', () => {
    const out = combatTexts(
      [
        hit({ damage: 0 }),
        { type: 'spawn', tick: 0, id: 'e', kind: 'inkling', x: 0, z: 0 },
        { type: 'thunderMark', tick: 0, target: 'e', stacks: 1 },
      ],
      'p',
    );
    expect(out).toEqual([]);
  });
});
