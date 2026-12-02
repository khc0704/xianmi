// Fixed-step clock, edge latch and render interpolation for the game loop. Owner: gameplay engineer.
// Pure (no DOM / three.js) so it is unit-tested in node.
import { wrapAngle, type MovementState } from '@xianmi/shared';

/**
 * Accumulator for a fixed simulation step. Real frame time goes in, a whole number of ticks comes
 * out, and `alpha` is how far the renderer is between the previous and the current tick.
 */
export class FixedStepClock {
  private acc = 0;

  constructor(
    readonly step: number,
    /** Real frame time is clamped to this (debugger pauses, hitches). */
    readonly maxFrameDt = 0.25,
    /** At most this many ticks per frame; any backlog beyond it is dropped (slow-mo, not a spiral of death). */
    readonly maxTicksPerFrame = 5,
  ) {}

  /** Feed one frame's real time (s); returns how many fixed ticks to run now. */
  advance(frameDt: number): number {
    const dt = Number.isFinite(frameDt) && frameDt > 0 ? Math.min(frameDt, this.maxFrameDt) : 0;
    this.acc += dt;
    let ticks = 0;
    while (this.acc >= this.step && ticks < this.maxTicksPerFrame) {
      this.acc -= this.step;
      ticks++;
    }
    // Could not keep up: keep the sub-tick phase, drop the backlog.
    if (this.acc >= this.step) this.acc %= this.step;
    return ticks;
  }

  /** Interpolation factor in [0, 1) between the previous and the current tick. */
  get alpha(): number {
    return this.acc / this.step;
  }

  /** Drop accumulated time (tab hidden, long stall). */
  reset(): void {
    this.acc = 0;
  }
}

/**
 * Latches edge-triggered presses (sampled per frame) until sim ticks consume them: a press made on a
 * frame that runs no tick is kept for the next tick; a frame that runs several ticks hands it to the
 * first one only. A burst beyond `max` unconsumed presses collapses.
 */
export class EdgeLatch {
  private count = 0;

  constructor(private readonly max = 2) {}

  press(): void {
    this.count = Math.min(this.count + 1, this.max);
  }

  /** Call once per sim tick: true if a press is waiting (and consumes it). */
  consume(): boolean {
    if (this.count === 0) return false;
    this.count--;
    return true;
  }

  get pending(): number {
    return this.count;
  }
}

/** Render-side snapshot of the player between two sim ticks. */
export interface InterpolatedPlayer {
  x: number;
  z: number;
  altitude: number;
  facing: number;
  vx: number;
  vz: number;
}

export function interpolate(a: MovementState, b: MovementState, alpha: number): InterpolatedPlayer {
  const t = Math.min(1, Math.max(0, alpha));
  const lerp = (p: number, q: number) => p + (q - p) * t;
  return {
    x: lerp(a.x, b.x),
    z: lerp(a.z, b.z),
    altitude: lerp(a.altitude, b.altitude),
    // Shortest way round, so +179° → -179° turns 2°, not 358°.
    facing: wrapAngle(a.facing + wrapAngle(b.facing - a.facing) * t),
    vx: lerp(a.vx, b.vx),
    vz: lerp(a.vz, b.vz),
  };
}
