// Enemy AI (combat engineer). Produces the same Intent a player's CombatInput becomes, so enemies
// go through the same buffer → skill → cooldown path and can never do more than their data allows.
// Runs against the start-of-tick state (all intents are computed before anyone moves).
import { clearIntent, isFree, type Actor, type Intent } from './actor';
import { rngInt, rngNext, type Rng } from './rng';
import { SKILLS } from './skills';
import type { CombatButton } from './types';

/** Extra gap kept between enemy bodies. */
const SEPARATION_PAD = 0.35;
/** Strength of the separation push relative to a full move input. */
const SEPARATION_WEIGHT = 0.9;
/** Tiny move input used to turn toward the target while holding position (stays 'idle'). */
const FACE_INPUT = 0.03;

export function thinkEnemy(
  a: Actor,
  players: readonly Actor[],
  enemies: readonly Actor[],
  rng: Rng,
  now: number,
  out: Intent,
): void {
  clearIntent(out);
  if (!isFree(a)) return;
  const st = a.stats;

  // Separation from other living enemies, so swarms spread instead of stacking.
  let sx = 0;
  let sz = 0;
  for (const o of enemies) {
    if (o === a) continue;
    const dx = a.m.x - o.m.x;
    const dz = a.m.z - o.m.z;
    const range = st.radius + o.stats.radius + SEPARATION_PAD;
    const d2 = dx * dx + dz * dz;
    if (d2 >= range * range) continue;
    if (d2 === 0) {
      sx += a.sepX;
      sz += a.sepZ;
      continue;
    }
    const d = Math.sqrt(d2);
    const w = (1 - d / range) / d;
    sx += dx * w;
    sz += dz * w;
  }
  sx *= SEPARATION_WEIGHT;
  sz *= SEPARATION_WEIGHT;

  // Nearest living player within aggro range (ties: spawn order).
  let target: Actor | undefined;
  let best = st.aggroRange * st.aggroRange;
  for (const p of players) {
    const dx = p.m.x - a.m.x;
    const dz = p.m.z - a.m.z;
    const d2 = dx * dx + dz * dz;
    if (d2 < best || (target === undefined && d2 === best)) {
      best = d2;
      target = p;
    }
  }
  if (!target) {
    setMove(out, sx, sz, st.moveScale);
    return;
  }

  const dx = target.m.x - a.m.x;
  const dz = target.m.z - a.m.z;
  const dist = Math.sqrt(dx * dx + dz * dz);
  const ux = dist > 0 ? dx / dist : 0;
  const uz = dist > 0 ? dz / dist : 0;

  if (dist <= st.attackRange) {
    if (now >= a.aiNextAttack) {
      const slot = pickAttack(a, rng, now);
      if (slot) {
        out.press = slot;
        out.aimX = ux;
        out.aimZ = uz;
        const id = st.kit[slot];
        const total = id ? (SKILLS[id]?.total ?? 0) : 0;
        a.aiNextAttack = now + total + rngInt(rng, st.aiRecover[0], st.aiRecover[1]);
        return;
      }
    }
    // Hold position: keep spacing and turn toward the target.
    setMove(out, sx + ux * FACE_INPUT, sz + uz * FACE_INPUT, st.moveScale);
    return;
  }
  setMove(out, ux * st.moveScale + sx, uz * st.moveScale + sz, st.moveScale);
}

function pickAttack(a: Actor, rng: Rng, now: number): CombatButton | undefined {
  let total = 0;
  for (const at of a.stats.aiAttacks) if (a.cooldownReady[at.slot] <= now) total += at.weight;
  if (total <= 0) return undefined;
  let r = rngNext(rng) * total;
  let last: CombatButton | undefined;
  for (const at of a.stats.aiAttacks) {
    if (a.cooldownReady[at.slot] > now) continue;
    last = at.slot;
    r -= at.weight;
    if (r < 0) return at.slot;
  }
  return last;
}

function setMove(out: Intent, x: number, z: number, max: number): void {
  const len = Math.sqrt(x * x + z * z);
  if (len > max) {
    x *= max / len;
    z *= max / len;
  }
  out.moveX = x;
  out.moveZ = z;
}
