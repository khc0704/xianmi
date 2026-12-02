// Public combat contract (director-owned). Semantics: docs/tech/combat-sim.md「介面合約」.
import type { MovementInput, MovementState } from '../movement';

export type EntityId = string;

export type Team = 'player' | 'enemy';

export type ElementKind = 'none' | 'thunder' | 'fire' | 'water' | 'wind' | 'wood' | 'earth';

export type EnemyKind = 'inkling' | 'stoneGolem';

export type EntityKind = 'cultivator' | EnemyKind;

export type SkillId = string;

export type HitWeight = 'light' | 'medium' | 'heavy' | 'burst';

export type ActionState =
  'idle' | 'move' | 'cast' | 'dodge' | 'hitstun' | 'knockdown' | 'stunned' | 'dead';

export type SkillPhase = 'windup' | 'active' | 'recovery';

export type CombatButton = 'attack' | 'skill1' | 'skill2' | 'dodge';

export interface CombatInput {
  move: MovementInput;
  /** Zero = no explicit aim. */
  aimX: number;
  aimZ: number;
  /** Edge-triggered since the previous tick. */
  pressed: Partial<Record<CombatButton, boolean>>;
  /** Tick of the state the client was showing other entities at. */
  viewTick?: number;
}

/** x/z: circle centre, arc apex, rect centre. */
export type GroundShape =
  | { kind: 'circle'; x: number; z: number; radius: number }
  | { kind: 'arc'; x: number; z: number; facing: number; radius: number; angle: number }
  | { kind: 'rect'; x: number; z: number; facing: number; length: number; width: number };

export interface CombatEntityView {
  id: EntityId;
  team: Team;
  kind: EntityKind;
  faction?: string;
  movement: MovementState;
  hp: number;
  maxHp: number;
  action: ActionState;
  skillId?: SkillId;
  skillPhase?: SkillPhase;
  /** Seconds since the action started. */
  actionTime: number;
  thunderMarks: number;
  poise?: number;
  maxPoise?: number;
  invulnerable: boolean;
  /** Seconds until usable. */
  cooldowns?: Partial<Record<CombatButton, number>>;
  telegraph?: { shape: GroundShape; remaining: number; total: number };
}

export type CombatEvent =
  | { type: 'spawn'; tick: number; id: EntityId; kind: EntityKind; x: number; z: number }
  | {
      type: 'skillStart';
      tick: number;
      caster: EntityId;
      skillId: SkillId;
      x: number;
      z: number;
      facing: number;
    }
  | {
      type: 'hit';
      tick: number;
      attacker: EntityId;
      target: EntityId;
      skillId: SkillId;
      damage: number;
      crit: boolean;
      element: ElementKind;
      weight: HitWeight;
      /** Impact point. */
      x: number;
      z: number;
      dirX: number;
      dirZ: number;
      knockback: number;
    }
  | { type: 'evade'; tick: number; target: EntityId; attacker: EntityId }
  | { type: 'thunderMark'; tick: number; target: EntityId; stacks: number }
  | {
      type: 'thunderBurst';
      tick: number;
      target: EntityId;
      attacker: EntityId;
      damage: number;
      x: number;
      z: number;
    }
  | { type: 'stun'; tick: number; target: EntityId; duration: number }
  | { type: 'poiseBreak'; tick: number; target: EntityId }
  | { type: 'telegraph'; tick: number; caster: EntityId; shape: GroundShape; duration: number }
  | { type: 'death'; tick: number; target: EntityId; kind: EntityKind; x: number; z: number };

export interface CombatWorldOptions {
  seed: number;
  idPrefix: string;
  /** Signed distance to the edge, positive inside. */
  walkable?: { distanceToEdge(x: number, z: number): number };
  pvp?: { mode: 'duel' | 'teams' };
}
