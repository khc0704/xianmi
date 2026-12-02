import { MathUtils, PerspectiveCamera, Vector3 } from 'three/webgpu';

export interface CameraHint {
  velocityX: number;
  velocityZ: number;
  flight01: number;
  aimX?: number;
  aimZ?: number;
  combat01?: number;
}

export interface FollowCamera {
  readonly camera: PerspectiveCamera;
  readonly focus: Vector3;
  readonly lookAt: Vector3;
  readonly yaw: number;
  readonly pitch: number;
  readonly zoom: number;
  update(dt: number, target: Vector3, hint?: CameraHint): void;
  setAspect(aspect: number): void;
  setViewport(widthPx: number, heightPx: number): void;
  zoomBy(steps: number): void;
  shake(intensity: number, durationSec: number): void;
  snap(): void;
}

const DEG = Math.PI / 180;

export const RIG = {
  yaw: 0,
  fov: 38,
  portraitFovBoost: 2,
  pitch: 40 * DEG,
  playerDrop: 0.2,
  flightPull: 1.35,
  distanceMin: 0.8,
  distanceMax: 1.25,
  distanceMaxFlight: 1.35,
  bodyHeight: 1.9,
  bodyFractionDesktop: 0.13,
  bodyFractionPhone: 0.135,
  phoneShortSide: 430,
  desktopShortSide: 720,
  minVisibleWidth: 9,
  minDistance: 7,
  maxDistance: 40,
  combatZoom: 0.95,
  combatHold: 1.5,
  combatInOmega: 2.4,
  combatOutOmega: 1.1,
  zoomMin: 0.8,
  zoomMax: 1.25,
  zoomStep: 0.08,
  lookHeight: 1.1,
  altitudeFollow: 0.85,
  lookAheadTime: 0.35,
  moveAheadGround: 1.6,
  aimAheadGround: 1.2,
  aheadMaxGround: 2.2,
  aheadMaxFlight: 5.5,
  lookAheadSmoothing: 0.35,
  followOmega: 7,
  followOmegaY: 5,
  zoomOmega: 3.5,
  shakeOffset: 0.5,
  shakeRoll: 2 * DEG,
  shakeFrequency: 22,
} as const;

export interface Framing {
  vfov: number;
  distance: number;
}

export function framingFor(widthPx: number, heightPx: number): Framing {
  const w = Math.max(1, widthPx);
  const h = Math.max(1, heightPx);
  const aspect = w / h;
  const portrait01 = MathUtils.clamp((1 - aspect) / 0.5, 0, 1);
  const vfov = RIG.fov + RIG.portraitFovBoost * portrait01;
  const halfTan = Math.tan((vfov * DEG) / 2);
  const shortSide = Math.min(w, h);
  const phone01 = MathUtils.clamp(
    (RIG.desktopShortSide - shortSide) / (RIG.desktopShortSide - RIG.phoneShortSide),
    0,
    1,
  );
  const fraction = MathUtils.lerp(RIG.bodyFractionDesktop, RIG.bodyFractionPhone, phone01);
  const bodyOnScreen = RIG.bodyHeight * Math.cos(RIG.pitch);
  const byBody = bodyOnScreen / (2 * halfTan * fraction * (shortSide / h));
  const byWidth = RIG.minVisibleWidth / (2 * halfTan * aspect);
  const distance = MathUtils.clamp(Math.max(byBody, byWidth), RIG.minDistance, RIG.maxDistance);
  return { vfov, distance };
}

const MAX_DT = 0.1;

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
  const distance = new Spring();
  const fov = new Spring();
  const flight = new Spring();
  const combat = new Spring();
  let velX = 0;
  let velZ = 0;
  let aimX = 0;
  let aimZ = 0;
  let prevTargetX = 0;
  let prevTargetZ = 0;
  let snapNext = true;
  let combatHoldLeft = 0;
  let zoom = 1;
  let framing = framingFor(aspect * 720, 720);

  const shakes: ShakeImpulse[] = [];
  let shakeClock = 0;
  const reduceMotion =
    typeof window !== 'undefined' &&
    (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false);

  const yaw = RIG.yaw;
  const sinYaw = Math.sin(yaw);
  const cosYaw = Math.cos(yaw);
  const sinPitch = Math.sin(RIG.pitch);
  const cosPitch = Math.cos(RIG.pitch);

  const update = (rawDt: number, target: Vector3, hint?: CameraHint) => {
    const dt = MathUtils.clamp(Number.isFinite(rawDt) ? rawDt : 0, 0, MAX_DT);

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
    const tax = finiteOr0(hint?.aimX);
    const taz = finiteOr0(hint?.aimZ);
    const aimLen = Math.hypot(tax, taz);
    const aimScale = aimLen > 1 ? 1 / aimLen : 1;
    const k = snapNext ? 1 : 1 - Math.exp(-dt / RIG.lookAheadSmoothing);
    velX += (tvx - velX) * k;
    velZ += (tvz - velZ) * k;
    aimX += (tax * aimScale - aimX) * k;
    aimZ += (taz * aimScale - aimZ) * k;

    const flightTarget = MathUtils.clamp(hint?.flight01 ?? 0, 0, 1);
    if (snapNext) flight.reset(flightTarget);
    else flight.step(flightTarget, RIG.zoomOmega, dt);
    const f01 = MathUtils.clamp(flight.value, 0, 1);

    if ((hint?.combat01 ?? 0) >= 0.5) combatHoldLeft = RIG.combatHold;
    else combatHoldLeft = Math.max(0, combatHoldLeft - dt);
    const engaged = combatHoldLeft > 0 ? 1 - f01 : 0;
    if (snapNext) combat.reset(engaged);
    else combat.step(engaged, engaged > combat.value ? RIG.combatInOmega : RIG.combatOutOmega, dt);
    const c01 = MathUtils.clamp(combat.value, 0, 1);

    const moveMax = MathUtils.lerp(RIG.moveAheadGround, RIG.aheadMaxFlight, f01);
    const [moveX, moveZ] = capped(velX * RIG.lookAheadTime, velZ * RIG.lookAheadTime, moveMax);
    const aimAhead = RIG.aimAheadGround * (1 - f01);
    const aheadMax = MathUtils.lerp(RIG.aheadMaxGround, RIG.aheadMaxFlight, f01);
    const [aheadX, aheadZ] = capped(moveX + aimX * aimAhead, moveZ + aimZ * aimAhead, aheadMax);

    const distanceScale = MathUtils.clamp(
      MathUtils.lerp(1, RIG.flightPull, f01) * MathUtils.lerp(1, RIG.combatZoom, c01) * zoom,
      RIG.distanceMin,
      MathUtils.lerp(RIG.distanceMax, RIG.distanceMaxFlight, f01),
    );
    const desiredDist = framing.distance * distanceScale;
    const drop = dropOffset(desiredDist, framing.vfov);
    const desiredX = target.x + aheadX - sinYaw * drop;
    const desiredY = target.y * RIG.altitudeFollow + RIG.lookHeight;
    const desiredZ = target.z + aheadZ - cosYaw * drop;

    if (snapNext) {
      fx.reset(desiredX);
      fy.reset(desiredY);
      fz.reset(desiredZ);
      distance.reset(desiredDist);
      fov.reset(framing.vfov);
      snapNext = false;
    } else {
      fx.step(desiredX, RIG.followOmega, dt);
      fy.step(desiredY, RIG.followOmegaY, dt);
      fz.step(desiredZ, RIG.followOmega, dt);
      distance.step(desiredDist, RIG.zoomOmega, dt);
      fov.step(framing.vfov, RIG.zoomOmega, dt);
    }

    lookAt.set(fx.value, fy.value, fz.value);
    focus.set(fx.value, 0, fz.value);

    const d = distance.value;
    camera.position.set(
      lookAt.x + sinYaw * cosPitch * d,
      lookAt.y + sinPitch * d,
      lookAt.z + cosYaw * cosPitch * d,
    );
    if (Math.abs(camera.fov - fov.value) > 1e-4) {
      camera.fov = fov.value;
      camera.updateProjectionMatrix();
    }
    camera.lookAt(lookAt);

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
      trauma += s.amp * left * left;
    }
    if (trauma > 0) {
      trauma = Math.min(trauma, 1.5) * (reduceMotion ? 0.35 : 1);
      const t = shakeClock * RIG.shakeFrequency;
      camera.translateX(shakeNoise(t, 1) * trauma * RIG.shakeOffset);
      camera.translateY(shakeNoise(t, 2) * trauma * RIG.shakeOffset);
      camera.rotateZ(shakeNoise(t * 0.8, 3) * trauma * RIG.shakeRoll);
    }
  };

  const setAspect = (a: number) => {
    if (!(a > 0) || !Number.isFinite(a)) return;
    camera.aspect = a;
    camera.updateProjectionMatrix();
  };

  return {
    camera,
    focus,
    lookAt,
    yaw,
    pitch: RIG.pitch,
    get zoom() {
      return zoom;
    },
    update,
    setAspect: (a) => {
      setAspect(a);
      if (a > 0 && Number.isFinite(a)) framing = framingFor(a * 720, 720);
    },
    setViewport: (w, h) => {
      if (!(w > 0) || !(h > 0) || !Number.isFinite(w) || !Number.isFinite(h)) return;
      setAspect(w / h);
      framing = framingFor(w, h);
    },
    zoomBy: (steps) => {
      if (!Number.isFinite(steps) || steps === 0) return;
      zoom = MathUtils.clamp(zoom * (1 + RIG.zoomStep) ** steps, RIG.zoomMin, RIG.zoomMax);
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

function dropOffset(distance: number, vfovDeg: number): number {
  const tanAlpha = RIG.playerDrop * Math.tan((vfovDeg * DEG) / 2);
  return (tanAlpha * distance) / (Math.sin(RIG.pitch) + tanAlpha * Math.cos(RIG.pitch));
}

function finiteOr0(v: number | undefined): number {
  return v !== undefined && Number.isFinite(v) ? v : 0;
}

function capped(x: number, z: number, max: number): [number, number] {
  const len = Math.hypot(x, z);
  return len > max && len > 0 ? [(x * max) / len, (z * max) / len] : [x, z];
}
