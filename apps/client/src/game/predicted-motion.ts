import { COMBAT, type MovementInput, type MovementState } from '@xianmi/shared';
import { wireMovementInput, type CombatView } from '@xianmi/shared/protocol';
import { Replay, type Constrain } from '../net';
import type { PredictedSkill } from './optimistic';

const TICK_MS = 1000 / COMBAT.tickRate;
const OFFSET_EPSILON = 1e-6;

export interface PredictedMotionOptions {
  constrain?: Constrain;
  correctionHalfLifeMs?: number;
  snapDistance?: number;
}

export interface MotionTick {
  readonly predicted: MovementState;
  readonly simTick: number;
  readonly move: MovementInput;
  readonly started: PredictedSkill | undefined;
}

interface LocalMotion {
  readonly chain: readonly PredictedSkill[];
  readonly replay: Replay;
  state: MovementState;
}

export class PredictedMotion {
  readonly offset = { x: 0, z: 0, altitude: 0 };
  private local: LocalMotion | undefined;
  private previous: MovementState | undefined;
  private lastBase: MovementState | undefined;
  private readonly decayPerTick: number;
  private readonly snapDistance: number;

  constructor(private readonly opts: PredictedMotionOptions = {}) {
    this.decayPerTick = 0.5 ** (TICK_MS / (opts.correctionHalfLifeMs ?? 80));
    this.snapDistance = opts.snapDistance ?? 4;
  }

  get active(): boolean {
    return this.local !== undefined;
  }

  reset(): void {
    this.local = undefined;
    this.previous = undefined;
    this.lastBase = undefined;
    this.clearOffset();
  }

  follow(shown: MovementState): void {
    this.reset();
    this.lastBase = shown;
  }

  beginTick(predicted: MovementState): void {
    this.decay();
    const last = this.lastBase;
    if (!this.local && last) this.absorb(last, predicted, true);
    this.previous = predicted;
  }

  endTick(t: MotionTick): MovementState {
    const move = wireMovementInput(t.move);
    if (t.started) this.startLocal(t.started, move, t.predicted);
    else if (this.local) this.local.state = this.local.replay.step(this.local.state, move, t.simTick);
    const l = this.local;
    if (l && resolved(l.chain)) {
      this.absorb(l.state, t.predicted, false);
      this.local = undefined;
    }
    const base = this.local?.state ?? t.predicted;
    this.lastBase = base;
    const o = this.offset;
    if (o.x === 0 && o.z === 0 && o.altitude === 0) return base;
    return { ...base, x: base.x + o.x, z: base.z + o.z, altitude: base.altitude + o.altitude };
  }

  private startLocal(p: PredictedSkill, move: MovementInput, fallback: MovementState): void {
    const from = this.local?.state ?? this.previous ?? fallback;
    const replay = new Replay(skillView(p), undefined, this.opts.constrain);
    this.local = {
      chain: [...(this.local?.chain ?? []), p],
      replay,
      state: replay.step({ ...from, facing: p.facing }, move, p.simTick),
    };
  }

  private absorb(from: MovementState, to: MovementState, snap: boolean): void {
    const dx = from.x - to.x;
    const dz = from.z - to.z;
    const da = from.altitude - to.altitude;
    if (dx === 0 && dz === 0 && da === 0) return;
    if (snap && Math.hypot(dx, dz, da) > this.snapDistance) {
      this.clearOffset();
      return;
    }
    this.offset.x += dx;
    this.offset.z += dz;
    this.offset.altitude += da;
  }

  private decay(): void {
    const o = this.offset;
    const k = this.decayPerTick;
    o.x = Math.abs(o.x * k) < OFFSET_EPSILON ? 0 : o.x * k;
    o.z = Math.abs(o.z * k) < OFFSET_EPSILON ? 0 : o.z * k;
    o.altitude = Math.abs(o.altitude * k) < OFFSET_EPSILON ? 0 : o.altitude * k;
  }

  private clearOffset(): void {
    this.offset.x = 0;
    this.offset.z = 0;
    this.offset.altitude = 0;
  }
}

function resolved(chain: readonly PredictedSkill[]): boolean {
  return chain.some((p) => p.outcome === 'rejected') || chain[chain.length - 1]?.outcome === 'confirmed';
}

function skillView(p: PredictedSkill): CombatView {
  return { h: 0, hp: 1, maxHp: 1, action: p.skill.actionState, skillId: p.skill.id, as: p.simTick, marks: 0 };
}
