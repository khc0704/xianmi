import { MOVEMENT } from '../movement';
import { CC_PRIORITY, type Actor, type TickContext } from './actor';
import { setAction, ticksIntoAction } from './actions';
import { circleHitsShape, placeShape, type PlacedShape } from './geometry';
import { readPose, recordedSlotFrom, type HitTestPose } from './history';
import { isHostile, type PvpMode } from './hostility';
import { rngNext, type Rng } from './rng';
import type { HitboxDef } from './skills';
import { COMBAT, WEIGHT_RANK } from './stats';
import type { CombatEvent } from './types';

type CrowdControl = 'hitstun' | 'stunned' | 'knockdown';

export function isInvulnerable(a: Actor, now: number): boolean {
  const iframes = a.skill?.iframeTicks;
  if (!iframes) return false;
  const st = ticksIntoAction(a, now);
  return st >= iframes[0] && st < iframes[1];
}

export function placeHitbox(a: Actor, hb: HitboxDef): PlacedShape {
  const { x, z } = a.movement;
  return placeShape(hb.shape, x, z, a.castDirX, a.castDirZ, a.rootMotionThisTick);
}

export function rewindTickFor(a: Actor, now: number): number {
  const viewTick = a.intent.viewTick;
  if (viewTick === undefined) return now;
  return Math.min(now, Math.max(now - COMBAT.maxRewindTicks, viewTick));
}

const pose: HitTestPose = { x: 0, z: 0, altitude: 0, invulnerable: false };

function poseForHitTest(t: Actor, rewindTick: number, now: number): HitTestPose {
  const slot = rewindTick < now ? recordedSlotFrom(t.history, rewindTick, now) : -1;
  if (slot >= 0) return readPose(t.history, slot, pose);
  pose.x = t.movement.x;
  pose.z = t.movement.z;
  pose.altitude = t.movement.altitude;
  pose.invulnerable = isInvulnerable(t, now);
  return pose;
}

export function resolveHits(a: Actor, ctx: TickContext): void {
  const { actors, now, events } = ctx;
  const skill = a.skill!;
  const st = ticksIntoAction(a, now);
  if (st < skill.activeFromTick || st >= skill.recoveryFromTick) return;
  const rewindTick = rewindTickFor(a, now);
  skill.hitboxes.forEach((hb, i) => {
    if (st < hb.fromTick || st >= hb.toTick) return;
    const shape = placeHitbox(a, hb);
    const alreadyHit = a.hitTargetsPerHitbox[i]!;
    for (const t of actors.values()) {
      if (t.action === 'dead' || alreadyHit.has(t.id) || !isHostile(ctx.pvp, a, t)) continue;
      const p = poseForHitTest(t, rewindTick, now);
      if (p.altitude > COMBAT.maxHittableAltitude) continue;
      if (!circleHitsShape(shape, p.x, p.z, t.stats.bodyRadius)) continue;
      alreadyHit.add(t.id);
      if (p.invulnerable) {
        events.push({ type: 'evade', tick: now, target: t.id, attacker: a.id });
      } else {
        applyHit(a, t, hb, shape, ctx);
      }
    }
  });
}

function rollVariance(rng: Rng): number {
  return 1 + (rngNext(rng) * 2 - 1) * COMBAT.damageVariance;
}

function applyHit(a: Actor, t: Actor, hb: HitboxDef, shape: PlacedShape, ctx: TickContext): void {
  const { rng, now, events } = ctx;
  const variance = rollVariance(rng);
  const crit = rngNext(rng) < a.stats.critChance;
  const knockedDown = t.action === 'knockdown';
  const playerVsPlayer = a.team === 'player' && t.team === 'player';
  const pvpScale = playerVsPlayer ? COMBAT.pvpDamageScale : 1;
  const damage = Math.max(
    1,
    Math.round(
      a.stats.attack *
        hb.power *
        variance *
        (crit ? COMBAT.critMultiplier : 1) *
        (knockedDown ? COMBAT.knockdownDamageTakenScale : 1) *
        pvpScale,
    ),
  );

  const marksBefore = t.thunderMarks;
  const appliesMarks = hb.element === 'thunder' && (hb.thunderMarks ?? 0) > 0;
  const marksAfter = appliesMarks
    ? Math.min(COMBAT.maxThunderMarks, marksBefore + hb.thunderMarks!)
    : marksBefore;
  const bursts =
    (appliesMarks && marksAfter >= COMBAT.maxThunderMarks) ||
    (hb.detonatesThunderMarks === true && marksAfter > 0);
  const burstStacks = bursts ? marksAfter : 0;

  const killedByHit = damage >= t.hp;
  const hpAfterHit = killedByHit ? 0 : t.hp - damage;
  const burstDamage =
    burstStacks > 0 && !killedByHit
      ? Math.max(
          1,
          Math.round(
            a.stats.attack * COMBAT.burstPowerPerStack * burstStacks * rollVariance(rng) * pvpScale,
          ),
        )
      : 0;
  const killedByBurst = burstDamage > 0 && burstDamage >= hpAfterHit;
  const survives = !killedByHit && !killedByBurst;

  let poiseBroken = false;
  if (survives && t.stats.maxPoise > 0 && !knockedDown) {
    const poiseDamage = hb.poiseDamage + COMBAT.burstPoiseDamagePerStack * burstStacks;
    if (poiseDamage > 0) {
      t.poise = Math.max(0, t.poise - poiseDamage);
      t.lastPoiseDamageTick = now;
      poiseBroken = t.poise === 0;
    }
  }

  const superArmor =
    survives &&
    !poiseBroken &&
    (knockedDown ||
      t.stats.maxPoise > 0 ||
      WEIGHT_RANK[hb.weight] < WEIGHT_RANK[t.stats.staggeredFromWeight]);
  const knockback = superArmor ? 0 : hb.knockback * t.stats.knockbackScale;
  const [dirX, dirZ] = knockbackDirection(a, t, hb, shape);
  const [impactX, impactZ] = impactPoint(a, t);

  t.hp = hpAfterHit;
  events.push({
    type: 'hit',
    tick: now,
    attacker: a.id,
    target: t.id,
    skillId: a.skill!.id,
    damage,
    crit,
    element: hb.element,
    weight: burstStacks > 0 && !killedByHit ? 'burst' : hb.weight,
    x: impactX,
    z: impactZ,
    dirX,
    dirZ,
    knockback,
  });
  if (knockback > 0) {
    t.knockbackDirX = dirX;
    t.knockbackDirZ = dirZ;
    t.knockbackDistance = knockback;
    t.knockbackStartTick = now + 1;
  }
  if (killedByHit) {
    kill(t, now, events);
    return;
  }

  if (marksAfter !== marksBefore) {
    t.thunderMarks = marksAfter;
    events.push({ type: 'thunderMark', tick: now, target: t.id, stacks: marksAfter });
  }
  if (appliesMarks) t.thunderMarksExpireTick = now + COMBAT.thunderMarkDurationTicks;
  if (burstStacks > 0) {
    t.thunderMarks = 0;
    t.hp = killedByBurst ? 0 : t.hp - burstDamage;
    events.push({
      type: 'thunderBurst',
      tick: now,
      target: t.id,
      attacker: a.id,
      damage: burstDamage,
      x: t.movement.x,
      z: t.movement.z,
    });
    events.push({ type: 'thunderMark', tick: now, target: t.id, stacks: 0 });
    if (killedByBurst) {
      kill(t, now, events);
      return;
    }
  }

  if (poiseBroken) {
    events.push({ type: 'poiseBreak', tick: now, target: t.id });
    applyCrowdControl(t, 'knockdown', t.stats.knockdownTicks, now);
  }
  const stunTicks = burstStacks > 0 ? burstStunTicks(t, burstStacks, ctx.pvp, now) : 0;
  if (stunTicks > 0 && applyCrowdControl(t, 'stunned', stunTicks, now)) {
    if (diminishesStuns(t, ctx.pvp)) countStunRepeat(t, now);
    events.push({ type: 'stun', tick: now, target: t.id, duration: stunTicks / MOVEMENT.tickRate });
  } else if (stunTicks === 0 && !superArmor) {
    applyCrowdControl(t, 'hitstun', COMBAT.hitstunTicks[hb.weight], now);
  }
}

function diminishesStuns(t: Actor, pvp: PvpMode | undefined): boolean {
  return pvp !== undefined && t.team === 'player';
}

function activeStunRepeats(t: Actor, now: number): number {
  return now < t.stunRepeatsExpireTick ? t.stunRepeats : 0;
}

function countStunRepeat(t: Actor, now: number): void {
  t.stunRepeats = activeStunRepeats(t, now) + 1;
  t.stunRepeatsExpireTick = now + COMBAT.pvpStunDiminishWindowTicks;
}

function burstStunTicks(t: Actor, stacks: number, pvp: PvpMode | undefined, now: number): number {
  const ticks = COMBAT.burstStunBaseTicks + COMBAT.burstStunTicksPerStack * stacks;
  if (t.stats.maxPoise > 0) return Math.round(ticks * COMBAT.eliteStunScale);
  if (!diminishesStuns(t, pvp)) return ticks;
  const repeats = activeStunRepeats(t, now);
  if (repeats >= COMBAT.pvpStunImmuneAfterRepeats) return 0;
  return Math.round(ticks / 2 ** repeats);
}

function knockbackDirection(
  a: Actor,
  t: Actor,
  hb: HitboxDef,
  shape: PlacedShape,
): [number, number] {
  switch (hb.knockbackDir) {
    case 'forward':
      return [a.castDirX, a.castDirZ];
    case 'side': {
      const side =
        (t.movement.x - a.movement.x) * a.castDirZ - (t.movement.z - a.movement.z) * a.castDirX;
      const sign = side < 0 ? -1 : 1;
      return [a.castDirZ * sign, -a.castDirX * sign];
    }
    case 'radial': {
      const rx = t.movement.x - shape.x;
      const rz = t.movement.z - shape.z;
      const len = Math.sqrt(rx * rx + rz * rz);
      return len > 1e-9 ? [rx / len, rz / len] : [a.castDirX, a.castDirZ];
    }
  }
}

function impactPoint(a: Actor, t: Actor): [number, number] {
  const ax = a.movement.x - t.movement.x;
  const az = a.movement.z - t.movement.z;
  const len = Math.sqrt(ax * ax + az * az);
  if (len <= 1e-9) return [t.movement.x, t.movement.z];
  const k = Math.min(t.stats.bodyRadius, len) / len;
  return [t.movement.x + ax * k, t.movement.z + az * k];
}

/** Returns whether the CC was applied or extended; a weaker CC never overrides a stronger one. */
function applyCrowdControl(t: Actor, cc: CrowdControl, ticks: number, now: number): boolean {
  if (t.action === 'dead') return false;
  const priority = CC_PRIORITY[cc]!;
  const current = CC_PRIORITY[t.action] ?? 0;
  const endTick = now + 1 + ticks;
  if (current > priority) return false;
  if (current === priority) {
    if (cc === 'hitstun') {
      t.actionStartTick = now;
      t.ccEndTick = Math.max(t.ccEndTick, endTick);
      return true;
    }
    if (endTick <= t.ccEndTick) return false;
    t.ccEndTick = endTick;
    return true;
  }
  t.skill = undefined;
  t.telegraph = undefined;
  t.comboNextSkill = undefined;
  setAction(t, cc, now);
  t.ccEndTick = endTick;
  return true;
}

function kill(t: Actor, now: number, events: CombatEvent[]): void {
  t.hp = 0;
  t.thunderMarks = 0;
  t.skill = undefined;
  t.telegraph = undefined;
  t.bufferedPress = undefined;
  t.comboNextSkill = undefined;
  setAction(t, 'dead', now);
  t.removeAtTick = t.team === 'enemy' ? now + COMBAT.corpseTicks : -1;
  events.push({
    type: 'death',
    tick: now,
    target: t.id,
    kind: t.kind,
    x: t.movement.x,
    z: t.movement.z,
  });
}
