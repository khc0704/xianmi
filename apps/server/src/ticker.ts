export interface TickerOptions {
  periodMs: number;
  onTick: (lateMs: number) => void;
  maxCatchUp?: number;
  onOverrun?: (skippedTicks: number) => void;
  now?: () => number;
}

export class FixedTicker {
  private epoch = 0;
  private count = 0;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private running = false;
  private readonly now: () => number;

  constructor(private readonly opts: TickerOptions) {
    this.now = opts.now ?? (() => performance.now());
  }

  nowMs(): number {
    return this.now() - this.epoch;
  }

  start(): void {
    if (this.running) return;
    this.running = true;
    this.epoch = this.now() - this.count * this.opts.periodMs;
    this.schedule();
  }

  stop(): void {
    this.running = false;
    if (this.timer !== undefined) clearTimeout(this.timer);
    this.timer = undefined;
  }

  private schedule(): void {
    if (!this.running) return;
    const due = this.epoch + (this.count + 1) * this.opts.periodMs;
    this.timer = setTimeout(() => this.run(), Math.max(0, due - this.now()));
  }

  private run(): void {
    this.timer = undefined;
    const period = this.opts.periodMs;
    const maxCatchUp = this.opts.maxCatchUp ?? 5;
    let ran = 0;
    while (this.running) {
      const due = this.epoch + (this.count + 1) * period;
      const late = this.now() - due;
      if (late < 0) break;
      if (ran >= maxCatchUp) {
        const skipped = Math.floor(late / period) + 1;
        this.epoch += skipped * period;
        this.opts.onOverrun?.(skipped);
        break;
      }
      this.count++;
      ran++;
      this.opts.onTick(late);
    }
    this.schedule();
  }
}
