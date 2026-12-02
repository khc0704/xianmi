// Shared types for input devices. Internal to input/ (game code only sees `InputFrame`).
import type { CombatButton } from '@xianmi/shared';

export const COMBAT_BUTTONS: readonly CombatButton[] = ['attack', 'skill1', 'skill2', 'dodge'];

export type ButtonCounts = Partial<Record<CombatButton, number>>;

/**
 * Explicit aim intent.
 * - `pointer`: mouse position in normalised device coordinates of the game view; game/ casts a
 *   camera ray onto the ground and aims from the player toward the hit point.
 * - `stick`: screen-relative direction (x right, y up), e.g. a gamepad right stick.
 * No aim at all means "let the sim auto-target" (touch).
 */
export type AimIntent =
  | { kind: 'pointer'; ndcX: number; ndcY: number }
  | { kind: 'stick'; x: number; y: number };

export interface DeviceSample {
  /** Screen-relative: x = right, y = up. Magnitude 0..1. */
  moveX: number;
  moveY: number;
  /** Flight toggle presses since the previous sample (edge-triggered, consumed by sampling). */
  flightPresses: number;
  /** Combat button presses since the previous sample (edge-triggered, incl. hold-repeat). */
  presses?: ButtonCounts;
  aim?: AimIntent;
}

export function addCounts(into: ButtonCounts, from: ButtonCounts | undefined): void {
  if (!from) return;
  for (const b of COMBAT_BUTTONS) {
    const n = from[b];
    if (n) into[b] = (into[b] ?? 0) + n;
  }
}

/** Seconds, monotonic (performance.now based). */
export function nowSec(): number {
  return performance.now() / 1000;
}
