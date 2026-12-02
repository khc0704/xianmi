// Combat world API (contract owned by the director; internals owned by the combat engineer).
// STUB: movement only — players move, enemies stand still, no skills/hits yet. The combat engineer
// replaces the internals; the exported function signatures are the contract.
import { createMovementState, sanitizeMovementInput, stepMovement, MOVEMENT_DT } from '../movement';
import type {
  CombatEntityView,
  CombatEvent,
  CombatInput,
  CombatWorldOptions,
  EnemyKind,
  EntityId,
} from './types';

/** Mutable world state. Treat as opaque outside `combat/`; read entities through the views. */
export interface CombatWorld {
  readonly options: CombatWorldOptions;
  tick: number;
  nextId: number;
  entities: Map<EntityId, CombatEntityView>;
  pendingEvents: CombatEvent[];
}

export function createCombatWorld(options: CombatWorldOptions): CombatWorld {
  return { options, tick: 0, nextId: 1, entities: new Map(), pendingEvents: [] };
}

function newId(world: CombatWorld): EntityId {
  return `${world.options.idPrefix}:${world.nextId++}`;
}

export function spawnPlayer(
  world: CombatWorld,
  opts: { id?: EntityId; x: number; z: number },
): EntityId {
  const id = opts.id ?? newId(world);
  world.entities.set(id, {
    id,
    team: 'player',
    kind: 'cultivator',
    movement: createMovementState(opts.x, opts.z),
    hp: 1000,
    maxHp: 1000,
    action: 'idle',
    actionTime: 0,
    thunderMarks: 0,
    invulnerable: false,
    cooldowns: {},
  });
  world.pendingEvents.push({
    type: 'spawn',
    tick: world.tick,
    id,
    kind: 'cultivator',
    x: opts.x,
    z: opts.z,
  });
  return id;
}

export function spawnEnemy(world: CombatWorld, kind: EnemyKind, x: number, z: number): EntityId {
  const id = newId(world);
  const maxHp = kind === 'stoneGolem' ? 2400 : 160;
  world.entities.set(id, {
    id,
    team: 'enemy',
    kind,
    movement: createMovementState(x, z),
    hp: maxHp,
    maxHp,
    action: 'idle',
    actionTime: 0,
    thunderMarks: 0,
    invulnerable: false,
    ...(kind === 'stoneGolem' ? { poise: 300, maxPoise: 300 } : {}),
  });
  world.pendingEvents.push({ type: 'spawn', tick: world.tick, id, kind, x, z });
  return id;
}

export function removeEntity(world: CombatWorld, id: EntityId): void {
  world.entities.delete(id);
}

export function getEntity(world: CombatWorld, id: EntityId): CombatEntityView | undefined {
  return world.entities.get(id);
}

export function getEntities(world: CombatWorld): Iterable<CombatEntityView> {
  return world.entities.values();
}

/** Advance exactly one tick (MOVEMENT_DT). Returns the events produced during this tick. */
export function stepCombat(
  world: CombatWorld,
  inputs: ReadonlyMap<EntityId, CombatInput>,
): CombatEvent[] {
  const events = world.pendingEvents;
  world.pendingEvents = [];
  for (const e of world.entities.values()) {
    const input = inputs.get(e.id);
    const move = input
      ? sanitizeMovementInput(input.move)
      : { moveX: 0, moveZ: 0, toggleFlight: false };
    e.movement = stepMovement(e.movement, move, MOVEMENT_DT);
    const moving = e.movement.vx !== 0 || e.movement.vz !== 0;
    e.action = moving ? 'move' : 'idle';
  }
  world.tick++;
  return events;
}
