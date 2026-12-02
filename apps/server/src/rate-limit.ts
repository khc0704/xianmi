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
