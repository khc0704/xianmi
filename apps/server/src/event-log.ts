import type { NetEvent } from '@xianmi/shared/protocol';

export interface Routed<P> {
  readonly ev: NetEvent;
  readonly a: P | undefined;
  readonly b: P | undefined;
  readonly x: number;
  readonly z: number;
}

interface Batch<P> {
  tick: number;
  items: Routed<P>[];
}

export class EventLog<P> {
  private readonly batches: Batch<P>[] = [];
  total = 0;

  constructor(private readonly keepTicks: number) {}

  push(tick: number, items: Routed<P>[]): void {
    if (items.length > 0) {
      this.batches.push({ tick, items });
      this.total += items.length;
    }
    while (this.batches.length > 0 && this.batches[0]!.tick <= tick - this.keepTicks) {
      this.total -= this.batches.shift()!.items.length;
    }
  }

  collect(afterTick: number, include: (r: Routed<P>) => boolean, out: NetEvent[]): NetEvent[] {
    for (const b of this.batches) {
      if (b.tick <= afterTick) continue;
      for (const r of b.items) if (include(r)) out.push(r.ev);
    }
    return out;
  }
}
