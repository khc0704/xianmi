import {
  COMBAT,
  ENTITY_STATS,
  SKILLS,
  skillPhaseAt,
  type ActionState,
  type CombatButton,
  type CombatEntityView,
  type CombatEvent,
  type SkillDef,
  type SkillId,
} from '@xianmi/shared';

const TICK_RATE = COMBAT.tickRate;
const PRESS_PRIORITY: readonly CombatButton[] = ['attack', 'skill1', 'skill2', 'dodge'];
const KIT = ENTITY_STATS.cultivator.kit;
const CONTROL_LOST: ReadonlySet<ActionState> = new Set(['hitstun', 'knockdown', 'stunned', 'dead']);
const STEERING_DEADZONE_SQ = 0.1 * 0.1;
const ECHO_EARLIEST_TICKS = 15;
const ECHO_GRACE_TICKS = 30;

export interface OptimisticTarget {
  readonly movement: { readonly x: number; readonly z: number };
  readonly action: ActionState;
  readonly hostile: boolean;
}

export interface OptimisticTick {
  readonly frameTick: number;
  readonly selfTick: number;
  readonly confirmWithin: number;
  readonly self: CombatEntityView;
  readonly pressed: Partial<Record<CombatButton, boolean>>;
  readonly aimX: number;
  readonly aimZ: number;
  readonly moveX: number;
  readonly moveZ: number;
  readonly targets: Iterable<OptimisticTarget>;
}

interface Combo {
  next: SkillId | undefined;
  expire: number;
}

export type PredictionOutcome = 'pending' | 'confirmed' | 'rejected';

export interface PredictedSkill {
  readonly skill: SkillDef;
  readonly simTick: number;
  readonly facing: number;
  readonly outcome: PredictionOutcome;
}

interface PredictedStart extends PredictedSkill {
  readonly slot: CombatButton;
  readonly deadline: number;
  readonly expires: number;
  readonly ready: number | undefined;
  readonly combo: Combo;
  readonly undoReady: number | undefined;
  readonly undoCombo: Combo;
  outcome: PredictionOutcome;
}

interface LocalAct {
  readonly skill: SkillDef;
  readonly frameStart: number;
  readonly facing: number;
  readonly prediction: PredictedStart;
  confirmed: boolean;
}

export interface OptimisticResult {
  readonly self: CombatEntityView;
  readonly events: readonly CombatEvent[];
  readonly started: PredictedSkill | undefined;
}

const ATTACK_CHAIN: ReadonlySet<SkillId> = (() => {
  const ids = new Set<SkillId>();
  for (let id = KIT.attack; id !== undefined && !ids.has(id); id = SKILLS[id]?.comboNext) ids.add(id);
  return ids;
})();

export interface OptimisticCounts {
  predicted: number;
  confirmed: number;
  rejected: number;
}

export class OptimisticActions {
  readonly counts: OptimisticCounts = { predicted: 0, confirmed: 0, rejected: 0 };
  private act: LocalAct | undefined;
  private buffered: { slot: CombatButton; simTick: number } | undefined;
  private combo: Combo = { next: undefined, expire: -1 };
  private readonly slotReady: Partial<Record<CombatButton, number>> = {};
  private predicted: PredictedStart[] = [];
  private lastFrameTick = Number.NEGATIVE_INFINITY;

  holdsMovement(): boolean {
    const a = this.act;
    return a !== undefined && this.lastFrameTick + 1 - a.frameStart < a.skill.moveCancelFromTick;
  }

  reset(): void {
    this.act = undefined;
    this.buffered = undefined;
    this.combo = { next: undefined, expire: -1 };
    for (const slot of PRESS_PRIORITY) delete this.slotReady[slot];
    for (const p of this.predicted) if (p.outcome === 'pending') p.outcome = 'rejected';
    this.predicted = [];
  }

  update(t: OptimisticTick, serverEvents: readonly CombatEvent[]): OptimisticResult {
    this.lastFrameTick = t.frameTick;
    const events = this.withoutEchoes(serverEvents, t.self.id);
    for (const p of this.predicted) if (p.outcome === 'pending' && t.frameTick >= p.deadline) this.reject(p);
    this.settle(t);
    this.learnFromServer(t);
    const started = this.tryStart(t);
    if (started) events.push(this.startEvent(started, t));
    this.predicted = this.predicted.filter((p) => t.frameTick <= p.expires);
    return { self: this.present(t), events, started };
  }

  cooldowns(selfTick: number): Partial<Record<CombatButton, number>> {
    const out: Partial<Record<CombatButton, number>> = {};
    for (const slot of PRESS_PRIORITY) {
      const ready = this.slotReady[slot];
      if (ready !== undefined && ready > selfTick) out[slot] = (ready - selfTick) / TICK_RATE;
    }
    return out;
  }

  private withoutEchoes(events: readonly CombatEvent[], selfId: string): CombatEvent[] {
    const out: CombatEvent[] = [];
    for (const e of events) {
      if (e.type === 'skillStart' && e.caster === selfId && this.claimEcho(e.skillId, e.tick)) continue;
      out.push(e);
    }
    return out;
  }

  private claimEcho(skillId: SkillId, simTick: number): boolean {
    const i = this.predicted.findIndex(
      (p) => p.skill.id === skillId && simTick - p.simTick >= -ECHO_EARLIEST_TICKS,
    );
    if (i < 0) return false;
    const [p] = this.predicted.splice(i, 1);
    if (p!.outcome === 'pending') p!.outcome = 'confirmed';
    const a = this.act;
    if (a && a.prediction === p) a.confirmed = true;
    this.counts.confirmed++;
    return true;
  }

  private reject(p: PredictedStart): void {
    p.outcome = 'rejected';
    this.counts.rejected++;
    if (this.act?.prediction === p) this.act = undefined;
    if (this.combo === p.combo) this.combo = p.undoCombo;
    if (p.ready === undefined || this.slotReady[p.slot] !== p.ready) return;
    if (p.undoReady === undefined) delete this.slotReady[p.slot];
    else this.slotReady[p.slot] = p.undoReady;
  }

  private settle(t: OptimisticTick): void {
    const a = this.act;
    if (!a) return;
    const st = t.frameTick - a.frameStart;
    const v = t.self;
    if (CONTROL_LOST.has(v.action)) {
      this.act = undefined;
      if (a.confirmed) return;
      this.reject(a.prediction);
      this.predicted = this.predicted.filter((p) => p !== a.prediction);
    } else if (a.confirmed && v.skillId !== a.skill.id) {
      this.act = undefined;
    } else if (st >= a.skill.durationTicks) {
      this.act = undefined;
    } else if (isSteering(t.moveX, t.moveZ) && st >= a.skill.moveCancelFromTick) {
      this.act = undefined;
    }
  }

  private learnFromServer(t: OptimisticTick): void {
    if (this.act) return;
    const v = t.self;
    const skill = v.skillId === undefined ? undefined : SKILLS[v.skillId];
    if (!skill || v.action !== skill.actionState) return;
    const start = t.selfTick - Math.round(v.actionTime * TICK_RATE);
    this.combo = ATTACK_CHAIN.has(skill.id)
      ? { next: skill.comboNext, expire: start + skill.durationTicks + (skill.comboWindowTicks ?? 0) }
      : { next: undefined, expire: -1 };
  }

  private tryStart(t: OptimisticTick): PredictedStart | undefined {
    const slot = lastPressed(t.pressed);
    if (slot) this.buffered = { slot, simTick: t.selfTick };
    const b = this.buffered;
    if (!b) return undefined;
    if (t.selfTick - b.simTick > COMBAT.inputBufferTicks || t.self.movement.mode !== 'ground') {
      this.buffered = undefined;
      return undefined;
    }
    if (!this.canAct(t) || !this.isReady(b.slot, t)) return undefined;
    this.buffered = undefined;
    const skill = this.skillFor(b.slot, t.selfTick);
    if (!skill) return undefined;
    return this.start(skill, b.slot, t);
  }

  private canAct(t: OptimisticTick): boolean {
    const v = t.self;
    if (CONTROL_LOST.has(v.action)) return false;
    const a = this.act;
    if (a) return t.frameTick - a.frameStart >= a.skill.cancelFromTick;
    if (v.action === 'idle' || v.action === 'move') return true;
    const skill = v.skillId === undefined ? undefined : SKILLS[v.skillId];
    return skill !== undefined && Math.round(v.actionTime * TICK_RATE) >= skill.cancelFromTick;
  }

  private isReady(slot: CombatButton, t: OptimisticTick): boolean {
    const serverCooling = (t.self.cooldowns?.[slot] ?? 0) > 1e-6;
    return !serverCooling && (this.slotReady[slot] ?? -Infinity) <= t.selfTick;
  }

  private skillFor(slot: CombatButton, simTick: number): SkillDef | undefined {
    const c = this.combo;
    if (slot === 'attack' && c.next !== undefined && simTick <= c.expire) return SKILLS[c.next];
    const id = KIT[slot];
    return id === undefined ? undefined : SKILLS[id];
  }

  private start(skill: SkillDef, slot: CombatButton, t: OptimisticTick): PredictedStart {
    const facing = castFacing(skill, t);
    const ready = skill.cooldownTicks > 0 ? t.selfTick + skill.cooldownTicks : undefined;
    const combo: Combo =
      slot === 'attack'
        ? {
            next: skill.comboNext,
            expire: t.selfTick + skill.durationTicks + (skill.comboWindowTicks ?? 0),
          }
        : { next: undefined, expire: -1 };
    const prediction: PredictedStart = {
      skill,
      slot,
      simTick: t.selfTick,
      facing,
      deadline: t.frameTick + t.confirmWithin,
      expires: t.frameTick + t.confirmWithin + ECHO_GRACE_TICKS,
      ready,
      combo,
      undoReady: this.slotReady[slot],
      undoCombo: this.combo,
      outcome: 'pending',
    };
    if (ready !== undefined) this.slotReady[slot] = ready;
    this.combo = combo;
    this.predicted.push(prediction);
    this.act = { skill, frameStart: t.frameTick, facing, prediction, confirmed: false };
    this.counts.predicted++;
    return prediction;
  }

  private startEvent(p: PredictedStart, t: OptimisticTick): CombatEvent {
    const m = t.self.movement;
    return {
      type: 'skillStart',
      tick: p.simTick,
      caster: t.self.id,
      skillId: p.skill.id,
      x: m.x,
      z: m.z,
      facing: p.facing,
    };
  }

  private present(t: OptimisticTick): CombatEntityView {
    const a = this.act;
    if (!a) return t.self;
    const st = Math.max(0, t.frameTick - a.frameStart);
    return {
      ...t.self,
      action: a.skill.actionState,
      skillId: a.skill.id,
      skillPhase: skillPhaseAt(a.skill, st),
      actionTime: st / TICK_RATE,
      movement: a.confirmed ? t.self.movement : { ...t.self.movement, facing: a.facing },
    };
  }
}

function lastPressed(pressed: Partial<Record<CombatButton, boolean>>): CombatButton | undefined {
  let slot: CombatButton | undefined;
  for (const b of PRESS_PRIORITY) if (pressed[b]) slot = b;
  return slot;
}

function isSteering(x: number, z: number): boolean {
  return x * x + z * z > STEERING_DEADZONE_SQ;
}

function castFacing(skill: SkillDef, t: OptimisticTick): number {
  const m = t.self.movement;
  if (skill.aimSource === 'movement') {
    return isSteering(t.moveX, t.moveZ) ? Math.atan2(t.moveX, t.moveZ) : m.facing;
  }
  if (t.aimX !== 0 || t.aimZ !== 0) return Math.atan2(t.aimX, t.aimZ);
  const target = autoAimTarget(m.x, m.z, m.facing, t.targets);
  return target ? Math.atan2(target.x - m.x, target.z - m.z) : m.facing;
}

function autoAimTarget(
  x: number,
  z: number,
  facing: number,
  targets: Iterable<OptimisticTarget>,
): { x: number; z: number } | undefined {
  const fx = Math.sin(facing);
  const fz = Math.cos(facing);
  const coneRange2 = COMBAT.autoAimRange ** 2;
  const anyRange2 = COMBAT.autoAimAnyDirectionRange ** 2;
  let best: { x: number; z: number } | undefined;
  let bestScore = Infinity;
  for (const t of targets) {
    if (!t.hostile || t.action === 'dead') continue;
    const dx = t.movement.x - x;
    const dz = t.movement.z - z;
    const d2 = dx * dx + dz * dz;
    const d = Math.sqrt(d2);
    const inCone = d2 === 0 || dx * fx + dz * fz >= COMBAT.autoAimConeCos * d;
    if (d2 > (inCone ? coneRange2 : anyRange2)) continue;
    const score = inCone ? d : d + COMBAT.autoAimOffConePenalty;
    if (score < bestScore) {
      best = t.movement;
      bestScore = score;
    }
  }
  return best;
}
