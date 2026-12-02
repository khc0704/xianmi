import { NO_BUTTONS, type DecodedInput } from '@xianmi/shared/protocol';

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
  input: DecodedInput;
}

export const IDLE_INPUT: DecodedInput = {
  move: { moveX: 0, moveZ: 0, toggleFlight: false },
  aimX: 0,
  aimZ: 0,
  buttons: NO_BUTTONS,
  viewTick: undefined,
};

export class InputQueue {
  private readonly items: Item[] = [];
  private readonly driftWindow: number;
  private readonly driftTarget: number;
  lastQueuedSeq = -1;
  ackSeq = -1;
  private last: DecodedInput = IDLE_INPUT;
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

  push(seq: number, input: DecodedInput): PushResult {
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

  next(): DecodedInput {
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
    const viewTick = this.last.viewTick;
    if (this.starved > this.opts.starveMaxRepeat) return viewTick === undefined ? IDLE_INPUT : { ...IDLE_INPUT, viewTick };
    const k = this.opts.starveDecay ** this.starved;
    const move = this.last.move;
    return {
      move: { moveX: move.moveX * k, moveZ: move.moveZ * k, toggleFlight: false },
      aimX: 0,
      aimZ: 0,
      buttons: NO_BUTTONS,
      viewTick,
    };
  }

  private dropOldest(): void {
    const dropped = this.items.shift();
    const head = this.items[0];
    if (!dropped || !head) return;
    const d = dropped.input;
    const h = head.input;
    const toggle = d.move.toggleFlight !== h.move.toggleFlight;
    const buttons = h.buttons | d.buttons;
    const takeAim = d.buttons !== NO_BUTTONS && h.aimX === 0 && h.aimZ === 0;
    if (toggle === h.move.toggleFlight && buttons === h.buttons && !takeAim) return;
    head.input = {
      ...h,
      move: { ...h.move, toggleFlight: toggle },
      buttons,
      aimX: takeAim ? d.aimX : h.aimX,
      aimZ: takeAim ? d.aimZ : h.aimZ,
    };
  }
}
