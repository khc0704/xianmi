import { clearIntent, isFree, type Actor, type Intent } from './actor';
import { rngIntInclusive, rngNext, type Rng } from './rng';
import { SKILLS } from './skills';
import type { CombatButton } from './types';

const SEPARATION_PAD = 0.35;
const SEPARATION_WEIGHT = 0.9;
const TURN_IN_PLACE_INPUT = 0.03;

export function thinkEnemy(
  a: Actor,
  livingPlayers: readonly Actor[],
  livingEnemies: readonly Actor[],
  rng: Rng,
  now: number,
  out: Intent,
): void {
  clearIntent(out);
  if (!isFree(a)) return;
  const stats = a.stats;
  const [sepX, sepZ] = separation(a, livingEnemies);

  const target = nearestWithin(a, livingPlayers, stats.aiAggroRange);
  if (!target) {
    setMove(out, sepX, sepZ, stats.aiMoveInputScale);
    return;
  }

  const dx = target.movement.x - a.movement.x;
  const dz = target.movement.z - a.movement.z;
  const dist = Math.sqrt(dx * dx + dz * dz);
  const ux = dist > 0 ? dx / dist : 0;
  const uz = dist > 0 ? dz / dist : 0;

  if (dist > stats.aiAttackRange) {
    const speed = stats.aiMoveInputScale;
    setMove(out, ux * speed + sepX, uz * speed + sepZ, speed);
    return;
  }

  const slot = now >= a.aiNextAttackTick ? pickReadyAttack(a, rng, now) : undefined;
  if (slot) {
    out.press = slot;
    out.aimX = ux;
    out.aimZ = uz;
    const skillId = stats.kit[slot];
    const duration = skillId ? (SKILLS[skillId]?.durationTicks ?? 0) : 0;
    const [minRecover, maxRecover] = stats.aiRecoverTicks;
    a.aiNextAttackTick = now + duration + rngIntInclusive(rng, minRecover, maxRecover);
    return;
  }
  setMove(
    out,
    sepX + ux * TURN_IN_PLACE_INPUT,
    sepZ + uz * TURN_IN_PLACE_INPUT,
    stats.aiMoveInputScale,
  );
}

function separation(a: Actor, others: readonly Actor[]): [number, number] {
  let sx = 0;
  let sz = 0;
  for (const o of others) {
    if (o === a) continue;
    const dx = a.movement.x - o.movement.x;
    const dz = a.movement.z - o.movement.z;
    const range = a.stats.bodyRadius + o.stats.bodyRadius + SEPARATION_PAD;
    const d2 = dx * dx + dz * dz;
    if (d2 >= range * range) continue;
    if (d2 === 0) {
      sx += a.overlapPushX;
      sz += a.overlapPushZ;
      continue;
    }
    const d = Math.sqrt(d2);
    const w = (1 - d / range) / d;
    sx += dx * w;
    sz += dz * w;
  }
  return [sx * SEPARATION_WEIGHT, sz * SEPARATION_WEIGHT];
}

function nearestWithin(a: Actor, candidates: readonly Actor[], range: number): Actor | undefined {
  let best: Actor | undefined;
  let bestD2 = range * range;
  for (const c of candidates) {
    const dx = c.movement.x - a.movement.x;
    const dz = c.movement.z - a.movement.z;
    const d2 = dx * dx + dz * dz;
    if (d2 < bestD2 || (best === undefined && d2 === bestD2)) {
      best = c;
      bestD2 = d2;
    }
  }
  return best;
}

function pickReadyAttack(a: Actor, rng: Rng, now: number): CombatButton | undefined {
  const ready = a.stats.aiAttacks.filter((at) => a.slotReadyTick[at.slot] <= now);
  const totalWeight = ready.reduce((sum, at) => sum + at.pickWeight, 0);
  if (totalWeight <= 0) return undefined;
  let r = rngNext(rng) * totalWeight;
  for (const at of ready) {
    r -= at.pickWeight;
    if (r < 0) return at.slot;
  }
  return ready[ready.length - 1]?.slot;
}

function setMove(out: Intent, x: number, z: number, maxLength: number): void {
  const len = Math.sqrt(x * x + z * z);
  if (len > maxLength) {
    x *= maxLength / len;
    z *= maxLength / len;
  }
  out.moveX = x;
  out.moveZ = z;
}
