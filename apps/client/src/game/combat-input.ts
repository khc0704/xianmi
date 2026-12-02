import type { CombatButton } from '@xianmi/shared';
import { EdgeLatch } from './sim-clock';

export const COMBAT_SLOTS: readonly CombatButton[] = ['attack', 'skill1', 'skill2', 'dodge'];

export class CombatButtonLatch {
  private readonly latches: Record<CombatButton, EdgeLatch>;

  constructor(maxPending = 2) {
    this.latches = {
      attack: new EdgeLatch(maxPending),
      skill1: new EdgeLatch(maxPending),
      skill2: new EdgeLatch(maxPending),
      dodge: new EdgeLatch(maxPending),
    };
  }

  press(counts: Partial<Record<CombatButton, number>> | undefined): void {
    if (!counts) return;
    for (const slot of COMBAT_SLOTS) {
      const n = counts[slot] ?? 0;
      for (let i = 0; i < n && i < 4; i++) this.latches[slot].press();
    }
  }

  consume(): Partial<Record<CombatButton, boolean>> {
    const out: Partial<Record<CombatButton, boolean>> = {};
    for (const slot of COMBAT_SLOTS) if (this.latches[slot].consume()) out[slot] = true;
    return out;
  }

  pending(slot: CombatButton): number {
    return this.latches[slot].pending;
  }
}

export function screenToWorld(x: number, y: number, yaw: number): { x: number; z: number } {
  const s = Math.sin(yaw);
  const c = Math.cos(yaw);
  return { x: x * c - y * s, z: -x * s - y * c };
}

export function aimToward(
  fromX: number,
  fromZ: number,
  toX: number,
  toZ: number,
  deadRadius = 0.4,
): { x: number; z: number } {
  const dx = toX - fromX;
  const dz = toZ - fromZ;
  const d = Math.hypot(dx, dz);
  if (!(d > deadRadius) || !Number.isFinite(d)) return { x: 0, z: 0 };
  return { x: dx / d, z: dz / d };
}
