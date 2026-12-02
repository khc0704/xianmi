// Authoritative movement simulation, shared by client (prediction) and server (authority).
// Owner: gameplay engineer. Must stay pure and deterministic: no DOM, no three.js, no Date/Math.random.
//
// The world is simulated on the XZ plane (2.5D). Height is not physics: ground mode is altitude 0,
// flight mode (御劍/飛行) is an altitude *state* the server can validate with simple bounds.

export type MovementMode = 'ground' | 'flight';

export interface MovementState {
  x: number;
  z: number;
  /** Metres above the ground plane. */
  altitude: number;
  /** Radians around +Y; 0 faces +Z. */
  facing: number;
  mode: MovementMode;
}

export interface MovementInput {
  /** Desired direction on the world XZ plane; magnitude is clamped to 1 (analog sticks give < 1). */
  moveX: number;
  moveZ: number;
  /** Edge-triggered: switch between ground and flight on this tick. */
  toggleFlight: boolean;
}

export const MOVEMENT = {
  /** Simulation tick rate (Hz). The future server runs the same rate. */
  tickRate: 30,
  groundSpeed: 6,
  flightSpeed: 14,
  flightAltitude: 6,
  /** Altitude change speed (m/s) when taking off / landing. */
  climbRate: 10,
} as const;

export function createMovementState(x = 0, z = 0): MovementState {
  return { x, z, altitude: 0, facing: 0, mode: 'ground' };
}

/** STUB — minimal implementation; the gameplay team owns refining it (accel, turning, tests). */
export function stepMovement(s: MovementState, input: MovementInput, dt: number): MovementState {
  const mode: MovementMode = input.toggleFlight
    ? s.mode === 'ground'
      ? 'flight'
      : 'ground'
    : s.mode;
  let mx = input.moveX;
  let mz = input.moveZ;
  const len = Math.hypot(mx, mz);
  if (len > 1) {
    mx /= len;
    mz /= len;
  }
  const speed = mode === 'flight' ? MOVEMENT.flightSpeed : MOVEMENT.groundSpeed;
  const targetAlt = mode === 'flight' ? MOVEMENT.flightAltitude : 0;
  const dAlt = Math.max(
    -MOVEMENT.climbRate * dt,
    Math.min(MOVEMENT.climbRate * dt, targetAlt - s.altitude),
  );
  return {
    x: s.x + mx * speed * dt,
    z: s.z + mz * speed * dt,
    altitude: s.altitude + dAlt,
    facing: len > 0.01 ? Math.atan2(mx, mz) : s.facing,
    mode,
  };
}
