import type { MovementInput, MovementState } from '../movement';
import type { StateHistory } from './history';
import type { PvpMode } from './hostility';
import type { Rng } from './rng';
import type { SkillDef } from './skills';
import type { EntityStats } from './stats';
import type {
  ActionState,
  CombatButton,
  CombatEntityView,
  CombatEvent,
  EntityId,
  EntityKind,
  GroundShape,
  SkillId,
  Team,
} from './types';
import type { Walkable } from './walkable';

export interface TickContext {
  readonly now: number;
  readonly events: CombatEvent[];
  readonly actors: ReadonlyMap<EntityId, Actor>;
  readonly rng: Rng;
  readonly walkable: Walkable | undefined;
  readonly pvp: PvpMode | undefined;
}

export interface Intent extends MovementInput {
  aimX: number;
  aimZ: number;
  press: CombatButton | undefined;
  viewTick: number | undefined;
}

export interface Telegraph {
  shape: GroundShape;
  remaining: number;
  total: number;
}

export interface Actor {
  readonly id: EntityId;
  readonly spawnSerial: number;
  readonly team: Team;
  readonly kind: EntityKind;
  readonly faction: string | undefined;
  readonly stats: EntityStats;
  readonly view: CombatEntityView;
  readonly intent: Intent;
  readonly history: StateHistory;

  movement: MovementState;
  hp: number;
  action: ActionState;
  actionStartTick: number;

  skill: SkillDef | undefined;
  castDirX: number;
  castDirZ: number;
  castFacing: number;
  rootMotionThisTick: number;
  hitTargetsPerHitbox: Set<EntityId>[];
  telegraph: Telegraph | undefined;

  ccEndTick: number;
  knockbackDirX: number;
  knockbackDirZ: number;
  knockbackDistance: number;
  knockbackStartTick: number;

  thunderMarks: number;
  thunderMarksExpireTick: number;
  poise: number;
  lastPoiseDamageTick: number;
  stunRepeats: number;
  stunRepeatsExpireTick: number;

  slotReadyTick: Record<CombatButton, number>;
  bufferedPress: CombatButton | undefined;
  bufferedTick: number;
  bufferedAimX: number;
  bufferedAimZ: number;
  bufferedMoveX: number;
  bufferedMoveZ: number;
  comboNextSkill: SkillId | undefined;
  comboExpireTick: number;

  removeAtTick: number;

  aiNextAttackTick: number;
  overlapPushX: number;
  overlapPushZ: number;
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
  it.viewTick = undefined;
  return it;
}
