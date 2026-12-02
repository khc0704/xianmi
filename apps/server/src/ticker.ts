// Fixed-rate tick scheduler with drift correction. Owner: backend engineer.
//
// Tick k is due at epoch + k * period on the monotonic clock, so the server clock sent to clients
// (`nowMs()`) and the tick numbers in snapshots describe the same timeline: tick k <-> k * period ms.
// A late wake-up runs the overdue ticks back to back (bounded); a longer stall skips the backlog
// and shifts the epoch so the mapping stays true (clients re-sync through ping/pong).

export interface TickerOptions {
  periodMs: number;
  /** Called once per tick with the tick's lateness (ms) relative to its schedule. */
  onTick: (lateMs: number) => void;
  /** Most ticks run back to back after a stall before the backlog is dropped. */
  maxCatchUp?: number;
  onOverrun?: (skippedTicks: number) => void;
  now?: () => number;
}

export class FixedTicker {
  private epoch = 0;
  /** Ticks run so far (the next tick to run is `count + 1`, due at epoch + (count + 1) * period). */
  private count = 0;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private running = false;
  private readonly now: () => number;

  constructor(private readonly opts: TickerOptions) {
    this.now = opts.now ?? (() => performance.now());
  }

  /** Server clock (ms) on the tick timeline. */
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
        // Too far behind: drop the backlog instead of spiralling, and keep tick <-> time aligned.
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
