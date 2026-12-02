import type { Actor } from './actor';
import { COMBAT } from './stats';
import { keepOnWalkable, type Walkable } from './walkable';

const bodies: Actor[] = [];
const xs: number[] = [];
const zs: number[] = [];
const radii: number[] = [];
const yields: number[] = [];
const pushX: number[] = [];
const pushZ: number[] = [];

export function separateBodies(
  players: readonly Actor[],
  enemies: readonly Actor[],
  walkable: Walkable | undefined,
): void {
  const playerCount = players.length;
  const n = load(players, enemies);
  for (let i = 0; i < n; i++) {
    const ri = radii[i]!;
    if (ri < 0) continue;
    const xi = xs[i]!;
    const zi = zs[i]!;
    const yi = yields[i]!;
    for (let j = Math.max(i + 1, playerCount); j < n; j++) {
      const rj = radii[j]!;
      if (rj < 0) continue;
      const reach = ri + rj;
      const dx = xs[j]! - xi;
      if (dx > reach || dx < -reach) continue;
      const dz = zs[j]! - zi;
      const d2 = dx * dx + dz * dz;
      if (d2 >= reach * reach) continue;
      const yj = yields[j]!;
      const total = yi + yj;
      if (total === 0) continue;
      const d = Math.sqrt(d2);
      const share = (reach - d) / total;
      const ux = d === 0 ? bodies[j]!.overlapPushX : dx / d;
      const uz = d === 0 ? bodies[j]!.overlapPushZ : dz / d;
      pushX[j]! += ux * share * yj;
      pushZ[j]! += uz * share * yj;
      pushX[i]! -= ux * share * yi;
      pushZ[i]! -= uz * share * yi;
    }
  }
  for (let i = 0; i < n; i++) applyPush(bodies[i]!, pushX[i]!, pushZ[i]!, walkable);
  bodies.length = 0;
}

function load(players: readonly Actor[], enemies: readonly Actor[]): number {
  const n = players.length + enemies.length;
  bodies.length = xs.length = zs.length = radii.length = yields.length = n;
  pushX.length = pushZ.length = n;
  for (let i = 0; i < n; i++) {
    const a = i < players.length ? players[i]! : enemies[i - players.length]!;
    const m = a.movement;
    bodies[i] = a;
    xs[i] = m.x;
    zs[i] = m.z;
    radii[i] = m.mode === 'ground' ? a.stats.bodyRadius : -1;
    yields[i] = 1 / a.stats.weight;
    pushX[i] = 0;
    pushZ[i] = 0;
  }
  return n;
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
