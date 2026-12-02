// Hold-to-repeat for the attack button. Owner: gameplay engineer. Pure (no DOM) for unit tests.
//
// A press is edge-triggered. While the button stays held, extra presses are generated at a fixed
// interval, shorter than the sim's ~150 ms input buffer, so holding attack keeps the combo chaining
// (Lost Ark / Path of Exile style) without a "dropped" stage between repeats.

export const ATTACK_REPEAT = {
  /** Delay after the initial press before the first repeat (a quick tap never doubles). */
  initialDelay: 0.22,
  /** Interval between repeats while held (s). */
  interval: 0.12,
} as const;

export class HoldRepeat {
  private holders = 0;
  private nextAt = Infinity;
  private pending = 0;

  constructor(
    readonly initialDelay: number = ATTACK_REPEAT.initialDelay,
    readonly interval: number = ATTACK_REPEAT.interval,
  ) {}

  get held(): boolean {
    return this.holders > 0;
  }

  /** A finger / button went down at `now` (s). Multiple holders (two fingers) count as one press. */
  down(now: number): void {
    if (this.holders === 0) {
      this.pending++;
      this.nextAt = now + this.initialDelay;
    }
    this.holders++;
  }

  up(): void {
    this.holders = Math.max(0, this.holders - 1);
    if (this.holders === 0) this.nextAt = Infinity;
  }

  /** Release everything (blur / tab hidden). Presses already made are kept. */
  reset(): void {
    this.holders = 0;
    this.nextAt = Infinity;
  }

  /** Presses since the previous call: the initial edge plus any repeats due by `now`. */
  take(now: number): number {
    let n = this.pending;
    this.pending = 0;
    if (this.holders > 0 && Number.isFinite(this.nextAt)) {
      let repeats = 0;
      while (now >= this.nextAt && repeats < 2) {
        repeats++;
        this.nextAt += this.interval;
      }
      // After a long stall (hidden tab) resync instead of firing a burst of stale repeats.
      if (now >= this.nextAt) this.nextAt = now + this.interval;
      n += repeats;
    }
    return n;
  }
}
