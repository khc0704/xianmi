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

export function walkableDistance(x: number, z: number): number {
  const { r, dir } = polar(x, z);
  const rim = rimAt(dir);
  const tilt = rim.slope / rim.radius;
  return (rim.radius - r) / Math.sqrt(1 + tilt * tilt) - WALK_EDGE_MARGIN;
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
  return rimDistance(x, z) > margin && waterDistance(x, z) > 0.4;
}
