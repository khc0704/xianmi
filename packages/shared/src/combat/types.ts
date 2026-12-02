// Combat simulation — public contract (director-owned).
// The sim is pure and deterministic and runs at MOVEMENT.tickRate on both client and server.
// It only *emits events*; presentation (hitstop, shake, VFX, SFX, numbers) only *consumes* them
// (docs/combat.md, D-013, D-015). Adding optional fields is fine; changing existing ones is a
// director decision because client presentation, server and tests all depend on them.
import type { MovementInput, MovementState } from '../movement';

/** Globally unique entity id (D-006). The sim derives ids from `CombatWorldOptions.idPrefix`. */
export type EntityId = string;

export type Team = 'player' | 'enemy';

export type ElementKind = 'none' | 'thunder' | 'fire' | 'water' | 'wind' | 'wood' | 'earth';

/** 小墨妖 (swarm fodder) and 石魈 (elite with poise). */
export type EnemyKind = 'inkling' | 'stoneGolem';

export type EntityKind = 'cultivator' | EnemyKind;

/** Skill ids are data keys, e.g. 'sword.basic1', 'thunder.dashSlash', 'thunder.heavenCall'. */
export type SkillId = string;

/** Presentation weight class of a hit; the client maps it to hitstop/shake (docs/combat.md §5). */
export type HitWeight = 'light' | 'medium' | 'heavy' | 'burst';

export type ActionState =
  'idle' | 'move' | 'cast' | 'dodge' | 'hitstun' | 'knockdown' | 'stunned' | 'dead';

export type SkillPhase = 'windup' | 'active' | 'recovery';

/** Player slot buttons. Mobile and desktop map onto the same slots. */
export type CombatButton = 'attack' | 'skill1' | 'skill2' | 'dodge';

export interface CombatInput {
  move: MovementInput;
  /**
   * Desired aim direction on the world XZ plane (any length; zero = no explicit aim, the sim
   * auto-targets the nearest enemy in a forward cone, else uses facing).
   */
  aimX: number;
  aimZ: number;
  /** Buttons pressed (edge-triggered) since the previous tick. The sim buffers them ~150 ms. */
  pressed: Partial<Record<CombatButton, boolean>>;
}

/**
 * Ground-plane shape for telegraphs (and debugging hitboxes). x/z = circle centre, arc apex, rect
 * centre; `facing` as in MovementState (0 = +Z); arc `angle` is the full opening angle (rad).
 */
export type GroundShape =
  | { kind: 'circle'; x: number; z: number; radius: number }
  | { kind: 'arc'; x: number; z: number; facing: number; radius: number; angle: number }
  | { kind: 'rect'; x: number; z: number; facing: number; length: number; width: number };

/** Read-only view of one entity, as the client presentation (and later the network) sees it. */
export interface CombatEntityView {
  id: EntityId;
  team: Team;
  kind: EntityKind;
  movement: MovementState;
  hp: number;
  maxHp: number;
  action: ActionState;
  /** Set while action is 'cast' or 'dodge'. */
  skillId?: SkillId;
  skillPhase?: SkillPhase;
  /** Seconds since the current action started. */
  actionTime: number;
  /** 雷印 stacks, 0..3. */
  thunderMarks: number;
  /** Elite poise (破防值); absent on entities without poise. */
  poise?: number;
  maxPoise?: number;
  invulnerable: boolean;
  /** Remaining cooldown (s) per slot; players only. */
  cooldowns?: Partial<Record<CombatButton, number>>;
  /** Active ground warning of an incoming enemy attack. */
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
      /** Impact point on the ground plane. */
      x: number;
      z: number;
      /** Knockback direction (unit) and distance (m). */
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
  /** Seed for the sim's internal RNG (crits, AI variation). Same seed + inputs = same result. */
  seed: number;
  /** Prefix for generated entity ids, e.g. the zone/room id; keeps ids globally unique. */
  idPrefix: string;
  /**
   * Walkable ground. `distanceToEdge` is a signed distance, positive inside. Grounded entities are
   * kept ~0.5 m inside the edge; airborne ones are not clamped. Omit for an unbounded plane.
   */
  walkable?: { distanceToEdge(x: number, z: number): number };
}
