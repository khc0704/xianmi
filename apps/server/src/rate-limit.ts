// Per-connection rate limiting: a token bucket plus a decaying violation score.

export class TokenBucket {
  private tokens: number;
  private last: number;

  constructor(
    private readonly ratePerSec: number,
    private readonly burst: number,
    nowMs: number,
  ) {
    this.tokens = burst;
    this.last = nowMs;
  }

  /** Take one token; false when the bucket is empty (the message should be dropped). */
  take(nowMs: number, cost = 1): boolean {
    this.refill(nowMs);
    if (this.tokens < cost) return false;
    this.tokens -= cost;
    return true;
  }

  private refill(nowMs: number): void {
    const dt = Math.max(0, nowMs - this.last) / 1000;
    this.last = nowMs;
    this.tokens = Math.min(this.burst, this.tokens + dt * this.ratePerSec);
  }
}

/** A score that grows on each violation and decays linearly; `add` reports when it crosses `limit`. */
export class DecayingScore {
  private value = 0;
  private last: number;

  constructor(
    private readonly decayPerSec: number,
    private readonly limit: number,
    nowMs: number,
  ) {
    this.last = nowMs;
  }

  /** Add `amount`; returns true once the score exceeds the limit. */
  add(nowMs: number, amount = 1): boolean {
    this.decay(nowMs);
    this.value += amount;
    return this.value > this.limit;
  }

  current(nowMs: number): number {
    this.decay(nowMs);
    return this.value;
  }

  private decay(nowMs: number): void {
    const dt = Math.max(0, nowMs - this.last) / 1000;
    this.last = nowMs;
    this.value = Math.max(0, this.value - dt * this.decayPerSec);
  }
}
