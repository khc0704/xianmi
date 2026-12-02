// World layout of the M0 showcase zone: one source of truth used both on the CPU (prop placement,
// meshes) and mirrored in TSL (ground shader). Units: metres. Screen-up = world -Z ("north").
// Owner: technical artist (render team).
//
//   - Plateau (仙山之巔): flat ground y = 0 out to an irregular cliff rim (rimRadius). The rim is
//     closest to the north (~40 m) so the drop into the sea of clouds frames the top of the screen.
//   - Clear zone: r < CLEAR_RADIUS has no blocking props (movement testing).
//   - Stream: winds SW -> NE a few metres north of the origin, feeding a lake in the south-west.
//   - Sea of clouds: peaks (遠山) rise from mist far below the rim on every side.
import { clamp } from './random';

export const CLEAR_RADIUS = 25;

/** Plateau rim radius (m) at polar angle theta = atan2(z, x). North (-Z) is theta = -PI/2. */
export function rimRadius(theta: number): number {
  const north = Math.max(0, -Math.sin(theta));
  const base = 66 - 24 * Math.pow(north, 1.4);
  const wobble =
    2.6 * Math.sin(3 * theta + 0.7) + 1.7 * Math.sin(5 * theta + 2.1) + 0.9 * Math.sin(9 * theta + 0.3);
  return base + wobble * (1 - 0.35 * north);
}

/** Stream: axis through STREAM_ORIGIN along STREAM_DIR; centreline wiggles sideways. */
export const STREAM_ORIGIN = { x: 1, z: -10 } as const;
export const STREAM_DIR = { x: Math.cos(-0.52), z: Math.sin(-0.52) } as const; // toward NE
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
  /** Along-axis extent (u) — beyond these it ends (lake at the low end, rim at the high end). */
  uMin: -48,
  uMax: 70,
} as const;

export const LAKE = { x: -40, z: 19, radius: 11.5 } as const;

/** Stream-local coordinates of a world point: u along the axis, s across from the centreline. */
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
  const halfWidth = STREAM.halfWidth + STREAM.widthVar * Math.sin(u * STREAM.widthFreq + 0.4);
  return { u, s: v - c, halfWidth, slope: dc };
}

/** Signed distance (m) to water (negative inside the stream or lake). */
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

/** Distance (m) inside the plateau from the rim (negative = over the abyss). */
export function rimDistance(x: number, z: number): number {
  return rimRadius(Math.atan2(z, x)) - Math.hypot(x, z);
}

/** True when a point is on the plateau, dry, and at least `margin` from the rim. */
export function isLand(x: number, z: number, margin = 2): boolean {
  return rimDistance(x, z) > margin && waterDistance(x, z) > 0.4;
}

/** Ground-data texture covers [-GROUND_EXTENT, GROUND_EXTENT]² in XZ. */
export const GROUND_EXTENT = 90;

export const groundUV = (x: number, z: number): [number, number] => [
  clamp((x + GROUND_EXTENT) / (2 * GROUND_EXTENT), 0, 1),
  clamp((z + GROUND_EXTENT) / (2 * GROUND_EXTENT), 0, 1),
];
