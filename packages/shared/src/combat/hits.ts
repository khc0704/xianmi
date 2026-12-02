import { MOVEMENT } from '../movement';
import { CC_PRIORITY, type Actor } from './actor';
import { setAction, ticksIntoAction } from './actions';
import { circleHitsShape, placeShape, type PlacedShape } from './geometry';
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

export function resolveHits(
  a: Actor,
  everyone: Iterable<Actor>,
  rng: Rng,
  now: number,
  events: CombatEvent[],
): void {
  const skill = a.skill!;
  const st = ticksIntoAction(a, now);
  if (st < skill.activeFromTick || st >= skill.recoveryFromTick) return;
  skill.hitboxes.forEach((hb, i) => {
    if (st < hb.fromTick || st >= hb.toTick) return;
    const shape = placeHitbox(a, hb);
    const alreadyHit = a.hitTargetsPerHitbox[i]!;
    for (const t of everyone) {
      if (t.team === a.team || t.action === 'dead' || alreadyHit.has(t.id)) continue;
      if (t.movement.altitude > COMBAT.maxHittableAltitude) continue;
      if (!circleHitsShape(shape, t.movement.x, t.movement.z, t.stats.bodyRadius)) continue;
      alreadyHit.add(t.id);
      if (isInvulnerable(t, now)) {
        events.push({ type: 'evade', tick: now, target: t.id, attacker: a.id });
      } else {
        applyHit(a, t, hb, shape, rng, now, events);
      }
    }
  });
}

function rollVariance(rng: Rng): number {
  return 1 + (rngNext(rng) * 2 - 1) * COMBAT.damageVariance;
}

function applyHit(
  a: Actor,
  t: Actor,
  hb: HitboxDef,
  shape: PlacedShape,
  rng: Rng,
  now: number,
  events: CombatEvent[],
): void {
  const variance = rollVariance(rng);
  const crit = rngNext(rng) < a.stats.critChance;
  const knockedDown = t.action === 'knockdown';
  const damage = Math.max(
    1,
    Math.round(
      a.stats.attack *
        hb.power *
        variance *
        (crit ? COMBAT.critMultiplier : 1) *
        (knockedDown ? COMBAT.knockdownDamageTakenScale : 1),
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
          Math.round(a.stats.attack * COMBAT.burstPowerPerStack * burstStacks * rollVariance(rng)),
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
  if (burstStacks > 0) {
    const stunTicks = burstStunTicks(t, burstStacks);
    if (applyCrowdControl(t, 'stunned', stunTicks, now)) {
      events.push({
        type: 'stun',
        tick: now,
        target: t.id,
        duration: stunTicks / MOVEMENT.tickRate,
      });
    }
  } else if (!superArmor) {
    applyCrowdControl(t, 'hitstun', COMBAT.hitstunTicks[hb.weight], now);
  }
}

function burstStunTicks(t: Actor, stacks: number): number {
  const ticks = COMBAT.burstStunBaseTicks + COMBAT.burstStunTicksPerStack * stacks;
  return t.stats.maxPoise > 0 ? Math.round(ticks * COMBAT.eliteStunScale) : ticks;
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
