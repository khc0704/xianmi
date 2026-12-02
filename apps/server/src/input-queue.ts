// Per-player input queue (a small jitter buffer). Owner: backend engineer.
//
// Anti-cheat core: the room consumes exactly ONE input per player per tick, whatever the client
// sends. Sending inputs faster only fills (and overflows) this bounded queue; it never makes anyone
// move faster. Holding inputs back (lag switch) only delays your own movement.
//
// - Starvation (no input queued this tick, e.g. a late packet): repeat the last applied move scaled
//   by decay^k for up to `starveMaxRepeat` ticks, then stand still. Flight toggles never repeat.
// - Overflow (more than `max` queued): drop the oldest.
// - Drift: if the queue never drained below `driftTarget` for a whole window, the client's clock
//   runs fast; drop the oldest so the backlog (= added latency) stays small.
// Dropped inputs fold their flight toggle into the next input (XOR, so two toggles cancel like they
// did on the client). The client finds out through `ack` and reconciles.
import type { MovementInput } from '@xianmi/shared';

export interface InputQueueOptions {
  max: number;
  starveDecay: number;
  starveMaxRepeat: number;
  /** Drift check window (ticks) and the backlog that counts as persistent. */
  driftWindowTicks?: number;
  driftTarget?: number;
}

export type PushResult = 'queued' | 'stale' | 'overflow';

interface Item {
  seq: number;
  input: MovementInput;
}

const IDLE: MovementInput = { moveX: 0, moveZ: 0, toggleFlight: false };

export class InputQueue {
  private readonly items: Item[] = [];
  private readonly driftWindow: number;
  private readonly driftTarget: number;
  /** Highest seq ever accepted (queued); later inputs must be strictly greater. */
  lastQueuedSeq = -1;
  /** Seq of the last input actually applied by the simulation (`snap.ack`). */
  ackSeq = -1;
  private last: MovementInput = IDLE;
  private starved = 0;
  private windowMin = Number.POSITIVE_INFINITY;
  private windowTicks = 0;
  readonly stats = { applied: 0, starvedTicks: 0, overflowDrops: 0, driftDrops: 0, stale: 0 };

  constructor(private readonly opts: InputQueueOptions) {
    this.driftWindow = opts.driftWindowTicks ?? 60;
    this.driftTarget = opts.driftTarget ?? 2;
  }

  get length(): number {
    return this.items.length;
  }

  /** Queue an already validated + sanitized input. */
  push(seq: number, input: MovementInput): PushResult {
    if (seq <= this.lastQueuedSeq) {
      this.stats.stale++;
      return 'stale';
    }
    this.lastQueuedSeq = seq;
    this.items.push({ seq, input });
    if (this.items.length > this.opts.max) {
      this.dropOldest();
      this.stats.overflowDrops++;
      return 'overflow';
    }
    return 'queued';
  }

  /** The input to apply this tick (call exactly once per tick). */
  next(): MovementInput {
    this.windowMin = Math.min(this.windowMin, this.items.length);
    if (++this.windowTicks >= this.driftWindow) {
      // Keep one input of slack for jitter; anything that never drained is pure added latency.
      let excess = Math.min(this.windowMin, this.items.length) - 1;
      if (this.windowMin >= this.driftTarget) {
        while (excess-- > 0) {
          this.dropOldest();
          this.stats.driftDrops++;
        }
      }
      this.windowMin = Number.POSITIVE_INFINITY;
      this.windowTicks = 0;
    }

    const item = this.items.shift();
    if (item) {
      this.ackSeq = item.seq;
      this.last = item.input;
      this.starved = 0;
      this.stats.applied++;
      return item.input;
    }
    this.stats.starvedTicks++;
    this.starved++;
    if (this.starved > this.opts.starveMaxRepeat) return IDLE;
    const k = this.opts.starveDecay ** this.starved;
    return { moveX: this.last.moveX * k, moveZ: this.last.moveZ * k, toggleFlight: false };
  }

  private dropOldest(): void {
    const dropped = this.items.shift();
    const head = this.items[0];
    if (!dropped) return;
    if (head) {
      if (dropped.input.toggleFlight) {
        head.input = { ...head.input, toggleFlight: !head.input.toggleFlight };
      }
    }
    // Everything up to the dropped seq is settled; the ack moves on when `head` is applied.
  }
}
