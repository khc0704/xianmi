import type { MovementState } from '../movement';
import type { CombatWorldOptions } from './types';

export type Walkable = NonNullable<CombatWorldOptions['walkable']>;

const GRADIENT_STEP = 0.05;
const MAX_PROJECTION_STEPS = 4;
const PROJECTION_OVERSHOOT = 1e-3;

export function keepOnWalkable(
  walkable: Walkable,
  from: MovementState,
  to: MovementState,
  margin: number,
): MovementState {
  if (to.mode !== 'ground' || walkable.distanceToEdge(to.x, to.z) >= margin) return to;
  let [x, z] = projectInside(walkable, to.x, to.z, margin);
  if (!(walkable.distanceToEdge(x, z) >= margin)) {
    [x, z] = fallbackPosition(walkable, from, to, x, z, margin);
  }
  const [vx, vz] = withoutOutwardVelocity(walkable, x, z, to.vx, to.vz);
  return { ...to, x, z, vx, vz };
}

function projectInside(w: Walkable, x: number, z: number, margin: number): [number, number] {
  for (let i = 0; i < MAX_PROJECTION_STEPS; i++) {
    const d = w.distanceToEdge(x, z);
    if (d >= margin) break;
    const [gx, gz] = gradient(w, x, z);
    const g2 = gx * gx + gz * gz;
    if (!(g2 > 1e-12)) break;
    const step = (margin + PROJECTION_OVERSHOOT - d) / g2;
    x += gx * step;
    z += gz * step;
  }
  return [x, z];
}

function fallbackPosition(
  w: Walkable,
  from: MovementState,
  to: MovementState,
  projectedX: number,
  projectedZ: number,
  margin: number,
): [number, number] {
  const slideX: [number, number] = [to.x, from.z];
  const slideZ: [number, number] = [from.x, to.z];
  const stay: [number, number] = [from.x, from.z];
  let best: [number, number] = [projectedX, projectedZ];
  let bestDistance = w.distanceToEdge(projectedX, projectedZ);
  for (const candidate of [slideX, slideZ, stay]) {
    const d = w.distanceToEdge(candidate[0], candidate[1]);
    if (d >= margin) return candidate;
    if (d > bestDistance) {
      best = candidate;
      bestDistance = d;
    }
  }
  return best;
}

function withoutOutwardVelocity(
  w: Walkable,
  x: number,
  z: number,
  vx: number,
  vz: number,
): [number, number] {
  const [gx, gz] = gradient(w, x, z);
  const len = Math.sqrt(gx * gx + gz * gz);
  if (!(len > 1e-9)) return [vx, vz];
  const nx = gx / len;
  const nz = gz / len;
  const inward = vx * nx + vz * nz;
  return inward < 0 ? [vx - nx * inward, vz - nz * inward] : [vx, vz];
}

function gradient(w: Walkable, x: number, z: number): [number, number] {
  const h = GRADIENT_STEP;
  return [
    (w.distanceToEdge(x + h, z) - w.distanceToEdge(x - h, z)) / (2 * h),
    (w.distanceToEdge(x, z + h) - w.distanceToEdge(x, z - h)) / (2 * h),
  ];
}
