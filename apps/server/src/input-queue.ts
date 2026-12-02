import type { MovementInput } from '@xianmi/shared';

export interface InputQueueOptions {
  max: number;
  starveDecay: number;
  starveMaxRepeat: number;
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
  lastQueuedSeq = -1;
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

  next(): MovementInput {
    this.windowMin = Math.min(this.windowMin, this.items.length);
    if (++this.windowTicks >= this.driftWindow) {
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
    if (dropped?.input.toggleFlight && head) {
      head.input = { ...head.input, toggleFlight: !head.input.toggleFlight };
    }
  }
}
