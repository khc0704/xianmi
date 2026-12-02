// Combat world API (contract owned by the director; internals owned by the combat engineer).
// Pipeline, event order and tuning: docs/tech/combat-sim.md.
import { MOVEMENT, createMovementState } from '../movement';
import { clearIntent, type Actor, type Intent, type TickContext } from './actor';
import { ticksIntoAction, updateActor } from './actions';
import { thinkEnemy } from './ai';
import { toGroundShape } from './geometry';
import { createStateHistory, recordState } from './history';
import { isInvulnerable, placeHitbox, resolveHits } from './hits';
import { isHostile, pvpModeOf } from './hostility';
import { BUTTONS_BY_PRIORITY, readIntent } from './input';
import { createRng, rngIntInclusive, type Rng } from './rng';
import { separateBodies } from './separation';
import { skillPhaseAt } from './skills';
import { COMBAT, ENTITY_STATS } from './stats';
import type {
  CombatEntityView,
  CombatEvent,
  CombatInput,
  CombatWorldOptions,
  EnemyKind,
  EntityId,
  EntityKind,
  GroundShape,
  SkillId,
  Team,
} from './types';

export { sanitizeCombatInput } from './input';

/** Mutable world state. Treat as opaque outside `combat/`; read entities through the views. */
export interface CombatWorld {
  readonly options: CombatWorldOptions;
  tick: number;
  nextId: number;
  entities: Map<EntityId, CombatEntityView>;
  pendingEvents: CombatEvent[];
  actors: Map<EntityId, Actor>;
  rng: Rng;
  nextSpawnSerial: number;
}

const TICK_RATE = MOVEMENT.tickRate;
const GOLDEN_ANGLE = 2.399963229728653;
const FIRST_ENEMY_ATTACK_JITTER_TICKS = 20;

export function createCombatWorld(options: CombatWorldOptions): CombatWorld {
  return {
    options,
    tick: 0,
    nextId: 1,
    entities: new Map(),
    pendingEvents: [],
    actors: new Map(),
    rng: createRng(options.seed),
    nextSpawnSerial: 0,
  };
}

function newId(world: CombatWorld): EntityId {
  let id: EntityId;
  do id = `${world.options.idPrefix}:${world.nextId++}`;
  while (world.actors.has(id));
  return id;
}

/** Re-using an existing id replaces that entity. */
export function spawnPlayer(
  world: CombatWorld,
  opts: { id?: EntityId; x: number; z: number; faction?: string },
): EntityId {
  const id = opts.id ?? newId(world);
  if (world.actors.has(id)) removeEntity(world, id);
  const faction = typeof opts.faction === 'string' ? opts.faction : undefined;
  addActor(world, id, 'player', 'cultivator', opts.x, opts.z, faction);
  return id;
}

export function spawnEnemy(world: CombatWorld, kind: EnemyKind, x: number, z: number): EntityId {
  const id = newId(world);
  const a = addActor(world, id, 'enemy', kind, x, z);
  a.aiNextAttackTick = world.tick + rngIntInclusive(world.rng, 0, FIRST_ENEMY_ATTACK_JITTER_TICKS);
  return id;
}

function addActor(
  world: CombatWorld,
  id: EntityId,
  team: Team,
  kind: EntityKind,
  rawX: number,
  rawZ: number,
  faction?: string,
): Actor {
  const x = Number.isFinite(rawX) ? rawX : 0;
  const z = Number.isFinite(rawZ) ? rawZ : 0;
  const stats = ENTITY_STATS[kind];
  const movement = createMovementState(x, z);
  const view: CombatEntityView = {
    id,
    team,
    kind,
    ...(faction !== undefined ? { faction } : {}),
    movement,
    hp: stats.maxHp,
    maxHp: stats.maxHp,
    action: 'idle',
    actionTime: 0,
    thunderMarks: 0,
    invulnerable: false,
    ...(stats.maxPoise > 0 ? { poise: stats.maxPoise, maxPoise: stats.maxPoise } : {}),
    ...(team === 'player' ? { cooldowns: { attack: 0, skill1: 0, skill2: 0, dodge: 0 } } : {}),
  };
  const spawnSerial = world.nextSpawnSerial++;
  const a: Actor = {
    id,
    spawnSerial,
    team,
    kind,
    faction,
    stats,
    view,
    intent: clearIntent({} as Intent),
    history: createStateHistory(COMBAT.maxRewindTicks),
    movement,
    hp: stats.maxHp,
    action: 'idle',
    actionStartTick: world.tick,
    skill: undefined,
    castDirX: 0,
    castDirZ: 1,
    castFacing: 0,
    rootMotionThisTick: 0,
    hitTargetsPerHitbox: [],
    telegraph: undefined,
    ccEndTick: 0,
    knockbackDirX: 0,
    knockbackDirZ: 0,
    knockbackDistance: 0,
    knockbackStartTick: 0,
    thunderMarks: 0,
    thunderMarksExpireTick: 0,
    poise: stats.maxPoise,
    lastPoiseDamageTick: 0,
    stunRepeats: 0,
    stunRepeatsExpireTick: 0,
    slotReadyTick: { attack: 0, skill1: 0, skill2: 0, dodge: 0 },
    bufferedPress: undefined,
    bufferedTick: 0,
    bufferedAimX: 0,
    bufferedAimZ: 0,
    bufferedMoveX: 0,
    bufferedMoveZ: 0,
    comboNextSkill: undefined,
    comboExpireTick: 0,
    removeAtTick: -1,
    aiNextAttackTick: 0,
    overlapPushX: Math.sin(spawnSerial * GOLDEN_ANGLE),
    overlapPushZ: Math.cos(spawnSerial * GOLDEN_ANGLE),
  };
  world.actors.set(id, a);
  world.entities.set(id, view);
  world.pendingEvents.push({ type: 'spawn', tick: world.tick, id, kind, x, z });
  return a;
}

export function removeEntity(world: CombatWorld, id: EntityId): void {
  world.actors.delete(id);
  world.entities.delete(id);
}

/** Live view, updated in place each step; `movement` is a fresh object every step. */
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
  const now = world.tick;
  const events = world.pendingEvents;
  world.pendingEvents = [];
  const actors = world.actors;

  const livingPlayers: Actor[] = [];
  const livingEnemies: Actor[] = [];
  for (const a of actors.values()) {
    if (a.action !== 'dead') (a.team === 'player' ? livingPlayers : livingEnemies).push(a);
  }
  for (const a of actors.values()) {
    if (a.action === 'dead') clearIntent(a.intent);
    else if (inputs.has(a.id)) readIntent(inputs.get(a.id), a.intent);
    else if (a.team === 'enemy') {
      thinkEnemy(a, livingPlayers, livingEnemies, world.rng, now, a.intent);
    } else clearIntent(a.intent);
  }

  const ctx: TickContext = {
    now,
    events,
    actors,
    rng: world.rng,
    walkable: world.options.walkable,
    pvp: pvpModeOf(world.options),
  };
  for (const a of actors.values()) updateActor(a, ctx);
  separateBodies(livingPlayers, livingEnemies, ctx.walkable);
  for (const a of actors.values()) if (a.skill) resolveHits(a, ctx);

  for (const a of actors.values()) {
    const corpseExpired = a.action === 'dead' && a.removeAtTick >= 0 && now >= a.removeAtTick;
    if (corpseExpired) {
      removeEntity(world, a.id);
    } else {
      syncView(a, now);
      recordState(a.history, now, a.movement, a.view.invulnerable);
    }
  }
  world.tick = now + 1;
  return events;
}

export function areHostile(world: CombatWorld, a: CombatEntityView, b: CombatEntityView): boolean {
  return isHostile(pvpModeOf(world.options), a, b);
}

/** Debug overlay: hitboxes live on the last simulated tick (rect x/z = centre). */
export function getActiveHitShapes(
  world: CombatWorld,
): Array<{ caster: EntityId; skillId: SkillId; shape: GroundShape }> {
  const lastTick = world.tick - 1;
  const out: Array<{ caster: EntityId; skillId: SkillId; shape: GroundShape }> = [];
  for (const a of world.actors.values()) {
    const skill = a.skill;
    if (!skill) continue;
    const st = ticksIntoAction(a, lastTick);
    for (const hb of skill.hitboxes) {
      if (st < hb.fromTick || st >= hb.toTick) continue;
      out.push({ caster: a.id, skillId: skill.id, shape: toGroundShape(placeHitbox(a, hb)) });
    }
  }
  return out;
}

function syncView(a: Actor, now: number): void {
  const v = a.view;
  v.movement = a.movement;
  v.hp = a.hp;
  v.action = a.action;
  v.actionTime = ticksIntoAction(a, now) / TICK_RATE;
  v.thunderMarks = a.thunderMarks;
  v.invulnerable = isInvulnerable(a, now);
  if (a.stats.maxPoise > 0) v.poise = a.poise;

  const skill = a.skill;
  const st = ticksIntoAction(a, now);
  v.skillId = skill?.id;
  v.skillPhase = skill ? skillPhaseAt(skill, st) : undefined;
  if (skill && a.telegraph && st < skill.activeFromTick) {
    a.telegraph.remaining = (skill.activeFromTick - st) / TICK_RATE;
    v.telegraph = a.telegraph;
  } else {
    v.telegraph = undefined;
  }

  const cooldowns = v.cooldowns;
  if (cooldowns) {
    for (const b of BUTTONS_BY_PRIORITY) {
      cooldowns[b] = Math.max(0, a.slotReadyTick[b] - now - 1) / TICK_RATE;
    }
  }
}
