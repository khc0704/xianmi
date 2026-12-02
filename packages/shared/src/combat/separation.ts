import type { Actor } from './actor';
import { COMBAT } from './stats';
import { keepOnWalkable, type Walkable } from './walkable';

const xs: number[] = [];
const zs: number[] = [];
const radii: number[] = [];
const pushX: number[] = [];
const pushZ: number[] = [];

export function separateBodies(
  players: readonly Actor[],
  enemies: readonly Actor[],
  walkable: Walkable | undefined,
): void {
  const n = load(enemies);
  for (let i = 0; i < n; i++) {
    const ri = radii[i]!;
    if (ri < 0) continue;
    const xi = xs[i]!;
    const zi = zs[i]!;
    for (const p of players) {
      if (p.movement.mode !== 'ground') continue;
      const reach = ri + p.stats.bodyRadius;
      const dx = xi - p.movement.x;
      if (dx > reach || dx < -reach) continue;
      const depth = overlap(dx, zi - p.movement.z, reach);
      if (depth > 0) push(i, i, enemies[i]!, dx, zi - p.movement.z, depth);
    }
    for (let j = i + 1; j < n; j++) {
      const rj = radii[j]!;
      if (rj < 0) continue;
      const reach = ri + rj;
      const dx = xs[j]! - xi;
      if (dx > reach || dx < -reach) continue;
      const dz = zs[j]! - zi;
      const depth = overlap(dx, dz, reach);
      if (depth > 0) push(j, i, enemies[j]!, dx, dz, depth / 2);
    }
  }
  for (let i = 0; i < n; i++) applyPush(enemies[i]!, pushX[i]!, pushZ[i]!, walkable);
}

function load(enemies: readonly Actor[]): number {
  const n = enemies.length;
  xs.length = zs.length = radii.length = pushX.length = pushZ.length = n;
  for (let i = 0; i < n; i++) {
    const m = enemies[i]!.movement;
    xs[i] = m.x;
    zs[i] = m.z;
    radii[i] = m.mode === 'ground' ? enemies[i]!.stats.bodyRadius : -1;
    pushX[i] = 0;
    pushZ[i] = 0;
  }
  return n;
}

function overlap(dx: number, dz: number, reach: number): number {
  const d2 = dx * dx + dz * dz;
  return d2 >= reach * reach ? 0 : reach - Math.sqrt(d2);
}

/** Moves `mover` by `amount` away from the other body; an enemy pair also moves `other` back. */
function push(
  mover: number,
  other: number,
  moverActor: Actor,
  dx: number,
  dz: number,
  amount: number,
): void {
  const d = Math.sqrt(dx * dx + dz * dz);
  const ux = d === 0 ? moverActor.overlapPushX : dx / d;
  const uz = d === 0 ? moverActor.overlapPushZ : dz / d;
  pushX[mover]! += ux * amount;
  pushZ[mover]! += uz * amount;
  if (other !== mover) {
    pushX[other]! -= ux * amount;
    pushZ[other]! -= uz * amount;
  }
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
