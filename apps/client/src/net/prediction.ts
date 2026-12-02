import { MOVEMENT_DT, stepMovement, type MovementInput, type MovementState } from '@xianmi/shared';

export interface ReconcileResult {
  replayed: number;
  correction: { x: number; z: number; altitude: number };
  distance: number;
}

interface PendingInput {
  seq: number;
  input: MovementInput;
}

export class Prediction {
  private pending: PendingInput[] = [];
  private current: MovementState;
  lastAck = -1;

  constructor(
    initial: MovementState,
    private readonly maxPending = 256,
  ) {
    this.current = initial;
  }

  get state(): MovementState {
    return this.current;
  }

  get pendingCount(): number {
    return this.pending.length;
  }

  reset(state: MovementState): void {
    this.current = state;
    this.pending = [];
    this.lastAck = -1;
  }

  apply(seq: number, wireInput: MovementInput): MovementState {
    this.current = stepMovement(this.current, wireInput, MOVEMENT_DT);
    this.pending.push({ seq, input: wireInput });
    if (this.pending.length > this.maxPending) this.pending.shift();
    return this.current;
  }

  reconcile(ack: number, authoritative: MovementState): ReconcileResult | undefined {
    if (ack < this.lastAck) return undefined;
    this.lastAck = ack;
    let drop = 0;
    while (drop < this.pending.length && this.pending[drop]!.seq <= ack) drop++;
    if (drop > 0) this.pending.splice(0, drop);

    let s = authoritative;
    for (const p of this.pending) s = stepMovement(s, p.input, MOVEMENT_DT);
    const before = this.current;
    this.current = s;
    const correction = { x: s.x - before.x, z: s.z - before.z, altitude: s.altitude - before.altitude };
    return {
      replayed: this.pending.length,
      correction,
      distance: Math.hypot(correction.x, correction.z, correction.altitude),
    };
  }
}
