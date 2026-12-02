// Combat input latching and aim helpers. Owner: gameplay engineer. Pure (no DOM / three.js).
import type { CombatButton } from '@xianmi/shared';
import { EdgeLatch } from './sim-clock';

export const COMBAT_SLOTS: readonly CombatButton[] = ['attack', 'skill1', 'skill2', 'dodge'];

/**
 * One EdgeLatch per combat slot: presses sampled per frame wait for a sim tick; each tick consumes
 * at most one press per slot, so a press is never lost (no-tick frames) or doubled (multi-tick
 * frames). The sim buffers presses ~150 ms on its side (docs/combat.md §3).
 */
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

  /** Record a frame's press counts. */
  press(counts: Partial<Record<CombatButton, number>> | undefined): void {
    if (!counts) return;
    for (const slot of COMBAT_SLOTS) {
      const n = counts[slot] ?? 0;
      for (let i = 0; i < n && i < 4; i++) this.latches[slot].press();
    }
  }

  /** Call once per sim tick: the slots pressed for this tick (only `true` keys are present). */
  consume(): Partial<Record<CombatButton, boolean>> {
    const out: Partial<Record<CombatButton, boolean>> = {};
    for (const slot of COMBAT_SLOTS) if (this.latches[slot].consume()) out[slot] = true;
    return out;
  }

  pending(slot: CombatButton): number {
    return this.latches[slot].pending;
  }
}

/**
 * Screen-relative direction (x right, y up) → world XZ for the fixed camera yaw
 * (screen up = (-sin yaw, -cos yaw), screen right = (cos yaw, -sin yaw)).
 */
export function screenToWorld(x: number, y: number, yaw: number): { x: number; z: number } {
  const s = Math.sin(yaw);
  const c = Math.cos(yaw);
  return { x: x * c - y * s, z: -x * s - y * c };
}

/** Aim from the player toward a ground point; zero (auto-target) when the point is on the player. */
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
