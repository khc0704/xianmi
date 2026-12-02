// Combat animation state passed to character/enemy visuals (contract owned by the director).
// It is a superset of CharacterAnimState, so it can be passed to any CharacterVisual.update().
import type { ActionState, SkillId, SkillPhase } from '@xianmi/shared';
import type { CharacterAnimState } from './characters';

export interface CombatAnimState extends CharacterAnimState {
  action: ActionState;
  skillId?: SkillId;
  skillPhase?: SkillPhase;
  /** Seconds since the current action started (already frozen during hitstop by the caller). */
  actionTime: number;
  /** 0..1 white hit-flash intensity, driven by the client hit-feel controller. */
  hitFlash: number;
  /** 雷印 stacks 0..3 (show runes on the body). */
  thunderMarks: number;
  /** Remaining health 0..1. */
  hp01: number;
}
