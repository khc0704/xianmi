import type { MovementState } from '../movement';

export interface StateHistory {
  readonly ticks: Float64Array;
  readonly x: Float64Array;
  readonly z: Float64Array;
  readonly altitude: Float64Array;
  readonly invulnerable: Uint8Array;
}

export interface HitTestPose {
  x: number;
  z: number;
  altitude: number;
  invulnerable: boolean;
}

export function createStateHistory(capacity: number): StateHistory {
  return {
    ticks: new Float64Array(capacity).fill(-1),
    x: new Float64Array(capacity),
    z: new Float64Array(capacity),
    altitude: new Float64Array(capacity),
    invulnerable: new Uint8Array(capacity),
  };
}

export function recordState(
  h: StateHistory,
  tick: number,
  m: MovementState,
  invulnerable: boolean,
): void {
  const slot = tick % h.ticks.length;
  h.ticks[slot] = tick;
  h.x[slot] = m.x;
  h.z[slot] = m.z;
  h.altitude[slot] = m.altitude;
  h.invulnerable[slot] = invulnerable ? 1 : 0;
}

/** Earliest recorded tick in [tick, now), so an entity spawned after `tick` uses its first state. */
export function recordedSlotFrom(h: StateHistory, tick: number, now: number): number {
  const capacity = h.ticks.length;
  for (let k = tick; k < now; k++) {
    const slot = k % capacity;
    if (h.ticks[slot] === k) return slot;
  }
  return -1;
}

export function readPose(h: StateHistory, slot: number, out: HitTestPose): HitTestPose {
  out.x = h.x[slot]!;
  out.z = h.z[slot]!;
  out.altitude = h.altitude[slot]!;
  out.invulnerable = h.invulnerable[slot] === 1;
  return out;
}
