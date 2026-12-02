import type { CombatEvent, EntityId } from '@xianmi/shared';

export function primaryActor(e: CombatEvent): EntityId {
  switch (e.type) {
    case 'hit':
    case 'evade':
    case 'thunderBurst':
      return e.attacker;
    case 'skillStart':
    case 'telegraph':
      return e.caster;
    case 'spawn':
      return e.id;
    default:
      return e.target;
  }
}

export class EventQueue {
  private readonly queue: CombatEvent[] = [];

  constructor(private readonly maxQueued = 2048) {}

  get length(): number {
    return this.queue.length;
  }

  clear(): void {
    this.queue.length = 0;
  }

  push(e: CombatEvent, out: CombatEvent[]): void {
    const q = this.queue;
    let i = q.length;
    while (i > 0 && q[i - 1]!.tick > e.tick) i--;
    q.splice(i, 0, e);
    if (q.length > this.maxQueued) out.push(q.shift()!);
  }

  release(renderTick: number, out: CombatEvent[]): CombatEvent[] {
    const q = this.queue;
    let n = 0;
    while (n < q.length && q[n]!.tick <= renderTick) n++;
    for (let i = 0; i < n; i++) out.push(q[i]!);
    q.splice(0, n);
    return out;
  }
}
