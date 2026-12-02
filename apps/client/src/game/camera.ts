// 2.5D follow camera. Owner: gameplay engineer.
// CONTRACT: `createFollowCamera` + `FollowCamera` are consumed by main.ts and game/.
import { MathUtils, PerspectiveCamera, Vector3 } from 'three/webgpu';

/** Optional per-frame hints from the game; without them the camera derives what it needs. */
export interface CameraHint {
  /** Target's planar velocity (m/s), used for look-ahead. */
  velocityX: number;
  velocityZ: number;
  /** 0 = on the ground, 1 = at cruise flight altitude. Drives the raise / pull-back. */
  flight01: number;
}

export interface FollowCamera {
  readonly camera: PerspectiveCamera;
  /**
   * Point the camera is centred on (smoothed player position + look-ahead), projected onto the
   * ground plane (y = 0) — use it to anchor ground-level scenery, fog, shadow frustums, etc.
   */
  readonly focus: Vector3;
  /** Actual smoothed look-at point (includes the target's altitude / chest height). */
  readonly lookAt: Vector3;
  /**
   * Fixed camera yaw (radians around +Y). 0 = camera sits on +Z looking toward -Z, so
   * screen up = world (-sin yaw, -cos yaw) on XZ and screen right = (cos yaw, -sin yaw).
   */
  readonly yaw: number;
  /** Track a target; called once per rendered frame. `target.y` is the target's altitude. */
  update(dt: number, target: Vector3, hint?: CameraHint): void;
  setAspect(aspect: number): void;
  /**
   * Add a screen shake. `intensity` ~ trauma: 0.15 light hit, 0.4 heavy hit, 1 = earthquake
   * (clamped to 1.5). Overlapping shakes add up. Decays over `durationSec`.
   */
  shake(intensity: number, durationSec: number): void;
  /** Skip smoothing on the next update (spawn, teleport, respawn). */
  snap(): void;
}

const DEG = Math.PI / 180;
const RIG = {
  yaw: 0,
  fov: 40,
  /** Extra vertical FOV (degrees) in tall portrait screens. */
  portraitFovBoost: 8,
  pitch: 50 * DEG,
  distance: 20,
  /** Flight: raise the angle and pull back to show more of the world below. */
  flightPitch: 55 * DEG,
  flightDistance: 27,
  /** Look-at height above the feet (chest), so the character sits at screen centre. */
  lookHeight: 1.1,
  /** Fraction of the target's altitude the camera follows (the rest reads as "being up high"). */
  altitudeFollow: 0.85,
  /** Look-ahead: seconds of (smoothed) velocity, capped per mode. */
  lookAheadTime: 0.5,
  lookAheadMaxGround: 3,
  lookAheadMaxFlight: 5.5,
  /** Velocity smoothing time constant for look-ahead (s). */
  lookAheadSmoothing: 0.3,
  /** Critically-damped spring angular frequencies (rad/s): higher = tighter. */
  followOmega: 7,
  followOmegaY: 5,
  zoomOmega: 3.5,
  /** Minimum visible world width (m) at the focus distance; portrait screens pull back to keep it. */
  minVisibleWidth: 15,
  maxPortraitPull: 2,
  /** Shake. */
  shakeOffset: 0.5,
  shakeRoll: 2 * DEG,
  shakeFrequency: 22,
} as const;

const MAX_DT = 0.1;

/** One axis of a critically damped spring, stepped exactly (stable for any dt). */
class Spring {
  value = 0;
  velocity = 0;
  step(target: number, omega: number, dt: number): number {
    const delta = this.value - target;
    const tmp = (this.velocity + omega * delta) * dt;
    const exp = Math.exp(-omega * dt);
    this.velocity = (this.velocity - omega * tmp) * exp;
    this.value = target + (delta + tmp) * exp;
    return this.value;
  }
  reset(value: number): void {
    this.value = value;
    this.velocity = 0;
  }
}

/** Smooth 1D value noise in [-1, 1] (hash lattice + smoothstep), with a per-channel seed. */
function hash(i: number, seed: number): number {
  let h = Math.imul(i ^ Math.imul(seed, 0x27d4eb2d), 0x9e3779b1);
  h = Math.imul(h ^ (h >>> 15), 0x85ebca6b);
  h ^= h >>> 13;
  return (h & 0xffff) / 32767.5 - 1;
}
function noise1(t: number, seed: number): number {
  const i = Math.floor(t);
  const f = t - i;
  const u = f * f * (3 - 2 * f);
  const a = hash(i, seed);
  return a + (hash(i + 1, seed) - a) * u;
}
/** Two octaves: a punchy base plus finer jitter. */
function shakeNoise(t: number, seed: number): number {
  return 0.72 * noise1(t, seed) + 0.28 * noise1(t * 2.31 + 17.3, seed + 101);
}

interface ShakeImpulse {
  amp: number;
  duration: number;
  age: number;
}

export function createFollowCamera(aspect: number): FollowCamera {
  const camera = new PerspectiveCamera(RIG.fov, aspect, 0.5, 600);
  const focus = new Vector3();
  const lookAt = new Vector3();

  const fx = new Spring();
  const fy = new Spring();
  const fz = new Spring();
  const pitch = new Spring();
  const distance = new Spring();
  const fov = new Spring();
  const flight = new Spring();
  let velX = 0;
  let velZ = 0;
  let prevTargetX = 0;
  let prevTargetZ = 0;
  let snapNext = true;
  let currentAspect = aspect;

  const shakes: ShakeImpulse[] = [];
  let shakeClock = 0;
  const reduceMotion =
    typeof window !== 'undefined' &&
    (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false);

  const yaw = RIG.yaw;
  const sinYaw = Math.sin(yaw);
  const cosYaw = Math.cos(yaw);

  /** Vertical FOV and distance multiplier for the current aspect (portrait pulls back). */
  const framing = () => {
    const portrait01 = MathUtils.clamp((1 - currentAspect) / 0.5, 0, 1);
    const vfov = RIG.fov + RIG.portraitFovBoost * portrait01;
    const halfTan = Math.tan((vfov * DEG) / 2);
    const needed = RIG.minVisibleWidth / (2 * halfTan * Math.max(currentAspect, 0.1));
    const pull = MathUtils.clamp(needed / RIG.distance, 1, RIG.maxPortraitPull);
    return { vfov, pull };
  };

  const update = (rawDt: number, target: Vector3, hint?: CameraHint) => {
    const dt = MathUtils.clamp(Number.isFinite(rawDt) ? rawDt : 0, 0, MAX_DT);

    // --- Target velocity (hint, else finite difference) smoothed for look-ahead ------------
    let tvx: number;
    let tvz: number;
    if (hint) {
      tvx = hint.velocityX;
      tvz = hint.velocityZ;
    } else if (dt > 0 && !snapNext) {
      tvx = (target.x - prevTargetX) / dt;
      tvz = (target.z - prevTargetZ) / dt;
    } else {
      tvx = 0;
      tvz = 0;
    }
    prevTargetX = target.x;
    prevTargetZ = target.z;
    const k = snapNext ? 1 : 1 - Math.exp(-dt / RIG.lookAheadSmoothing);
    velX += (tvx - velX) * k;
    velZ += (tvz - velZ) * k;

    const flightTarget = MathUtils.clamp(hint?.flight01 ?? 0, 0, 1);
    if (snapNext) flight.reset(flightTarget);
    else flight.step(flightTarget, RIG.zoomOmega, dt);
    const f01 = MathUtils.clamp(flight.value, 0, 1);

    const maxAhead = MathUtils.lerp(RIG.lookAheadMaxGround, RIG.lookAheadMaxFlight, f01);
    let aheadX = velX * RIG.lookAheadTime;
    let aheadZ = velZ * RIG.lookAheadTime;
    const aheadLen = Math.hypot(aheadX, aheadZ);
    if (aheadLen > maxAhead) {
      aheadX *= maxAhead / aheadLen;
      aheadZ *= maxAhead / aheadLen;
    }

    // --- Desired rig ----------------------------------------------------------------------
    const { vfov, pull } = framing();
    const desiredX = target.x + aheadX;
    const desiredY = target.y * RIG.altitudeFollow + RIG.lookHeight;
    const desiredZ = target.z + aheadZ;
    const desiredPitch = MathUtils.lerp(RIG.pitch, RIG.flightPitch, f01);
    const desiredDist = MathUtils.lerp(RIG.distance, RIG.flightDistance, f01) * pull;

    if (snapNext) {
      fx.reset(desiredX);
      fy.reset(desiredY);
      fz.reset(desiredZ);
      pitch.reset(desiredPitch);
      distance.reset(desiredDist);
      fov.reset(vfov);
      snapNext = false;
    } else {
      fx.step(desiredX, RIG.followOmega, dt);
      fy.step(desiredY, RIG.followOmegaY, dt);
      fz.step(desiredZ, RIG.followOmega, dt);
      pitch.step(desiredPitch, RIG.zoomOmega, dt);
      distance.step(desiredDist, RIG.zoomOmega, dt);
      fov.step(vfov, RIG.zoomOmega, dt);
    }

    lookAt.set(fx.value, fy.value, fz.value);
    focus.set(fx.value, 0, fz.value);

    // --- Place camera -----------------------------------------------------------------------
    const p = pitch.value;
    const d = distance.value;
    const horiz = Math.cos(p) * d;
    camera.position.set(
      lookAt.x + sinYaw * horiz,
      lookAt.y + Math.sin(p) * d,
      lookAt.z + cosYaw * horiz,
    );
    if (Math.abs(camera.fov - fov.value) > 1e-4) {
      camera.fov = fov.value;
      camera.updateProjectionMatrix();
    }
    camera.lookAt(lookAt);

    // --- Shake (applied on top of the smoothed rig, never fed back into it) -----------------
    shakeClock += dt;
    let trauma = 0;
    for (let i = shakes.length - 1; i >= 0; i--) {
      const s = shakes[i]!;
      s.age += dt;
      const left = 1 - s.age / s.duration;
      if (left <= 0) {
        shakes.splice(i, 1);
        continue;
      }
      trauma += s.amp * left * left; // sharp hit, quick tail
    }
    if (trauma > 0) {
      trauma = Math.min(trauma, 1.5) * (reduceMotion ? 0.35 : 1);
      const t = shakeClock * RIG.shakeFrequency;
      camera.translateX(shakeNoise(t, 1) * trauma * RIG.shakeOffset);
      camera.translateY(shakeNoise(t, 2) * trauma * RIG.shakeOffset);
      camera.rotateZ(shakeNoise(t * 0.8, 3) * trauma * RIG.shakeRoll);
    }
  };

  return {
    camera,
    focus,
    lookAt,
    yaw,
    update,
    setAspect: (a) => {
      if (!(a > 0) || !Number.isFinite(a)) return;
      currentAspect = a;
      camera.aspect = a;
      camera.updateProjectionMatrix();
    },
    shake: (intensity, durationSec) => {
      if (!(intensity > 0) || !(durationSec > 0)) return;
      if (!Number.isFinite(intensity) || !Number.isFinite(durationSec)) return;
      shakes.push({ amp: Math.min(intensity, 1.5), duration: Math.min(durationSec, 5), age: 0 });
      if (shakes.length > 8) shakes.shift();
    },
    snap: () => {
      snapNext = true;
    },
  };
}
