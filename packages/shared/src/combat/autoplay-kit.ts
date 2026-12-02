import type { CombatButton } from './types';

/** Every listed field must hold; predictions aim the skill at the current target. */
export interface AutoplayCondition {
  readonly minHits?: number;
  readonly minMarkedHits?: number;
  readonly minEliteMarks?: number;
  readonly hitsTarget?: boolean;
  readonly eliteTarget?: boolean;
  readonly minTargetDistance?: number;
}

export interface AutoplaySkillRule {
  readonly slot: CombatButton;
  /** Used when any condition holds. */
  readonly when: readonly AutoplayCondition[];
}

export interface AutoplayKit {
  readonly combo: CombatButton;
  /** Preference order; each needs root motion or invulnerability frames to be useful. */
  readonly escapes: readonly CombatButton[];
  /** Priority order, checked before the combo. */
  readonly skills: readonly AutoplaySkillRule[];
}

export const SWORD_THUNDER_AUTOPLAY: AutoplayKit = {
  combo: 'attack',
  escapes: ['dodge', 'skill1'],
  skills: [
    { slot: 'skill2', when: [{ minMarkedHits: 2 }, { minEliteMarks: 2 }, { minHits: 4 }] },
    {
      slot: 'skill1',
      when: [
        { hitsTarget: true, minTargetDistance: 4 },
        { hitsTarget: true, minHits: 2 },
        { hitsTarget: true, eliteTarget: true },
      ],
    },
  ],
};
