// Cultivator pose channels, skill key poses and reactions. Owner: technical artist #2 (creatures). See docs/tech/creatures.md §3.
import { COMBAT, getSkill, type ActionState, type SkillDef, type SkillId } from '@xianmi/shared';

export const POSE_CHANNELS = [
  'lift',
  'lean',
  'tilt',
  'turn',
  'slide',
  'twist',
  'bend',
  'sway',
  'armLX',
  'armLY',
  'armLZ',
  'armRX',
  'armRY',
  'armRZ',
  'wristPitch',
  'wristRoll',
  'robeBack',
  'robeSide',
  'flutter',
] as const;

export type PoseChannel = (typeof POSE_CHANNELS)[number];
export type Pose = Record<PoseChannel, number>;
type PoseDelta = Partial<Pose>;
type DeltaEntries = ReadonlyArray<readonly [PoseChannel, number]>;

const NEUTRAL: Pose = {
  lift: 0,
  lean: 0,
  tilt: 0,
  turn: 0,
  slide: 0,
  twist: 0,
  bend: 0,
  sway: 0,
  armLX: 0,
  armLY: 0,
  armLZ: 0.1,
  armRX: 0,
  armRY: 0,
  armRZ: -0.1,
  wristPitch: 1.9,
  wristRoll: 0,
  robeBack: 0,
  robeSide: 0,
  flutter: 0,
};

export const createPose = (): Pose => ({ ...NEUTRAL });

export function copyPose(out: Pose, src: Pose): Pose {
  for (const k of POSE_CHANNELS) out[k] = src[k];
  return out;
}

export function mixPose(out: Pose, a: Pose, b: Pose, t: number): Pose {
  for (const k of POSE_CHANNELS) out[k] = a[k] + (b[k] - a[k]) * t;
  return out;
}

const entriesOf = (d: PoseDelta): DeltaEntries => Object.entries(d) as Array<[PoseChannel, number]>;

function pullToward(out: Pose, entries: DeltaEntries, w: number): Pose {
  for (const [k, v] of entries) out[k] += (v - out[k]) * w;
  return out;
}

const clamp01 = (x: number) => (x < 0 ? 0 : x > 1 ? 1 : x);
const smooth = (x: number) => {
  const t = clamp01(x);
  return t * t * (3 - 2 * t);
};
const outCubic = (x: number) => 1 - (1 - clamp01(x)) ** 3;
const outQuart = (x: number) => 1 - (1 - clamp01(x)) ** 4;
const inQuad = (x: number) => clamp01(x) ** 2;
const lerp = (a: number, b: number, t: number) => a + (b - a) * t;

const STANCE: PoseDelta = {
  lift: -0.03,
  lean: 0.06,
  twist: 0.25,
  bend: 0.04,
  armRX: -0.55,
  armRY: 0,
  armRZ: -0.15,
  wristPitch: 1.9,
  wristRoll: 0,
  armLX: -0.25,
  armLZ: 0.05,
};
const STANCE_IDLE = entriesOf(STANCE);
const CARRY = entriesOf({ armRX: 0.42, armRY: 0, armRZ: -0.2, wristPitch: 2.35, wristRoll: Math.PI });
const STANCE_POSE: Pose = { ...NEUTRAL, ...STANCE };

export interface LocomotionInput {
  time: number;
  stepPhase: number;
  speed: number;
  groundSpeed: number;
  flight: number;
  riding: number;
  drawn: number;
  hp01: number;
}

export function locomotionPose(out: Pose, p: LocomotionInput): Pose {
  const breathe = Math.sin(p.time * 2.1);
  const step = Math.sin(p.stepPhase);
  const swing = step * 0.38 * p.groundSpeed;
  const idleSway = Math.sin(p.time * 1.4) * 0.03;
  copyPose(out, NEUTRAL);
  out.lift = breathe * 0.006 + Math.abs(step) * 0.035 * p.groundSpeed + p.riding * (0.05 + Math.sin(p.time * 2.4) * 0.03);
  out.lean = p.groundSpeed * 0.24 + p.riding * (0.06 + p.speed * 0.16);
  out.twist = step * 0.06 * p.groundSpeed;
  out.sway = p.riding * -0.04;
  out.armLX = -swing + idleSway;
  out.armRX = swing + idleSway;
  out.robeBack = p.groundSpeed * 0.3 + p.riding * (0.15 + p.speed * 0.3);
  out.robeSide = step * 0.035 * p.groundSpeed + Math.sin(p.time * 1.3) * 0.006;
  out.flutter = p.riding * (0.35 + p.speed * 0.9);

  const armed = p.drawn * (1 - p.flight);
  if (armed > 0) {
    const run = smooth((p.groundSpeed - 0.15) / 0.45);
    pullToward(out, STANCE_IDLE, armed * (1 - run));
    pullToward(out, CARRY, armed * run);
    out.armRX += swing * 0.35 * armed;
  }

  if (p.flight > 0) {
    const f = p.flight;
    const flap = Math.sin(p.time * 11) * 0.05 * p.riding * (0.4 + p.speed);
    out.armLX = lerp(out.armLX, 0.42 + p.speed * 0.15 + flap, f);
    out.armLY = lerp(out.armLY, 0.2, f);
    out.armLZ = lerp(out.armLZ, -0.42, f);
    out.armRX = lerp(out.armRX, -0.95 + flap * 0.5, f);
    out.armRY = lerp(out.armRY, -0.2, f);
    out.armRZ = lerp(out.armRZ, 0.62, f);
  }

  const weak = 1 - clamp01(p.hp01 / 0.3);
  out.bend += weak * 0.14;
  out.lift -= weak * 0.03;
  return out;
}

interface SkillMotion {
  coil?: PoseDelta;
  windup: PoseDelta;
  strike: PoseDelta;
  follow: PoseDelta;
  followFrac: number;
  activeEase: (x: number) => number;
  trailFrom: 'active' | 'recovery';
}

const MOTIONS: Record<string, SkillMotion> = {
  'sword.basic1': {
    windup: {
      lift: -0.06,
      lean: 0.08,
      twist: -0.75,
      bend: 0.05,
      armRX: -0.35,
      armRY: -0.35,
      armRZ: -1.35,
      wristPitch: 2.2,
      armLX: -0.9,
      armLZ: -0.25,
      robeBack: 0.05,
    },
    strike: {
      lift: -0.08,
      lean: 0.18,
      slide: 0.12,
      twist: 0.85,
      bend: 0.12,
      armRX: 0.15,
      armRY: 2.0,
      armRZ: -1.3,
      wristPitch: 2.0,
      wristRoll: 0.3,
      armLX: 0.35,
      armLZ: 0.35,
      robeBack: 0.12,
    },
    follow: { twist: 1.0, armRX: 0.35, armRY: 2.4 },
    followFrac: 0.3,
    activeEase: outQuart,
    trailFrom: 'active',
  },
  'sword.basic2': {
    windup: {
      lift: -0.07,
      lean: 0.1,
      twist: 0.9,
      armRX: 0.3,
      armRY: 2.3,
      armRZ: -1.0,
      wristPitch: 2.3,
      wristRoll: 0.4,
      armLX: -0.4,
      armLZ: 0.3,
    },
    strike: {
      lean: 0.15,
      slide: 0.1,
      twist: -0.65,
      armRX: -0.45,
      armRY: -0.25,
      armRZ: -1.45,
      wristPitch: 2.1,
      armLX: -1.0,
      robeBack: 0.1,
    },
    follow: { twist: -0.85, armRX: -0.7, armRY: -0.55 },
    followFrac: 0.3,
    activeEase: outQuart,
    trailFrom: 'active',
  },
  'sword.basic3': {
    windup: {
      lift: -0.12,
      lean: -0.04,
      twist: -0.8,
      bend: -0.05,
      armRX: 0.55,
      armRY: 0,
      armRZ: -0.35,
      wristPitch: 1.6,
      armLX: -1.45,
      armLZ: -0.15,
      robeBack: 0.05,
    },
    strike: {
      lift: -0.1,
      lean: 0.32,
      slide: 0.35,
      twist: 0.55,
      bend: 0.15,
      armRX: -1.5,
      armRZ: 0.18,
      wristPitch: 3.1,
      armLX: 0.9,
      armLZ: 0.45,
      robeBack: 0.3,
      flutter: 0.6,
    },
    follow: { slide: 0.4, lean: 0.36, armRX: -1.42 },
    followFrac: 0.35,
    activeEase: outQuart,
    trailFrom: 'active',
  },
  'thunder.dashSlash': {
    windup: {
      lift: -0.16,
      lean: 0.35,
      twist: -0.7,
      armRX: 0.5,
      armRZ: -0.6,
      wristPitch: 2.6,
      wristRoll: 2.8,
      armLX: -1.2,
      armLZ: -0.1,
      robeBack: 0.15,
    },
    strike: {
      lift: -0.12,
      lean: 0.5,
      twist: 0.95,
      armRX: 0.0,
      armRY: 2.2,
      armRZ: -1.3,
      wristPitch: 2.0,
      wristRoll: 0.3,
      armLX: 0.9,
      armLZ: 0.5,
      robeBack: 0.4,
      flutter: 1.0,
    },
    follow: { lean: -0.12, lift: -0.14, twist: 1.1, armRY: 2.5, robeBack: 0.2, flutter: 0.5 },
    followFrac: 0.35,
    activeEase: smooth,
    trailFrom: 'active',
  },
  'thunder.heavenCall': {
    coil: {
      lift: -0.1,
      lean: 0.15,
      bend: 0.15,
      twist: -0.2,
      armRX: 0.4,
      armRZ: -0.3,
      wristPitch: 2.6,
      armLX: -0.6,
    },
    windup: {
      lift: 0.03,
      lean: -0.18,
      bend: -0.12,
      twist: 0.1,
      armRX: -2.85,
      armRY: 0,
      armRZ: 0.1,
      wristPitch: 3.1,
      wristRoll: 0,
      armLX: -1.1,
      armLZ: -0.55,
      robeBack: 0.05,
    },
    strike: { lift: 0.06, lean: -0.22, armRX: -3.05, flutter: 0.8 },
    follow: {
      lift: -0.14,
      lean: 0.3,
      bend: 0.25,
      twist: 0.2,
      armRX: -0.9,
      armRZ: 0.1,
      wristPitch: 3.1,
      armLX: -0.3,
      robeBack: 0.15,
      flutter: 0.3,
    },
    followFrac: 0.35,
    activeEase: outQuart,
    trailFrom: 'recovery',
  },
  'move.dodge': {
    windup: {},
    strike: {
      lift: -0.2,
      lean: 0.7,
      twist: 0,
      armRX: 1.1,
      armRZ: -0.35,
      armLX: 1.1,
      armLZ: 0.35,
      wristPitch: 2.4,
      wristRoll: Math.PI,
      robeBack: 0.55,
      flutter: 1.2,
    },
    follow: { lean: 0.2, lift: -0.12, robeBack: 0.25 },
    followFrac: 0.4,
    activeEase: outQuart,
    trailFrom: 'active',
  },
};

interface MotionTrack {
  motion: SkillMotion;
  coil: Pose | null;
  windup: Pose;
  strike: Pose;
  follow: Pose;
  tA: number;
  tR: number;
  tF: number;
  tE: number;
  thunder: boolean;
}

const TICK = 1 / COMBAT.tickRate;
const tracks = new Map<SkillId, MotionTrack>();

function trackFor(id: SkillId | undefined): MotionTrack {
  const key = id ?? 'sword.basic1';
  const cached = tracks.get(key);
  if (cached) return cached;
  const def: SkillDef | undefined = getSkill(key) ?? getSkill('sword.basic1');
  const motion = MOTIONS[key] ?? MOTIONS['sword.basic1']!;
  const windup = { ...STANCE_POSE, ...motion.windup };
  const strike = { ...windup, ...motion.strike };
  const tA = (def?.activeFromTick ?? 4) * TICK;
  const tR = (def?.recoveryFromTick ?? 6) * TICK;
  const tE = (def?.durationTicks ?? 16) * TICK;
  const track: MotionTrack = {
    motion,
    coil: motion.coil ? { ...STANCE_POSE, ...motion.coil } : null,
    windup,
    strike,
    follow: { ...strike, ...motion.follow },
    tA,
    tR,
    tF: tR + (tE - tR) * motion.followFrac,
    tE,
    thunder: def?.hitboxes.some((h) => h.element === 'thunder') ?? false,
  };
  tracks.set(key, track);
  return track;
}

export function skillPose(out: Pose, id: SkillId | undefined, t: number, entry: Pose, settle: Pose): Pose {
  const k = trackFor(id);
  if (t < k.tA) {
    const x = t / k.tA;
    if (k.coil) {
      return x < 0.45 ? mixPose(out, entry, k.coil, outCubic(x / 0.45)) : mixPose(out, k.coil, k.windup, smooth((x - 0.45) / 0.55));
    }
    return mixPose(out, entry, k.windup, outCubic(x));
  }
  if (t < k.tR) return mixPose(out, k.tA > 0 ? k.windup : entry, k.strike, k.motion.activeEase((t - k.tA) / (k.tR - k.tA)));
  if (t < k.tF) return mixPose(out, k.strike, k.follow, outCubic((t - k.tR) / (k.tF - k.tR)));
  return mixPose(out, k.follow, settle, smooth((t - k.tF) / Math.max(1e-3, k.tE - k.tF)));
}

export interface StrokeSample {
  pressure: number;
  thunder: boolean;
}

export function skillStroke(id: SkillId | undefined, t: number, out: StrokeSample): StrokeSample {
  const k = trackFor(id);
  const from = k.motion.trailFrom === 'active' ? k.tA - 0.5 * TICK : k.tR;
  const to = k.tF;
  const x = (t - from) / Math.max(1e-3, to - from);
  out.pressure = x < 0 || x > 1 || id === 'move.dodge' ? 0 : smooth(x / 0.15) * (1 - smooth((x - 0.5) / 0.5));
  out.thunder = k.thunder;
  return out;
}

const RECOIL = entriesOf({
  lean: -0.32,
  bend: -0.28,
  lift: -0.06,
  slide: -0.1,
  armRX: 0.55,
  armRZ: -0.45,
  armLX: 0.5,
  armLZ: 0.45,
  wristPitch: 2.4,
  robeBack: -0.12,
  flutter: 0.4,
});

const LIMP = entriesOf({
  lift: -0.08,
  bend: 0.32,
  armRX: 0.12,
  armRY: 0,
  armRZ: -0.05,
  armLX: 0.12,
  armLY: 0,
  armLZ: 0.05,
  wristPitch: 2.85,
  wristRoll: 0,
});

export function reactionPose(out: Pose, action: ActionState, t: number, base: Pose, variant: number): Pose {
  copyPose(out, base);
  switch (action) {
    case 'hitstun': {
      const k = t < 0.05 ? outCubic(t / 0.05) : Math.exp(-(t - 0.05) / 0.16);
      pullToward(out, RECOIL, k);
      out.twist += 0.35 * variant * k;
      return out;
    }
    case 'stunned': {
      pullToward(out, LIMP, 1);
      out.lean = 0.12 + 0.07 * Math.sin(t * 4.2);
      out.tilt = 0.11 * Math.sin(t * 3.1);
      out.twist = 0.15 * Math.sin(t * 2.3);
      out.sway = 0.08 * Math.sin(t * 3.1 + 1);
      out.robeSide = 0.03 * Math.sin(t * 3.1);
      return out;
    }
    case 'knockdown': {
      const fall = inQuad(t / 0.3);
      const after = Math.max(0, t - 0.3);
      const bounce = t > 0.3 ? Math.sin(after * 18) * 0.06 * Math.exp(-after * 7) : 0;
      out.lean = -1.42 * fall + bounce;
      out.lift = 0.12 * fall;
      out.slide = -0.15 * fall;
      out.bend = -0.2 * fall;
      out.twist = 0;
      out.armRX = lerp(base.armRX, -1.3, fall);
      out.armLX = lerp(base.armLX, -1.1, fall);
      out.armRZ = -0.5;
      out.armLZ = 0.5;
      out.robeBack = -0.25 * fall;
      out.flutter = 0.5 * (1 - fall);
      return out;
    }
    case 'dead': {
      const kneel = outCubic(t / 0.4);
      const topple = inQuad((t - 0.45) / 0.35);
      const after = Math.max(0, t - 0.8);
      const bounce = t > 0.8 ? Math.sin(after * 16) * 0.05 * Math.exp(-after * 6) : 0;
      pullToward(out, LIMP, kneel);
      out.lift = -0.36 * kneel * (1 - topple) - 0.04 * topple;
      out.lean = 0.35 * kneel * (1 - 0.4 * topple);
      out.bend = 0.35 * kneel;
      out.twist = 0;
      out.tilt = 1.32 * topple + bounce;
      out.wristPitch = 2.9;
      out.flutter = 0;
      return out;
    }
    default:
      return out;
  }
}

export const deathFade = (t: number): number => 0.55 * smooth((t - 1.6) / 1.6);

export function entryBlendTime(action: ActionState, previous: ActionState): number {
  if (action === 'cast' || action === 'dodge') return 0;
  if (action === 'hitstun' || action === 'knockdown') return 0.04;
  if (action === 'stunned') return 0.15;
  if (action === 'dead') return 0.08;
  return previous === 'knockdown' || previous === 'dead' || previous === 'stunned' ? 0.4 : 0.2;
}

export const isCombatAction = (a: ActionState): boolean => a !== 'idle' && a !== 'move';
