import { COMBAT, MOVEMENT_DT, stepMovement, type MovementInput, type MovementState } from '@xianmi/shared';
import { knownSkill, type CombatView } from '@xianmi/shared/protocol';

export type Constrain = (from: MovementState, to: MovementState) => MovementState;

export interface ReconcileResult {
  replayed: number;
  correction: { x: number; z: number; altitude: number };
  distance: number;
}

export interface AuthoritativeSelf {
  tick: number;
  ack: number;
  state: MovementState;
  combat: CombatView;
}

export interface Knockback {
  tick: number;
  dirX: number;
  dirZ: number;
  distance: number;
}

interface PendingInput {
  seq: number;
  input: MovementInput;
}

const TICK_RATE = COMBAT.tickRate;
const NO_MOVE: MovementInput = { moveX: 0, moveZ: 0, toggleFlight: false };
const STEERING_DEADZONE_SQ = 0.1 * 0.1;
const KNOCKBACK_TICKS = COMBAT.knockbackTicks;
const KNOCKBACK_WEIGHT_SUM = (KNOCKBACK_TICKS * (KNOCKBACK_TICKS + 1)) / 2;
const UNCONSTRAINED: Constrain = (_from, to) => to;

export class Replay {
  private skillOver = false;

  constructor(
    readonly combat: CombatView | undefined,
    readonly knockback: Knockback | undefined = undefined,
    private readonly constrain: Constrain = UNCONSTRAINED,
  ) {}

  step(s: MovementState, move: MovementInput, tick: number): MovementState {
    const combat = this.combat;
    const action = combat?.action ?? 'idle';
    const skill = combat && action !== 'dead' && !this.skillOver ? knownSkill(combat.skillId) : undefined;
    let next: MovementState;
    if (skill) {
      const st = tick - combat!.as;
      const steering = move.moveX * move.moveX + move.moveZ * move.moveZ > STEERING_DEADZONE_SQ;
      this.skillOver = st >= skill.durationTicks || (steering && st >= skill.moveCancelFromTick);
      next = this.skillOver ? stepMovement(s, move, MOVEMENT_DT) : rootMotion(s, skill.rootMotion, st);
    } else if (action === 'idle' || action === 'move' || this.skillOver) {
      next = stepMovement(s, move, MOVEMENT_DT);
    } else {
      next = withoutControl(s, tick, this.knockback);
    }
    return this.constrain(s, next);
  }
}

function rootMotion(
  s: MovementState,
  segments: ReadonlyArray<{ fromTick: number; toTick: number; distance: number }>,
  st: number,
): MovementState {
  let step = 0;
  for (const seg of segments) {
    if (st >= seg.fromTick && st < seg.toTick) step += seg.distance / (seg.toTick - seg.fromTick);
  }
  step = Math.min(step, COMBAT.maxRootMotionSpeed / TICK_RATE);
  const dirX = Math.sin(s.facing);
  const dirZ = Math.cos(s.facing);
  return {
    x: s.x + dirX * step,
    z: s.z + dirZ * step,
    altitude: s.altitude,
    facing: s.facing,
    mode: s.mode,
    vx: dirX * step * TICK_RATE,
    vz: dirZ * step * TICK_RATE,
    vy: s.vy,
    modeTime: s.modeTime + MOVEMENT_DT,
  };
}

function withoutControl(s: MovementState, tick: number, kb: Knockback | undefined): MovementState {
  const settled = stepMovement(s, NO_MOVE, MOVEMENT_DT);
  let kx = 0;
  let kz = 0;
  const k = kb ? tick - kb.tick - 1 : -1;
  if (kb && kb.distance > 0 && k >= 0 && k < KNOCKBACK_TICKS) {
    const d = (kb.distance * (KNOCKBACK_TICKS - k)) / KNOCKBACK_WEIGHT_SUM;
    kx = kb.dirX * d;
    kz = kb.dirZ * d;
  }
  return { ...settled, x: s.x + kx, z: s.z + kz, vx: kx * TICK_RATE, vz: kz * TICK_RATE };
}

export class Prediction {
  private pending: PendingInput[] = [];
  private current: MovementState;
  private tick: number;
  private combat: CombatView | undefined;
  private knockback: Knockback | undefined;
  private replay: Replay;
  lastAck = -1;

  constructor(
    initial: MovementState,
    initialTick: number,
    private readonly opts: { maxPending?: number; constrain?: Constrain } = {},
  ) {
    this.current = initial;
    this.tick = initialTick;
    this.replay = this.newReplay();
  }

  get state(): MovementState {
    return this.current;
  }

  get predictedTick(): number {
    return this.tick;
  }

  get pendingCount(): number {
    return this.pending.length;
  }

  noteKnockback(kb: Knockback): void {
    if (kb.distance <= 0) return;
    if (!this.knockback || kb.tick >= this.knockback.tick) this.knockback = kb;
  }

  apply(seq: number, wireInput: MovementInput): MovementState {
    this.tick++;
    this.current = this.replay.step(this.current, wireInput, this.tick);
    this.pending.push({ seq, input: wireInput });
    if (this.pending.length > (this.opts.maxPending ?? 256)) this.pending.shift();
    return this.current;
  }

  reconcile(auth: AuthoritativeSelf): ReconcileResult | undefined {
    if (auth.ack < this.lastAck) return undefined;
    this.lastAck = auth.ack;
    this.combat = auth.combat;
    let drop = 0;
    while (drop < this.pending.length && this.pending[drop]!.seq <= auth.ack) drop++;
    if (drop > 0) this.pending.splice(0, drop);

    this.replay = this.newReplay();
    let s = auth.state;
    let tick = auth.tick;
    for (const p of this.pending) s = this.replay.step(s, p.input, ++tick);
    const before = this.current;
    this.current = s;
    this.tick = tick;
    const correction = { x: s.x - before.x, z: s.z - before.z, altitude: s.altitude - before.altitude };
    return {
      replayed: this.pending.length,
      correction,
      distance: Math.hypot(correction.x, correction.z, correction.altitude),
    };
  }

  private newReplay(): Replay {
    return new Replay(this.combat, this.knockback, this.opts.constrain);
  }
}
