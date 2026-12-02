// Internal entity record of the combat sim (combat engineer). Not part of the public contract:
// outside `combat/`, read entities through CombatEntityView (getEntity / getEntities).
import type { MovementInput, MovementState } from '../movement';
import type { SkillDef } from './skills';
import type { EntityStats } from './stats';
import type {
  ActionState,
  CombatButton,
  CombatEntityView,
  EntityId,
  EntityKind,
  GroundShape,
  SkillId,
  Team,
} from './types';

/** Sanitised per-tick intent; players' CombatInput and the enemy AI both produce this. */
export interface Intent extends MovementInput {
  /** Unit aim vector, or 0,0 for "no explicit aim". */
  aimX: number;
  aimZ: number;
  /** Highest-priority button pressed this tick (dodge > skill2 > skill1 > attack). */
  press: CombatButton | undefined;
}

export interface Actor {
  readonly id: EntityId;
  /** Spawn order (also the sim's iteration order). */
  readonly serial: number;
  readonly team: Team;
  readonly kind: EntityKind;
  readonly stats: EntityStats;
  /** Live view handed out by getEntity / getEntities; synced at the end of every step. */
  readonly view: CombatEntityView;
  /** Reused intent buffer for the current tick. */
  readonly intent: Intent;

  m: MovementState;
  hp: number;
  action: ActionState;
  /** Tick the current action started on (actionTime = (tick - actionStart) / 30). */
  actionStart: number;

  // --- current skill (set iff action is 'cast' or 'dodge') ---
  skill: SkillDef | undefined;
  /** Cast direction (unit), locked at cast start, and the facing derived from it. */
  dirX: number;
  dirZ: number;
  castFacing: number;
  /** Root-motion distance moved this tick (swept hitboxes). */
  moved: number;
  /** Per-hitbox set of targets already hit (or evaded) by this cast. */
  hitSets: Set<EntityId>[];
  telegraph: { shape: GroundShape; remaining: number; total: number } | undefined;

  // --- crowd control / knockback ---
  /** hitstun / stunned / knockdown last until this tick (free again on it). */
  ccEnd: number;
  kbX: number;
  kbZ: number;
  kbDist: number;
  kbStart: number;

  // --- 雷印 / poise ---
  marks: number;
  markExpire: number;
  poise: number;
  poiseHitTick: number;

  // --- input ---
  /** Tick on which each slot is usable again. */
  cooldownReady: Record<CombatButton, number>;
  buf: CombatButton | undefined;
  bufTick: number;
  bufAimX: number;
  bufAimZ: number;
  bufMoveX: number;
  bufMoveZ: number;
  comboNext: SkillId | undefined;
  comboExpire: number;

  /** Tick on which a corpse is removed; -1 = never (players). */
  removeAt: number;

  // --- AI ---
  aiNextAttack: number;
  /** Per-entity separation direction used when two enemies sit exactly on top of each other. */
  sepX: number;
  sepZ: number;
}

export const CC_PRIORITY: Readonly<Partial<Record<ActionState, number>>> = {
  hitstun: 1,
  stunned: 2,
  knockdown: 3,
};

export function isFree(a: Actor): boolean {
  return a.action === 'idle' || a.action === 'move';
}

export function clearIntent(it: Intent): Intent {
  it.moveX = 0;
  it.moveZ = 0;
  it.toggleFlight = false;
  it.aimX = 0;
  it.aimZ = 0;
  it.press = undefined;
  return it;
}
