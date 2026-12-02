import type { Actor } from './actor';
import { COMBAT } from './stats';
import { keepOnWalkable, type Walkable } from './walkable';

const pushX: number[] = [];
const pushZ: number[] = [];
const contact = { dirX: 0, dirZ: 0, depth: 0 };

export function separateBodies(
  players: readonly Actor[],
  enemies: readonly Actor[],
  walkable: Walkable | undefined,
): void {
  const n = enemies.length;
  pushX.length = n;
  pushZ.length = n;
  pushX.fill(0);
  pushZ.fill(0);
  for (let i = 0; i < n; i++) {
    const e = enemies[i]!;
    if (!isGrounded(e)) continue;
    for (const p of players) {
      if (!isGrounded(p) || !touches(e, p)) continue;
      pushX[i]! += contact.dirX * contact.depth;
      pushZ[i]! += contact.dirZ * contact.depth;
    }
    for (let j = i + 1; j < n; j++) {
      const o = enemies[j]!;
      if (!isGrounded(o) || !touches(o, e)) continue;
      const half = contact.depth / 2;
      pushX[j]! += contact.dirX * half;
      pushZ[j]! += contact.dirZ * half;
      pushX[i]! -= contact.dirX * half;
      pushZ[i]! -= contact.dirZ * half;
    }
  }
  for (let i = 0; i < n; i++) applyPush(enemies[i]!, pushX[i]!, pushZ[i]!, walkable);
}

/** Fills `contact` with the direction from `other` to `mover` and the overlap depth. */
function touches(mover: Actor, other: Actor): boolean {
  const dx = mover.movement.x - other.movement.x;
  const dz = mover.movement.z - other.movement.z;
  const reach = mover.stats.bodyRadius + other.stats.bodyRadius;
  const d2 = dx * dx + dz * dz;
  if (d2 >= reach * reach) return false;
  const d = Math.sqrt(d2);
  contact.dirX = d === 0 ? mover.overlapPushX : dx / d;
  contact.dirZ = d === 0 ? mover.overlapPushZ : dz / d;
  contact.depth = reach - d;
  return true;
}

function applyPush(a: Actor, px: number, pz: number, walkable: Walkable | undefined): void {
  if (px === 0 && pz === 0) return;
  const len = Math.sqrt(px * px + pz * pz);
  const scale = len > COMBAT.bodyPushMaxPerTick ? COMBAT.bodyPushMaxPerTick / len : 1;
  const before = a.movement;
  const moved = { ...before, x: before.x + px * scale, z: before.z + pz * scale };
  a.movement = walkable
    ? keepOnWalkable(walkable, before, moved, COMBAT.walkableEdgeMargin)
    : moved;
}

function isGrounded(a: Actor): boolean {
  return a.movement.mode === 'ground';
}
