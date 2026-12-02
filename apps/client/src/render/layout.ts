import { clamp } from './random';

export const CLEAR_RADIUS = 25;

export function rimRadius(theta: number): number {
  const north = Math.max(0, -Math.sin(theta));
  const base = 66 - 24 * north * Math.sqrt(north);
  const wobble =
    2.6 * Math.sin(3 * theta + 0.7) + 1.7 * Math.sin(5 * theta + 2.1) + 0.9 * Math.sin(9 * theta + 0.3);
  return base + wobble * (1 - 0.35 * north);
}

export const STREAM_ORIGIN = { x: 1, z: -10 } as const;
export const STREAM_DIR = { x: Math.cos(-0.52), z: Math.sin(-0.52) } as const;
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

export function streamCoords(x: number, z: number): { u: number; s: number; halfWidth: number; slope: number } {
  const dx = x - STREAM_ORIGIN.x;
  const dz = z - STREAM_ORIGIN.z;
  const u = dx * STREAM_DIR.x + dz * STREAM_DIR.z;
  const v = -dx * STREAM_DIR.z + dz * STREAM_DIR.x;
  const c =
    STREAM.wiggleA * Math.sin(u * STREAM.freqA + STREAM.phaseA) +
    STREAM.wiggleB * Math.sin(u * STREAM.freqB + STREAM.phaseB);
  const dc =
    STREAM.wiggleA * STREAM.freqA * Math.cos(u * STREAM.freqA + STREAM.phaseA) +
    STREAM.wiggleB * STREAM.freqB * Math.cos(u * STREAM.freqB + STREAM.phaseB);
  const halfWidth = STREAM.halfWidth + STREAM.widthVar * Math.sin(u * STREAM.widthFreq + STREAM.widthPhase);
  return { u, s: v - c, halfWidth, slope: dc };
}

export function waterDistance(x: number, z: number): number {
  const { u, s, halfWidth, slope } = streamCoords(x, z);
  let stream = (Math.abs(s) - halfWidth) / Math.sqrt(1 + slope * slope);
  if (u < STREAM.uMin) stream = Math.max(stream, STREAM.uMin - u);
  if (u > STREAM.uMax) stream = Math.max(stream, u - STREAM.uMax);
  const lx = x - LAKE.x;
  const lz = z - LAKE.z;
  const a = Math.atan2(lz, lx);
  const lakeR = LAKE.radius * (1 + 0.12 * Math.sin(3 * a + 1.3) + 0.07 * Math.sin(5 * a + 0.2));
  const lake = Math.hypot(lx, lz) - lakeR;
  return Math.min(stream, lake);
}

export function rimDistance(x: number, z: number): number {
  return rimRadius(Math.atan2(z, x)) - Math.hypot(x, z);
}

export function isLand(x: number, z: number, margin = 2): boolean {
  return rimDistance(x, z) > margin && waterDistance(x, z) > 0.4;
}

export const GROUND_EXTENT = 90;

export const groundUV = (x: number, z: number): [number, number] => [
  clamp((x + GROUND_EXTENT) / (2 * GROUND_EXTENT), 0, 1),
  clamp((z + GROUND_EXTENT) / (2 * GROUND_EXTENT), 0, 1),
];
