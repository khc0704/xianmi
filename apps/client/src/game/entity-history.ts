import {
  MOVEMENT_DT,
  wrapAngle,
  type ActionState,
  type CombatEntityView,
  type SkillId,
  type SkillPhase,
} from '@xianmi/shared';

export interface SampledEntity {
  x: number;
  z: number;
  altitude: number;
  facing: number;
  vx: number;
  vz: number;
  airborne: boolean;
  action: ActionState;
  skillId?: SkillId;
  skillPhase?: SkillPhase;
  actionTime: number;
  hp: number;
  maxHp: number;
  thunderMarks: number;
  poise?: number;
  maxPoise?: number;
}

export function snapshotView(v: CombatEntityView): CombatEntityView {
  return {
    ...v,
    movement: { ...v.movement },
    cooldowns: v.cooldowns ? { ...v.cooldowns } : undefined,
  };
}

export class EntityHistory {
  private readonly ticks: number[] = [];
  private readonly views: CombatEntityView[] = [];

  constructor(readonly capacity = 16) {}

  push(tick: number, view: CombatEntityView): void {
    const last = this.ticks[this.ticks.length - 1];
    if (last !== undefined && tick <= last) {
      while (this.ticks.length && this.ticks[this.ticks.length - 1]! >= tick) {
        this.ticks.pop();
        this.views.pop();
      }
    }
    this.ticks.push(tick);
    this.views.push(snapshotView(view));
    if (this.ticks.length > this.capacity) {
      this.ticks.shift();
      this.views.shift();
    }
  }

  clear(): void {
    this.ticks.length = 0;
    this.views.length = 0;
  }

  get size(): number {
    return this.ticks.length;
  }

  get latest(): CombatEntityView | undefined {
    return this.views[this.views.length - 1];
  }

  get latestTick(): number | undefined {
    return this.ticks[this.ticks.length - 1];
  }

  sample(t: number): SampledEntity | undefined {
    const n = this.ticks.length;
    if (n === 0) return undefined;
    let i = n - 1;
    while (i > 0 && this.ticks[i]! > t) i--;
    const a = this.views[i]!;
    const ta = this.ticks[i]!;
    const b = i + 1 < n ? this.views[i + 1]! : a;
    const tb = i + 1 < n ? this.ticks[i + 1]! : ta;
    const frac = tb > ta ? Math.min(1, Math.max(0, (t - ta) / (tb - ta))) : 0;
    const lerp = (p: number, q: number) => p + (q - p) * frac;
    const ma = a.movement;
    const mb = b.movement;
    const sameAction =
      a.action === b.action && a.skillId === b.skillId && a.skillPhase === b.skillPhase;
    return {
      x: lerp(ma.x, mb.x),
      z: lerp(ma.z, mb.z),
      altitude: lerp(ma.altitude, mb.altitude),
      facing: wrapAngle(ma.facing + wrapAngle(mb.facing - ma.facing) * frac),
      vx: lerp(ma.vx, mb.vx),
      vz: lerp(ma.vz, mb.vz),
      airborne: ma.mode !== 'ground',
      action: a.action,
      skillId: a.skillId,
      skillPhase: a.skillPhase,
      actionTime: sameAction
        ? lerp(a.actionTime, b.actionTime)
        : a.actionTime + frac * (tb - ta) * MOVEMENT_DT,
      hp: a.hp,
      maxHp: a.maxHp,
      thunderMarks: a.thunderMarks,
      poise: a.poise,
      maxPoise: a.maxPoise,
    };
  }
}
