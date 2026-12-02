// Enemy rigs: one SkinnedMesh per enemy, layered pose targets, skill-phase timing, rune orbit state.
// Owner: technical artist #2 (enemies). Concepts: docs/tech/enemies.md.
import { Bone, Skeleton, SkinnedMesh, Sphere, Vector4, type BufferGeometry, type Material } from 'three/webgpu';
import { COMBAT, getSkill, type ActionState, type SkillId, type SkillPhase } from '@xianmi/shared';
import type { CharacterAnimState } from './characters';
import type { CombatAnimState } from './combat-anim';

export interface BoneDef {
  readonly parent: number;
  /** Rest position in model space (feet at the origin, facing +Z). */
  readonly at: readonly [number, number, number];
}

const STRIDE = 9;

export const damp = (current: number, target: number, rate: number, dt: number): number =>
  current + (target - current) * (1 - Math.exp(-rate * dt));
export const clamp01 = (x: number): number => (x < 0 ? 0 : x > 1 ? 1 : x);
export const smooth = (x: number): number => {
  const t = clamp01(x);
  return t * t * (3 - 2 * t);
};
export const easeOut = (x: number): number => 1 - (1 - clamp01(x)) ** 3;
export const easeIn = (x: number): number => clamp01(x) ** 2;

/**
 * Skinned body with two pose layers per bone (rotation xyz, offset xyz, scale xyz):
 * `pose` is smoothed toward each frame (damped), `shake` is applied unsmoothed on top (jitter).
 */
export class Rig {
  readonly mesh: SkinnedMesh;
  readonly bones: Bone[];
  private readonly rest: Float32Array;
  private readonly target: Float32Array;
  private readonly current: Float32Array;
  private readonly extra: Float32Array;

  constructor(geometry: BufferGeometry, material: Material, defs: readonly BoneDef[], bounds: Sphere) {
    const n = defs.length;
    this.bones = defs.map(() => new Bone());
    this.rest = new Float32Array(n * 3);
    defs.forEach((d, i) => {
      const p = d.parent >= 0 ? defs[d.parent]!.at : ([0, 0, 0] as const);
      const b = this.bones[i]!;
      b.position.set(d.at[0] - p[0], d.at[1] - p[1], d.at[2] - p[2]);
      this.rest.set([b.position.x, b.position.y, b.position.z], i * 3);
      if (d.parent >= 0) this.bones[d.parent]!.add(b);
    });
    this.mesh = new SkinnedMesh(geometry, material);
    this.mesh.add(this.bones[0]!);
    this.mesh.updateMatrixWorld(true);
    this.mesh.bind(new Skeleton(this.bones));
    this.mesh.boundingSphere = bounds.clone();
    this.target = new Float32Array(n * STRIDE);
    this.current = new Float32Array(n * STRIDE);
    this.extra = new Float32Array(n * STRIDE);
    this.clear();
    this.current.set(this.target);
  }

  clear(): void {
    for (const buf of [this.target, this.extra]) {
      buf.fill(0);
      for (let i = 0; i < this.bones.length; i++) buf.fill(1, i * STRIDE + 6, i * STRIDE + 9);
    }
  }

  rot(b: number, x: number, y = 0, z = 0): void {
    const o = b * STRIDE;
    this.target[o] += x;
    this.target[o + 1] += y;
    this.target[o + 2] += z;
  }

  move(b: number, x: number, y = 0, z = 0): void {
    const o = b * STRIDE + 3;
    this.target[o] += x;
    this.target[o + 1] += y;
    this.target[o + 2] += z;
  }

  scale(b: number, x: number, y = x, z = x): void {
    const o = b * STRIDE + 6;
    this.target[o]! *= x;
    this.target[o + 1]! *= y;
    this.target[o + 2]! *= z;
  }

  shakeRot(b: number, x: number, y = 0, z = 0): void {
    const o = b * STRIDE;
    this.extra[o] += x;
    this.extra[o + 1] += y;
    this.extra[o + 2] += z;
  }

  shakeMove(b: number, x: number, y = 0, z = 0): void {
    const o = b * STRIDE + 3;
    this.extra[o] += x;
    this.extra[o + 1] += y;
    this.extra[o + 2] += z;
  }

  /** Damp the smoothed layer toward the target (`rate` 1/s; Infinity snaps) and pose the bones. */
  apply(dt: number, rate: number): void {
    const k = rate === Infinity ? 1 : 1 - Math.exp(-rate * dt);
    const { target, current, extra, rest } = this;
    for (let i = 0; i < current.length; i++) current[i]! += (target[i]! - current[i]!) * k;
    for (let i = 0; i < this.bones.length; i++) {
      const o = i * STRIDE;
      const b = this.bones[i]!;
      b.rotation.set(current[o]! + extra[o]!, current[o + 1]! + extra[o + 1]!, current[o + 2]! + extra[o + 2]!);
      b.position.set(
        rest[i * 3]! + current[o + 3]! + extra[o + 3]!,
        rest[i * 3 + 1]! + current[o + 4]! + extra[o + 4]!,
        rest[i * 3 + 2]! + current[o + 5]! + extra[o + 5]!,
      );
      b.scale.set(current[o + 6]! * extra[o + 6]!, current[o + 7]! * extra[o + 7]!, current[o + 8]! * extra[o + 8]!);
    }
  }

  dispose(): void {
    this.mesh.skeleton.dispose();
    this.mesh.removeFromParent();
  }
}

/** Normalised view of the anim state; tolerates a plain CharacterAnimState. */
export interface EnemyAnim {
  action: ActionState;
  skillId: SkillId | undefined;
  skillPhase: SkillPhase | undefined;
  actionTime: number;
  hitFlash: number;
  thunderMarks: number;
  hp01: number;
  speed01: number;
}

export function readAnim(anim: CharacterAnimState, out: EnemyAnim): EnemyAnim {
  const a = anim as Partial<CombatAnimState> & CharacterAnimState;
  out.action = a.action ?? (a.speed01 > 0.05 ? 'move' : 'idle');
  out.skillId = a.skillId;
  out.skillPhase = a.skillPhase;
  out.actionTime = Math.max(0, a.actionTime ?? 0);
  out.hitFlash = clamp01(a.hitFlash ?? 0);
  out.thunderMarks = Math.max(0, Math.min(3, Math.round(a.thunderMarks ?? 0)));
  out.hp01 = clamp01(a.hp01 ?? 1);
  out.speed01 = clamp01(a.speed01);
  return out;
}

export const newAnim = (): EnemyAnim => ({
  action: 'idle',
  skillId: undefined,
  skillPhase: undefined,
  actionTime: 0,
  hitFlash: 0,
  thunderMarks: 0,
  hp01: 1,
  speed01: 0,
});

export interface PhaseTiming {
  windup: number;
  active: number;
  recovery: number;
}

export interface SkillProgress {
  phase: SkillPhase;
  /** 0..1 within the current phase. */
  t: number;
  /** Seconds spent in the current phase. */
  elapsed: number;
  timing: PhaseTiming;
}

/** Phase + progress of a cast from the shared skill table; unknown ids use `fallback` timings. */
export function skillProgress(
  skillId: SkillId | undefined,
  phase: SkillPhase | undefined,
  actionTime: number,
  fallback: PhaseTiming,
  out: SkillProgress,
): SkillProgress {
  const def = skillId ? getSkill(skillId) : undefined;
  const tick = 1 / COMBAT.tickRate;
  const timing = out.timing;
  if (def) {
    timing.windup = Math.max(tick, def.activeFromTick * tick);
    timing.active = Math.max(tick, (def.recoveryFromTick - def.activeFromTick) * tick);
    timing.recovery = Math.max(tick, (def.durationTicks - def.recoveryFromTick) * tick);
  } else {
    timing.windup = fallback.windup;
    timing.active = fallback.active;
    timing.recovery = fallback.recovery;
  }
  const p =
    phase ??
    (actionTime < timing.windup ? 'windup' : actionTime < timing.windup + timing.active ? 'active' : 'recovery');
  const start = p === 'windup' ? 0 : p === 'active' ? timing.windup : timing.windup + timing.active;
  const dur = p === 'windup' ? timing.windup : p === 'active' ? timing.active : timing.recovery;
  out.phase = p;
  out.elapsed = Math.max(0, actionTime - start);
  out.t = clamp01(out.elapsed / dur);
  return out;
}

export const newProgress = (): SkillProgress => ({
  phase: 'windup',
  t: 0,
  elapsed: 0,
  timing: { windup: 0.3, active: 0.1, recovery: 0.3 },
});

/**
 * 雷印 orbit: per-rune scale springs (pop in with overshoot, shrink out) and evenly spaced angles.
 * Writes `scales` (x, y, z = runes 0..2, w = shadow alpha set by the caller) and
 * `angles` (x, y, z = orbit angles, w = glow pulse).
 */
export class RuneOrbit {
  readonly scales = new Vector4();
  readonly angles = new Vector4();
  private readonly s = [0, 0, 0];
  private readonly v = [0, 0, 0];
  private readonly offset = [0, 0, 0];
  private spin: number;
  private glow = 0;
  private lastMarks = 0;

  constructor(
    phase: number,
    private readonly speed: number,
  ) {
    this.spin = phase;
  }

  update(dt: number, marks: number): void {
    if (marks > this.lastMarks) this.glow = 1;
    this.lastMarks = marks;
    this.spin += dt * this.speed;
    this.glow = Math.max(0, this.glow - dt * 2.2);
    const count = Math.max(1, marks);
    for (let i = 0; i < 3; i++) {
      const on = i < marks ? 1 : 0;
      if (on) {
        this.v[i]! += ((1 - this.s[i]!) * 420 - this.v[i]! * 16) * dt;
        this.s[i]! += this.v[i]! * dt;
      } else {
        this.v[i] = 0;
        this.s[i] = Math.max(0, this.s[i]! - dt * 7);
      }
      const goal = (i / count) * Math.PI * 2;
      this.offset[i] = this.s[i]! < 0.02 ? goal : damp(this.offset[i]!, goal, 8, dt);
    }
    this.scales.set(this.s[0]!, this.s[1]!, this.s[2]!, this.scales.w);
    this.angles.set(this.spin + this.offset[0]!, this.spin + this.offset[1]!, this.spin + this.offset[2]!, this.glow);
  }
}

let instanceCounter = 0;

/** Deterministic per-instance random in [0, 1) (creation order), so lab captures are repeatable. */
export function instanceSeed(): number {
  instanceCounter = (instanceCounter + 1) | 0;
  let h = Math.imul(instanceCounter ^ 0x9e3779b9, 0x85ebca6b);
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

/** Cheap smooth pseudo-random wiggle in [-1, 1] (sum of incommensurate sines). */
export const wiggle = (t: number, seed: number): number =>
  (Math.sin(t * 1.0 + seed * 12.9) + Math.sin(t * 2.31 + seed * 47.1) * 0.6 + Math.sin(t * 4.67 + seed * 3.7) * 0.3) /
  1.9;

export { Sphere };
