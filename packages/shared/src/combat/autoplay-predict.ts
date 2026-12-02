import { circleHitsShape, placeShape, type PlacedShape, type ShapeDef } from './geometry';
import type { SkillDef } from './skills';
import { COMBAT } from './stats';

export interface SkillMotion {
  readonly step: Float64Array;
  readonly travelled: Float64Array;
  readonly total: number;
  readonly reach: number;
}

export interface Hittable {
  readonly x: number;
  readonly z: number;
  readonly radius: number;
  readonly distance: number;
  readonly marks: number;
  readonly elite: boolean;
  readonly hittable: boolean;
}

export interface HitTally {
  hits: number;
  markedHits: number;
  maxEliteMarks: number;
  hitsTarget: boolean;
}

export interface Threat {
  readonly shape: PlacedShape;
  readonly firstHit: number;
  readonly lastHit: number;
  readonly damage: number;
  readonly staggers: boolean;
  readonly coversMe: boolean;
  readonly awayX: number;
  readonly awayZ: number;
  readonly boundRadius: number;
}

export interface Trajectory {
  readonly delay: number;
  readonly startX: number;
  readonly startZ: number;
  readonly motion: SkillMotion | undefined;
  readonly iframes: readonly [number, number] | undefined;
  readonly walkPerTick: number;
  readonly reach: number;
}

const motions = new WeakMap<SkillDef, SkillMotion>();
const scratchShapes: PlacedShape[] = [];

export function motionOf(skill: SkillDef): SkillMotion {
  const cached = motions.get(skill);
  if (cached) return cached;
  const n = skill.durationTicks;
  const step = new Float64Array(n);
  const travelled = new Float64Array(n);
  const maxStep = COMBAT.maxRootMotionSpeed / COMBAT.tickRate;
  let sum = 0;
  for (let st = 0; st < n; st++) {
    let s = 0;
    for (const seg of skill.rootMotion) {
      if (st >= seg.fromTick && st < seg.toTick) s += seg.distance / (seg.toTick - seg.fromTick);
    }
    s = Math.min(s, maxStep);
    step[st] = s;
    sum += s;
    travelled[st] = sum;
  }
  let reach = 0;
  for (const hb of skill.hitboxes) {
    const last = Math.min(hb.toTick, n) - 1;
    reach = Math.max(reach, (last >= 0 ? travelled[last]! : 0) + shapeExtent(hb.shape));
  }
  const motion: SkillMotion = { step, travelled, total: sum, reach };
  motions.set(skill, motion);
  return motion;
}

function shapeExtent(s: ShapeDef): number {
  switch (s.kind) {
    case 'circle':
    case 'arc':
      return (s.offset ?? 0) + s.radius;
    case 'rect':
      return Math.max(Math.abs(s.front), Math.abs(s.back)) + s.width / 2;
  }
}

export function travelledAt(m: SkillMotion, st: number): number {
  if (st < 0) return 0;
  return st < m.travelled.length ? m.travelled[st]! : m.total;
}

export function predictHits(
  skill: SkillDef,
  x: number,
  z: number,
  dirX: number,
  dirZ: number,
  foes: readonly Hittable[],
  target: Hittable | undefined,
  out: HitTally,
): HitTally {
  const motion = motionOf(skill);
  scratchShapes.length = 0;
  for (const hb of skill.hitboxes) {
    for (let st = hb.fromTick; st < hb.toTick; st++) {
      const d = travelledAt(motion, st);
      const sweep = st < motion.step.length ? motion.step[st]! : 0;
      scratchShapes.push(placeShape(hb.shape, x + dirX * d, z + dirZ * d, dirX, dirZ, sweep));
    }
  }
  out.hits = 0;
  out.markedHits = 0;
  out.maxEliteMarks = -1;
  out.hitsTarget = false;
  for (const f of foes) {
    if (!f.hittable || f.distance > motion.reach + f.radius) continue;
    let hit = false;
    for (const s of scratchShapes) {
      if (circleHitsShape(s, f.x, f.z, f.radius)) {
        hit = true;
        break;
      }
    }
    if (!hit) continue;
    out.hits++;
    if (f.marks > 0) out.markedHits++;
    if (f.elite) out.maxEliteMarks = Math.max(out.maxEliteMarks, f.marks);
    if (f === target) out.hitsTarget = true;
  }
  return out;
}

/** Hit steps count from the state the caller saw: step 1 is the next one simulated. */
export function trajectoryClears(
  t: Threat,
  traj: Trajectory,
  dirX: number,
  dirZ: number,
  radius: number,
  allowIframes: boolean,
): boolean {
  for (let j = t.firstHit; j <= t.lastHit; j++) {
    const st = j - 1 - traj.delay;
    const iframes = traj.iframes;
    if (allowIframes && iframes && st >= iframes[0] && st < iframes[1]) continue;
    const d = st < 0 ? 0 : traj.motion ? travelledAt(traj.motion, st) : traj.walkPerTick * (st + 1);
    if (circleHitsShape(t.shape, traj.startX + dirX * d, traj.startZ + dirZ * d, radius)) {
      return false;
    }
  }
  return true;
}
