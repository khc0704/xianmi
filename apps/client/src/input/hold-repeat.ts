export const ATTACK_REPEAT = {
  initialDelay: 0.22,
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

  reset(): void {
    this.holders = 0;
    this.nextAt = Infinity;
  }

  take(now: number): number {
    let n = this.pending;
    this.pending = 0;
    if (this.holders > 0 && Number.isFinite(this.nextAt)) {
      let repeats = 0;
      while (now >= this.nextAt && repeats < 2) {
        repeats++;
        this.nextAt += this.interval;
      }
      if (now >= this.nextAt) this.nextAt = now + this.interval;
      n += repeats;
    }
    return n;
  }
}
