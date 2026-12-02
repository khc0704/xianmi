// Authoritative movement simulation, shared by client (prediction) and server (authority).
// Owner: gameplay engineer. Must stay pure and deterministic: no DOM, no three.js, no Date/Math.random.
//
// The world is simulated on the XZ plane (2.5D). Height is not physics: ground mode is altitude 0,
// flight mode (御劍/飛行) is an altitude *state* the server can validate with simple bounds.
//
// Determinism notes:
// - Only IEEE-exact arithmetic (+ - * / Math.sqrt, Math.floor, comparisons) feeds position, velocity
//   and altitude, so the same inputs give bit-identical results on every JS engine.
// - `facing` uses Math.atan2, which the spec leaves implementation-approximated: it is bit-identical
//   on the same engine (client prediction vs. replay, server vs. server) but may differ in the last
//   ulp between engines. Nothing else in the state depends on `facing`, so such a difference can
//   never feed back into position.

/**
 * - `ground`: on foot, altitude 0.
 * - `takeoff`: the sword has been summoned; altitude rises toward `MOVEMENT.flightAltitude`.
 * - `flight`: cruising (御劍) at flight altitude.
 * - `landing`: descending toward the ground; becomes `ground` on touch-down.
 * Everything except `ground` shows the flying sword (see `isAirborne`).
 */
export type MovementMode = 'ground' | 'takeoff' | 'flight' | 'landing';

export interface MovementState {
  x: number;
  z: number;
  /** Metres above the ground plane. Always within [0, MOVEMENT.flightAltitude]. */
  altitude: number;
  /** Radians around +Y; 0 faces +Z. Normalised to [-PI, PI). */
  facing: number;
  mode: MovementMode;
  /** Planar velocity on the XZ plane (m/s). */
  vx: number;
  vz: number;
  /** Vertical (altitude) velocity (m/s); non-zero only while taking off / landing. */
  vy: number;
  /** Seconds spent in the current `mode`. */
  modeTime: number;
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
  /** Maximum altitude change speed (m/s) while taking off / landing (server-side bound). */
  climbRate: 12,
  /** Vertical acceleration (m/s²) used to ramp the climb up and ease it out. */
  climbAccel: 60,
  /** Sword-summon anticipation (s) after pressing take-off before the feet leave the ground. */
  takeoffWindup: 0.1,
  /** Planar acceleration / deceleration (m/s²). Ground is near-instant (action-game feel). */
  groundAccel: 60,
  groundDecel: 80,
  flightAccel: 35,
  flightDecel: 40,
  /** Max facing turn rate (rad/s). */
  groundTurnRate: 14,
  flightTurnRate: 8,
  /** Steps longer than this are clamped (a caller hiccup must not teleport the player). */
  maxStepDt: 0.25,
} as const;

/** Fixed simulation step in seconds. */
export const MOVEMENT_DT = 1 / MOVEMENT.tickRate;

const PI = Math.PI;
const TAU = 2 * Math.PI;
/** Inputs shorter than this do not change facing. */
const FACING_DEADZONE = 1e-3;
/** The climb profile brakes a little gentler than it accelerates so it can always track the curve. */
const CLIMB_BRAKE_FACTOR = 0.8;

export function createMovementState(x = 0, z = 0): MovementState {
  return { x, z, altitude: 0, facing: 0, mode: 'ground', vx: 0, vz: 0, vy: 0, modeTime: 0 };
}

/** True when the flying sword is out (taking off, flying or landing). */
export function isAirborne(mode: MovementMode): boolean {
  return mode !== 'ground';
}

/**
 * Planar speed cap for a given altitude: ground speed on the ground, flight speed at cruise altitude,
 * blended linearly in between so take-off / landing change speed smoothly. Servers validate with this.
 */
export function maxPlanarSpeed(altitude: number): number {
  const t = clamp(altitude / MOVEMENT.flightAltitude, 0, 1);
  return MOVEMENT.groundSpeed + (MOVEMENT.flightSpeed - MOVEMENT.groundSpeed) * t;
}

export function planarSpeed(s: MovementState): number {
  return Math.sqrt(s.vx * s.vx + s.vz * s.vz);
}

/**
 * Validation hook (anti-cheat §7.2/§7.3): every state produced by `stepMovement` satisfies this.
 * A small tolerance absorbs float rounding.
 */
export function isWithinMovementBounds(s: MovementState, epsilon = 1e-9): boolean {
  const finite =
    Number.isFinite(s.x) &&
    Number.isFinite(s.z) &&
    Number.isFinite(s.altitude) &&
    Number.isFinite(s.facing) &&
    Number.isFinite(s.vx) &&
    Number.isFinite(s.vz) &&
    Number.isFinite(s.vy) &&
    Number.isFinite(s.modeTime);
  if (!finite) return false;
  if (s.altitude < -epsilon || s.altitude > MOVEMENT.flightAltitude + epsilon) return false;
  if (Math.abs(s.vy) > MOVEMENT.climbRate + epsilon) return false;
  if (s.mode === 'ground' && (s.altitude !== 0 || s.vy !== 0)) return false;
  return planarSpeed(s) <= maxPlanarSpeed(s.altitude) + epsilon;
}

/**
 * Input sanitisation (anti-cheat §7.3): non-finite axes become 0, the direction is clamped to
 * magnitude 1 (huge values are scaled down without overflowing), and only a literal `true` toggles.
 */
export function sanitizeMovementInput(input: MovementInput): MovementInput {
  let mx = finiteOr0(input.moveX);
  let mz = finiteOr0(input.moveZ);
  // Pre-scale by the largest component so x*x + z*z cannot overflow for huge finite values.
  const big = Math.max(Math.abs(mx), Math.abs(mz));
  if (big > 1) {
    mx /= big;
    mz /= big;
  }
  const len = Math.sqrt(mx * mx + mz * mz);
  if (len > 1) {
    mx /= len;
    mz /= len;
  }
  return { moveX: mx, moveZ: mz, toggleFlight: input.toggleFlight === true };
}

/** Advance the movement state by `dt` seconds. Pure: never mutates `s` or `input`. */
export function stepMovement(s: MovementState, input: MovementInput, dt: number): MovementState {
  if (!(dt > 0) || !Number.isFinite(dt)) return { ...s };
  dt = Math.min(dt, MOVEMENT.maxStepDt);
  const { moveX: ix, moveZ: iz, toggleFlight } = sanitizeMovementInput(input);

  // --- Mode (edge-triggered toggle; reversible mid-transition) -------------------------------
  let mode = s.mode;
  let modeTime = s.modeTime;
  if (toggleFlight) {
    mode = mode === 'ground' || mode === 'landing' ? 'takeoff' : 'landing';
    modeTime = 0;
  }
  modeTime += dt;

  // --- Altitude: accelerate, cruise at climbRate, brake into the target (no overshoot) -------
  // The wind-up only applies when leaving the ground; reversing a landing mid-air climbs at once.
  const windingUp = mode === 'takeoff' && s.altitude === 0 && modeTime <= MOVEMENT.takeoffWindup;
  const targetAlt =
    (mode === 'takeoff' && !windingUp) || mode === 'flight' ? MOVEMENT.flightAltitude : 0;
  let altitude = s.altitude;
  let vy = s.vy;
  const dAlt = targetAlt - altitude;
  if (dAlt === 0) {
    vy = 0;
  } else {
    const dir = dAlt > 0 ? 1 : -1;
    const brakeSpeed = Math.sqrt(2 * MOVEMENT.climbAccel * CLIMB_BRAKE_FACTOR * Math.abs(dAlt));
    const desiredVy = dir * Math.min(MOVEMENT.climbRate, brakeSpeed);
    vy = approach(vy, desiredVy, MOVEMENT.climbAccel * dt);
    const next = altitude + vy * dt;
    if (dir > 0 ? next >= targetAlt : next <= targetAlt) {
      altitude = targetAlt;
      vy = 0;
    } else {
      altitude = next;
    }
  }
  altitude = clamp(altitude, 0, MOVEMENT.flightAltitude);
  if (mode === 'takeoff' && altitude === MOVEMENT.flightAltitude) {
    mode = 'flight';
    modeTime = 0;
  } else if (mode === 'landing' && altitude === 0) {
    mode = 'ground';
    modeTime = 0;
    vy = 0;
  }

  // --- Planar velocity: snappy accel toward the target velocity, faster decel / reversal ------
  const maxSpeed = maxPlanarSpeed(altitude);
  const airborne = isAirborne(mode);
  const accel = airborne ? MOVEMENT.flightAccel : MOVEMENT.groundAccel;
  const decel = airborne ? MOVEMENT.flightDecel : MOVEMENT.groundDecel;
  const tvx = ix * maxSpeed;
  const tvz = iz * maxSpeed;
  let vx = s.vx;
  let vz = s.vz;
  const speedNow = Math.sqrt(vx * vx + vz * vz);
  const targetSpeed = Math.sqrt(tvx * tvx + tvz * tvz);
  // Speeding up along (or across from rest) the current heading uses `accel`; slowing down,
  // turning hard or reversing uses the stronger `decel`, which is what makes turns feel crisp.
  const rate = targetSpeed > speedNow && vx * tvx + vz * tvz >= 0 ? accel : decel;
  const dvx = tvx - vx;
  const dvz = tvz - vz;
  const dvLen = Math.sqrt(dvx * dvx + dvz * dvz);
  const maxDv = rate * dt;
  if (dvLen <= maxDv) {
    vx = tvx;
    vz = tvz;
  } else {
    vx += (dvx / dvLen) * maxDv;
    vz += (dvz / dvLen) * maxDv;
  }
  // Hard cap (the cap shrinks while landing; this keeps the server bound exact).
  const speed = Math.sqrt(vx * vx + vz * vz);
  if (speed > maxSpeed) {
    vx *= maxSpeed / speed;
    vz *= maxSpeed / speed;
  }

  // --- Facing: turn toward the intended direction at a bounded rate --------------------------
  let facing = s.facing;
  if (ix * ix + iz * iz > FACING_DEADZONE * FACING_DEADZONE) {
    const target = Math.atan2(ix, iz);
    const diff = wrapAngle(target - facing);
    const maxTurn = (airborne ? MOVEMENT.flightTurnRate : MOVEMENT.groundTurnRate) * dt;
    facing = wrapAngle(facing + clamp(diff, -maxTurn, maxTurn));
  }

  return {
    x: s.x + vx * dt,
    z: s.z + vz * dt,
    altitude,
    facing,
    mode,
    vx,
    vz,
    vy,
    modeTime,
  };
}

/** Wrap an angle into [-PI, PI). */
export function wrapAngle(a: number): number {
  return a - TAU * Math.floor((a + PI) / TAU);
}

function approach(value: number, target: number, maxDelta: number): number {
  if (value < target) return Math.min(value + maxDelta, target);
  if (value > target) return Math.max(value - maxDelta, target);
  return value;
}

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

function finiteOr0(v: unknown): number {
  return typeof v === 'number' && Number.isFinite(v) ? v : 0;
}
