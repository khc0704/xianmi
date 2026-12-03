import type { CombatButton } from '@xianmi/shared';

export const COMBAT_BUTTONS: readonly CombatButton[] = ['attack', 'skill1', 'skill2', 'dodge'];

export type ButtonCounts = Partial<Record<CombatButton, number>>;

export type AimIntent =
  { kind: 'pointer'; ndcX: number; ndcY: number } | { kind: 'stick'; x: number; y: number };

export interface DeviceSample {
  moveX: number;
  moveY: number;
  flightPresses: number;
  autoplayPresses?: number;
  presses?: ButtonCounts;
  aim?: AimIntent;
  zoom?: number;
}

export function addCounts(into: ButtonCounts, from: ButtonCounts | undefined): void {
  if (!from) return;
  for (const b of COMBAT_BUTTONS) {
    const n = from[b];
    if (n) into[b] = (into[b] ?? 0) + n;
  }
}

export function nowSec(): number {
  return performance.now() / 1000;
}
