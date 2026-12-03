import { cosShifted, exactCos, exactSin, rotorMul, sinShifted, type Rotor } from './exact-math';

export const CLEAR_RADIUS = 25;
export const WALK_EDGE_MARGIN = 0.6;

const RIM_BASE = 66;
const RIM_NORTH_PULL = 24;
const RIM_NORTH_WOBBLE_DAMP = 0.35;
const RIM_PHASE_3: Rotor = { c: 0.7648421872844885, s: 0.644217687237691 };
const RIM_PHASE_5: Rotor = { c: -0.5048461045998576, s: 0.8632093666488737 };
const RIM_PHASE_9: Rotor = { c: 0.955336489125606, s: 0.29552020666133955 };

export const STREAM_ORIGIN = { x: 1, z: -10 } as const;
export const STREAM_DIR = { x: 0.8678191796776499, z: -0.49688013784373675 } as const;
export const STREAM = {
  wiggleA: 4.2,
  freqA: 0.075,
  phaseA: 0.6,
  wiggleB: 1.8,
  freqB: 0.19,
  phaseB: 1.9,
  halfWidth: 1.25,
  widthVar: 0.45,
  widthFreq: 0.13,
  widthPhase: 0.4,
  uMin: -48,
  uMax: 70,
} as const;

export const LAKE = { x: -40, z: 19, radius: 11.5 } as const;
const LAKE_PHASE_3: Rotor = { c: 0.26749882862458735, s: 0.963558185417193 };
const LAKE_PHASE_5: Rotor = { c: 0.9800665778412416, s: 0.19866933079506122 };

interface Polar {
  r: number;
  dir: Rotor;
}

function polar(x: number, z: number): Polar {
  const r = Math.sqrt(x * x + z * z);
  return { r, dir: r > 1e-9 ? { c: x / r, s: z / r } : { c: 1, s: 0 } };
}

interface RimSample {
  radius: number;
  slope: number;
}

function rimAt(dir: Rotor): RimSample {
  const p2 = rotorMul(dir, dir);
  const p3 = rotorMul(p2, dir);
  const p5 = rotorMul(p3, p2);
  const p9 = rotorMul(rotorMul(p5, p2), p2);
  const wobble =
    2.6 * sinShifted(p3, RIM_PHASE_3) + 1.7 * sinShifted(p5, RIM_PHASE_5) + 0.9 * sinShifted(p9, RIM_PHASE_9);
  const wobbleSlope =
    7.8 * cosShifted(p3, RIM_PHASE_3) + 8.5 * cosShifted(p5, RIM_PHASE_5) + 8.1 * cosShifted(p9, RIM_PHASE_9);
  const facingNorth = dir.s < 0;
  const north = facingNorth ? -dir.s : 0;
  const northSlope = facingNorth ? -dir.c : 0;
  const rootNorth = Math.sqrt(north);
  const damp = 1 - RIM_NORTH_WOBBLE_DAMP * north;
  return {
    radius: RIM_BASE - RIM_NORTH_PULL * north * rootNorth + wobble * damp,
    slope:
      -1.5 * RIM_NORTH_PULL * rootNorth * northSlope +
      wobbleSlope * damp -
      RIM_NORTH_WOBBLE_DAMP * wobble * northSlope,
  };
}

export function rimRadius(theta: number): number {
  return rimAt({ c: exactCos(theta), s: exactSin(theta) }).radius;
}

export function rimDistance(x: number, z: number): number {
  const { r, dir } = polar(x, z);
  return rimAt(dir).radius - r;
}

export type PlateauPropKind =
  | 'gate'
  | 'pavilion'
  | 'lantern'
  | 'boulder'
  | 'pine'
  | 'peach'
  | 'bamboo'
  | 'stele'
  | 'flagpole'
  | 'ding'
  | 'terrace';

export interface PlateauProp {
  readonly kind: PlateauPropKind;
  readonly x: number;
  readonly z: number;
  readonly yaw: number;
  readonly size: number;
}

export interface Obstacle {
  readonly x: number;
  readonly z: number;
  readonly r: number;
}

const prop = (kind: PlateauPropKind, x: number, z: number, yaw: number, size = 1): PlateauProp => ({ kind, x, z, yaw, size });

export const PLATEAU_PROPS: readonly PlateauProp[] = [
  prop('gate', -4.42, -9.91, -0.09),
  prop('pavilion', -1.12, -38.5, -0.09),
  prop('lantern', -6.54, -12.81, 0),
  prop('lantern', -2.34, -12.81, 0),
  prop('lantern', -6.38, -18.31, 0),
  prop('lantern', -2.18, -18.31, 0),
  prop('lantern', 10.9, -3.98, 0.35),
  prop('lantern', 11.08, 3.43, -0.3),
  prop('lantern', -11.08, 3.43, -2.84),
  prop('ding', 1.7, -2.6, 0.3),
  prop('flagpole', -5.9, -2.4, 0),
  prop('flagpole', 5.9, -2.4, Math.PI),
  prop('stele', -7.9, 1.8, -0.35, 0.85),
  prop('stele', 7.9, 1.8, 0.35, 0.85),
  prop('terrace', 5.6, -16.4, 0),
  prop('boulder', -13.5, -0.5, 0.7, 2.6),
  prop('boulder', 13.8, 0.8, 3.1, 3),
  prop('boulder', -9.5, -14.5, 5.5, 2.2),
  prop('boulder', -15.5, 9, 10.3, 2.4),
  prop('boulder', 16, 8.5, 12.7, 2),
  prop('pine', -15.5, 4, 0.49, 0.75),
  prop('pine', 16.5, -1.5, 2.58, 0.75),
  prop('pine', -10.3, -2.6, 1.9, 0.82),
  prop('pine', 15.5, -9.4, 4.1, 0.9),
  prop('pine', -19.96, -38.42, 4.68, 1.16),
  prop('pine', 10.5, -40.97, 5.5, 0.96),
  prop('pine', 40.08, -28.61, 1.14, 1.08),
  prop('pine', -39.11, -32.38, 1.37, 1.19),
  prop('pine', -8.49, -40.01, 2.82, 0.98),
  prop('pine', 22.54, -36.69, 0.03, 1.05),
  prop('pine', -31, -8, 2.81, 0.86),
  prop('pine', -54, 6, 3.42, 0.9),
  prop('pine', -27, 34, 0.59, 1.02),
  prop('pine', -12, 45, 5.02, 1.02),
  prop('pine', 24, 40, 3.06, 0.91),
  prop('pine', 47, 28, 1.44, 1.18),
  prop('pine', -49, -18, 3.53, 1.04),
  prop('pine', 12, -36, 5.5, 1.03),
  prop('peach', 12.5, 9.5, 0.96, 1.05),
  prop('peach', -11.2, -8.6, 2.16, 1.05),
  prop('peach', -26, -12, 2.25, 1.05),
  prop('peach', 27, -15, 4.02, 1.11),
  prop('peach', -30, 13, 3.4, 1),
  prop('bamboo', 39.6, -1.52, 0.89, 0.93),
  prop('bamboo', 35.44, 15.58, 1.39, 1.12),
  prop('bamboo', 47.65, 10.58, 2.11, 1.13),
  prop('bamboo', 35.24, 11.79, 5.12, 0.92),
  prop('bamboo', 44.51, -2.13, 2.85, 1),
  prop('bamboo', 42.61, 13.83, 1.77, 1.1),
  prop('bamboo', 36.91, 11.56, 3.71, 1.14),
  prop('bamboo', 37.72, 16.04, 2.32, 0.98),
  prop('bamboo', 40.86, 13.77, 2.67, 1.03),
];

export const GATE_PILLAR_OFFSET = 2.2;

/** Rock terrace footprint as overlapping circles in the prop's local frame (x east, z south at yaw 0). */
export const TERRACE_LOBES: readonly Obstacle[] = [
  { x: 0, z: 0, r: 3.4 },
  { x: 2.7, z: 0.7, r: 2.9 },
  { x: -3.3, z: 0.6, r: 2.6 },
  { x: 4.4, z: -2.6, r: 2.9 },
  { x: -1, z: -3.4, r: 3 },
];

const OBSTACLE_RADIUS: Record<Exclude<PlateauPropKind, 'gate' | 'terrace'>, number> = {
  pavilion: 3.1,
  lantern: 0.45,
  boulder: 0.42,
  pine: 0.55,
  peach: 0.5,
  bamboo: 0.9,
  stele: 0.62,
  flagpole: 0.35,
  ding: 0.85,
};

function local(p: PlateauProp, x: number, z: number, r: number): Obstacle {
  const c = exactCos(p.yaw);
  const s = exactSin(p.yaw);
  return { x: p.x + (x * c + z * s) * p.size, z: p.z + (-x * s + z * c) * p.size, r: r * p.size };
}

function obstaclesOf(p: PlateauProp): Obstacle[] {
  if (p.kind === 'gate') {
    return [local(p, -GATE_PILLAR_OFFSET, 0, 0.55), local(p, GATE_PILLAR_OFFSET, 0, 0.55)];
  }
  if (p.kind === 'terrace') return TERRACE_LOBES.map((l) => local(p, l.x, l.z, l.r));
  return [{ x: p.x, z: p.z, r: OBSTACLE_RADIUS[p.kind] * p.size }];
}

export const PLATEAU_OBSTACLES: readonly Obstacle[] = PLATEAU_PROPS.flatMap(obstaclesOf);

export function obstacleDistance(x: number, z: number): number {
  let best = Infinity;
  for (const o of PLATEAU_OBSTACLES) {
    const dx = x - o.x;
    const dz = z - o.z;
    const d = Math.sqrt(dx * dx + dz * dz) - o.r;
    if (d < best) best = d;
  }
  return best;
}

function rimWalkableDistance(x: number, z: number): number {
  const { r, dir } = polar(x, z);
  const rim = rimAt(dir);
  const tilt = rim.slope / rim.radius;
  return (rim.radius - r) / Math.sqrt(1 + tilt * tilt) - WALK_EDGE_MARGIN;
}

export function walkableDistance(x: number, z: number): number {
  return Math.min(rimWalkableDistance(x, z), obstacleDistance(x, z));
}

export const PLATEAU_WALKABLE = { distanceToEdge: walkableDistance } as const;

export interface StreamCoords {
  u: number;
  s: number;
  halfWidth: number;
  slope: number;
}

export function streamCoords(x: number, z: number): StreamCoords {
  const dx = x - STREAM_ORIGIN.x;
  const dz = z - STREAM_ORIGIN.z;
  const u = dx * STREAM_DIR.x + dz * STREAM_DIR.z;
  const v = -dx * STREAM_DIR.z + dz * STREAM_DIR.x;
  const a = u * STREAM.freqA + STREAM.phaseA;
  const b = u * STREAM.freqB + STREAM.phaseB;
  const centre = STREAM.wiggleA * exactSin(a) + STREAM.wiggleB * exactSin(b);
  const slope = STREAM.wiggleA * STREAM.freqA * exactCos(a) + STREAM.wiggleB * STREAM.freqB * exactCos(b);
  const halfWidth = STREAM.halfWidth + STREAM.widthVar * exactSin(u * STREAM.widthFreq + STREAM.widthPhase);
  return { u, s: v - centre, halfWidth, slope };
}

function lakeRadius(dir: Rotor): number {
  const p2 = rotorMul(dir, dir);
  const p3 = rotorMul(p2, dir);
  const p5 = rotorMul(p3, p2);
  return LAKE.radius * (1 + 0.12 * sinShifted(p3, LAKE_PHASE_3) + 0.07 * sinShifted(p5, LAKE_PHASE_5));
}

export function waterDistance(x: number, z: number): number {
  const { u, s, halfWidth, slope } = streamCoords(x, z);
  let stream = (Math.abs(s) - halfWidth) / Math.sqrt(1 + slope * slope);
  if (u < STREAM.uMin) stream = Math.max(stream, STREAM.uMin - u);
  if (u > STREAM.uMax) stream = Math.max(stream, u - STREAM.uMax);
  const lake = polar(x - LAKE.x, z - LAKE.z);
  return Math.min(stream, lake.r - lakeRadius(lake.dir));
}

export function isLand(x: number, z: number, margin = 2): boolean {
  return rimDistance(x, z) > margin && waterDistance(x, z) > 0.4 && obstacleDistance(x, z) > margin;
}
