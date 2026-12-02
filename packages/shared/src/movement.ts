export type MovementMode = 'ground' | 'takeoff' | 'flight' | 'landing';

export interface MovementState {
  x: number;
  z: number;
  altitude: number;
  facing: number;
  mode: MovementMode;
  vx: number;
  vz: number;
  vy: number;
  modeTime: number;
}

export interface MovementInput {
  moveX: number;
  moveZ: number;
  toggleFlight: boolean;
}

export const MOVEMENT = {
  tickRate: 30,
  groundSpeed: 6,
  flightSpeed: 14,
  flightAltitude: 6,
  climbRate: 12,
  climbAccel: 60,
  takeoffWindup: 0.1,
  groundAccel: 60,
  groundDecel: 80,
  flightAccel: 35,
  flightDecel: 40,
  groundTurnRate: 14,
  flightTurnRate: 8,
  maxStepDt: 0.25,
} as const;

export const MOVEMENT_DT = 1 / MOVEMENT.tickRate;

const PI = Math.PI;
const TAU = 2 * Math.PI;
const FACING_DEADZONE = 1e-3;
const CLIMB_BRAKE_FACTOR = 0.8;

export function createMovementState(x = 0, z = 0): MovementState {
  return { x, z, altitude: 0, facing: 0, mode: 'ground', vx: 0, vz: 0, vy: 0, modeTime: 0 };
}

export function isAirborne(mode: MovementMode): boolean {
  return mode !== 'ground';
}

export function maxPlanarSpeed(altitude: number): number {
  const t = clamp(altitude / MOVEMENT.flightAltitude, 0, 1);
  return MOVEMENT.groundSpeed + (MOVEMENT.flightSpeed - MOVEMENT.groundSpeed) * t;
}

export function planarSpeed(s: MovementState): number {
  return Math.sqrt(s.vx * s.vx + s.vz * s.vz);
}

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

export function sanitizeMovementInput(input: MovementInput): MovementInput {
  let mx = finiteOr0(input.moveX);
  let mz = finiteOr0(input.moveZ);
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

export function stepMovement(s: MovementState, input: MovementInput, dt: number): MovementState {
  if (!(dt > 0) || !Number.isFinite(dt)) return { ...s };
  dt = Math.min(dt, MOVEMENT.maxStepDt);
  const { moveX: ix, moveZ: iz, toggleFlight } = sanitizeMovementInput(input);

  let mode = s.mode;
  let modeTime = s.modeTime;
  if (toggleFlight) {
    mode = mode === 'ground' || mode === 'landing' ? 'takeoff' : 'landing';
    modeTime = 0;
  }
  modeTime += dt;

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
  const speed = Math.sqrt(vx * vx + vz * vz);
  if (speed > maxSpeed) {
    vx *= maxSpeed / speed;
    vz *= maxSpeed / speed;
  }

  let facing = s.facing;
  if (ix * ix + iz * iz > FACING_DEADZONE * FACING_DEADZONE) {
    // atan2 may differ by one ulp across JS engines; nothing else in the state depends on facing.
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
