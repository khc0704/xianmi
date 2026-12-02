import { MOVEMENT, stepMovement, type MovementInput, type MovementState } from '../movement';
import { CC_PRIORITY, isFree, type Actor, type Intent, type TickContext } from './actor';
import { placeShape, toGroundShape } from './geometry';
import { isHostile, type PvpMode } from './hostility';
import { SKILLS, type SkillDef } from './skills';
import { COMBAT } from './stats';
import type { ActionState, CombatButton, EntityId } from './types';
import { keepOnWalkable, type Walkable } from './walkable';

const TICK_RATE = MOVEMENT.tickRate;
const DT = 1 / TICK_RATE;
const NO_MOVE: MovementInput = { moveX: 0, moveZ: 0, toggleFlight: false };
const STEERING_DEADZONE_SQ = 0.1 * 0.1;
const KNOCKBACK_WEIGHT_SUM = (COMBAT.knockbackTicks * (COMBAT.knockbackTicks + 1)) / 2;

export function setAction(a: Actor, action: ActionState, now: number): void {
  a.action = action;
  a.actionStartTick = now;
}

export function ticksIntoAction(a: Actor, now: number): number {
  return now - a.actionStartTick;
}

export function updateActor(a: Actor, ctx: TickContext): void {
  const before = a.movement;
  if (a.action !== 'dead') decideAction(a, a.intent, ctx);

  if (a.skill) applyRootMotion(a, ctx.now);
  else if (isFree(a)) a.movement = stepMovement(a.movement, a.intent, DT);
  else moveWithoutControl(a, ctx.now);

  if (ctx.walkable) keepActorOnWalkable(a, before, ctx.walkable);
  if (isFree(a)) setIdleOrMove(a, ctx.now);
}

function decideAction(a: Actor, it: Intent, ctx: TickContext): void {
  const now = ctx.now;
  tickTimers(a, ctx);
  if (a.skill && ticksIntoAction(a, now) >= a.skill.durationTicks) endSkill(a, now);

  if (it.press !== undefined) bufferPress(a, it, now);
  if (a.bufferedPress !== undefined) consumeBufferedPress(a, it, ctx);

  const moveCancels =
    a.skill !== undefined &&
    isSteering(it.moveX, it.moveZ) &&
    ticksIntoAction(a, now) >= a.skill.moveCancelFromTick;
  if (moveCancels) endSkill(a, now);
}

function tickTimers(a: Actor, { now, events }: TickContext): void {
  if (CC_PRIORITY[a.action] !== undefined && now >= a.ccEndTick) {
    if (a.action === 'knockdown') a.poise = a.stats.maxPoise;
    setAction(a, 'idle', now);
  }
  if (a.thunderMarks > 0 && now >= a.thunderMarksExpireTick) {
    a.thunderMarks = 0;
    events.push({ type: 'thunderMark', tick: now, target: a.id, stacks: 0 });
  }
  const { maxPoise, poiseRegenDelayTicks, poiseRegenPerTick } = a.stats;
  const regenerating =
    maxPoise > 0 &&
    a.action !== 'knockdown' &&
    a.poise < maxPoise &&
    now - a.lastPoiseDamageTick >= poiseRegenDelayTicks;
  if (regenerating) a.poise = Math.min(maxPoise, a.poise + poiseRegenPerTick);
}

function endSkill(a: Actor, now: number): void {
  a.skill = undefined;
  a.telegraph = undefined;
  a.rootMotionThisTick = 0;
  setAction(a, 'idle', now);
}

function isSteering(moveX: number, moveZ: number): boolean {
  return moveX * moveX + moveZ * moveZ > STEERING_DEADZONE_SQ;
}

function bufferPress(a: Actor, it: Intent, now: number): void {
  a.bufferedPress = it.press;
  a.bufferedTick = now;
  a.bufferedAimX = it.aimX;
  a.bufferedAimZ = it.aimZ;
  a.bufferedMoveX = it.moveX;
  a.bufferedMoveZ = it.moveZ;
}

function consumeBufferedPress(a: Actor, it: Intent, ctx: TickContext): void {
  const now = ctx.now;
  const slot = a.bufferedPress!;
  const expired = now - a.bufferedTick > COMBAT.inputBufferTicks;
  if (expired || a.movement.mode !== 'ground') {
    a.bufferedPress = undefined;
    return;
  }
  const inCancelWindow = a.skill !== undefined && ticksIntoAction(a, now) >= a.skill.cancelFromTick;
  if (!(isFree(a) || inCancelWindow) || a.slotReadyTick[slot] > now) return;
  a.bufferedPress = undefined;
  const skill = skillForSlot(a, slot, now);
  if (skill) startSkill(a, skill, slot, it, ctx);
}

function skillForSlot(a: Actor, slot: CombatButton, now: number): SkillDef | undefined {
  if (slot === 'attack' && a.comboNextSkill !== undefined && now <= a.comboExpireTick) {
    return SKILLS[a.comboNextSkill];
  }
  const id = a.stats.kit[slot];
  return id === undefined ? undefined : SKILLS[id];
}

function startSkill(
  a: Actor,
  skill: SkillDef,
  slot: CombatButton,
  it: Intent,
  ctx: TickContext,
): void {
  const { now, events } = ctx;
  const [dirX, dirZ] = castDirection(a, skill, it, ctx);
  a.skill = skill;
  setAction(a, skill.actionState, now);
  a.castDirX = dirX;
  a.castDirZ = dirZ;
  a.castFacing = Math.atan2(dirX, dirZ);
  a.rootMotionThisTick = 0;
  a.hitTargetsPerHitbox = skill.hitboxes.map(() => new Set<EntityId>());
  if (skill.cooldownTicks > 0) a.slotReadyTick[slot] = now + skill.cooldownTicks;
  if (slot === 'attack') {
    a.comboNextSkill = skill.comboNext;
    a.comboExpireTick = now + skill.durationTicks + (skill.comboWindowTicks ?? 0);
  } else {
    a.comboNextSkill = undefined;
  }

  const { x, z } = a.movement;
  events.push({
    type: 'skillStart',
    tick: now,
    caster: a.id,
    skillId: skill.id,
    x,
    z,
    facing: a.castFacing,
  });
  a.telegraph = undefined;
  if (skill.telegraph) {
    const shape = toGroundShape(placeShape(skill.telegraph, x, z, dirX, dirZ));
    const duration = skill.activeFromTick / TICK_RATE;
    a.telegraph = { shape, remaining: duration, total: duration };
    events.push({ type: 'telegraph', tick: now, caster: a.id, shape, duration });
  }
}

function castDirection(a: Actor, skill: SkillDef, it: Intent, ctx: TickContext): [number, number] {
  let dx = 0;
  let dz = 0;
  if (skill.aimSource === 'movement') {
    if (isSteering(it.moveX, it.moveZ)) [dx, dz] = [it.moveX, it.moveZ];
    else if (isSteering(a.bufferedMoveX, a.bufferedMoveZ)) {
      [dx, dz] = [a.bufferedMoveX, a.bufferedMoveZ];
    }
  } else if (it.aimX !== 0 || it.aimZ !== 0) {
    [dx, dz] = [it.aimX, it.aimZ];
  } else if (a.bufferedAimX !== 0 || a.bufferedAimZ !== 0) {
    [dx, dz] = [a.bufferedAimX, a.bufferedAimZ];
  } else {
    const target = autoAimTarget(a, ctx.actors.values(), ctx.pvp);
    if (target) [dx, dz] = [target.movement.x - a.movement.x, target.movement.z - a.movement.z];
  }
  const len = Math.sqrt(dx * dx + dz * dz);
  if (len > 0) return [dx / len, dz / len];
  return [Math.sin(a.movement.facing), Math.cos(a.movement.facing)];
}

export function autoAimTarget(
  a: Actor,
  candidates: Iterable<Actor>,
  pvp: PvpMode | undefined,
): Actor | undefined {
  const fx = Math.sin(a.movement.facing);
  const fz = Math.cos(a.movement.facing);
  const coneRange2 = COMBAT.autoAimRange * COMBAT.autoAimRange;
  const anyRange2 = COMBAT.autoAimAnyDirectionRange * COMBAT.autoAimAnyDirectionRange;
  let best: Actor | undefined;
  let bestScore = Infinity;
  for (const t of candidates) {
    if (t.action === 'dead' || !isHostile(pvp, a, t)) continue;
    const dx = t.movement.x - a.movement.x;
    const dz = t.movement.z - a.movement.z;
    const d2 = dx * dx + dz * dz;
    const d = Math.sqrt(d2);
    const inCone = d2 === 0 || dx * fx + dz * fz >= COMBAT.autoAimConeCos * d;
    if (d2 > (inCone ? coneRange2 : anyRange2)) continue;
    const score = inCone ? d : d + COMBAT.autoAimOffConePenalty;
    if (score < bestScore) {
      best = t;
      bestScore = score;
    }
  }
  return best;
}

function applyRootMotion(a: Actor, now: number): void {
  const st = ticksIntoAction(a, now);
  let step = 0;
  for (const seg of a.skill!.rootMotion) {
    if (st >= seg.fromTick && st < seg.toTick) step += seg.distance / (seg.toTick - seg.fromTick);
  }
  step = Math.min(step, COMBAT.maxRootMotionSpeed / TICK_RATE);
  const m = a.movement;
  a.rootMotionThisTick = step;
  a.movement = {
    x: m.x + a.castDirX * step,
    z: m.z + a.castDirZ * step,
    altitude: m.altitude,
    facing: a.castFacing,
    mode: m.mode,
    vx: a.castDirX * step * TICK_RATE,
    vz: a.castDirZ * step * TICK_RATE,
    vy: m.vy,
    modeTime: m.modeTime + DT,
  };
}

function moveWithoutControl(a: Actor, now: number): void {
  const settled = stepMovement(a.movement, NO_MOVE, DT);
  const [kx, kz] = knockbackStep(a, now);
  a.rootMotionThisTick = 0;
  a.movement = {
    ...settled,
    x: a.movement.x + kx,
    z: a.movement.z + kz,
    vx: kx * TICK_RATE,
    vz: kz * TICK_RATE,
  };
}

function knockbackStep(a: Actor, now: number): [number, number] {
  const k = now - a.knockbackStartTick;
  if (a.knockbackDistance <= 0 || k < 0) return [0, 0];
  if (k >= COMBAT.knockbackTicks) {
    a.knockbackDistance = 0;
    return [0, 0];
  }
  const d = (a.knockbackDistance * (COMBAT.knockbackTicks - k)) / KNOCKBACK_WEIGHT_SUM;
  return [a.knockbackDirX * d, a.knockbackDirZ * d];
}

function keepActorOnWalkable(a: Actor, before: MovementState, walkable: Walkable): void {
  const moved = a.movement;
  a.movement = keepOnWalkable(walkable, before, moved, COMBAT.walkableEdgeMargin);
  if (a.skill && a.movement !== moved) {
    const along = (a.movement.x - before.x) * a.castDirX + (a.movement.z - before.z) * a.castDirZ;
    a.rootMotionThisTick = Math.max(0, along);
  }
}

function setIdleOrMove(a: Actor, now: number): void {
  const { vx, vz } = a.movement;
  const threshold = COMBAT.moveSpeedThreshold;
  const next = vx * vx + vz * vz > threshold * threshold ? 'move' : 'idle';
  if (a.action !== next) setAction(a, next, now);
}
