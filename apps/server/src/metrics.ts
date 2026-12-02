// In-process metrics: counters and a bounded sample window for percentiles. No dependencies.

export class SampleWindow {
  private readonly buf: Float64Array;
  private n = 0;
  private head = 0;

  constructor(capacity = 1 << 16) {
    this.buf = new Float64Array(capacity);
  }

  add(v: number): void {
    this.buf[this.head] = v;
    this.head = (this.head + 1) % this.buf.length;
    if (this.n < this.buf.length) this.n++;
  }

  reset(): void {
    this.n = 0;
    this.head = 0;
  }

  get count(): number {
    return this.n;
  }

  summary(): { count: number; mean: number; p50: number; p90: number; p99: number; max: number } {
    if (this.n === 0) return { count: 0, mean: 0, p50: 0, p90: 0, p99: 0, max: 0 };
    const s = this.buf.slice(0, this.n).sort();
    let sum = 0;
    for (const v of s) sum += v;
    const at = (p: number) => s[Math.min(s.length - 1, Math.floor(p * s.length))]!;
    return { count: this.n, mean: sum / this.n, p50: at(0.5), p90: at(0.9), p99: at(0.99), max: s[s.length - 1]! };
  }
}

/** Named monotonic counters. */
export class Counters {
  private readonly values = new Map<string, number>();

  inc(name: string, by = 1): void {
    this.values.set(name, (this.values.get(name) ?? 0) + by);
  }

  get(name: string): number {
    return this.values.get(name) ?? 0;
  }

  snapshot(): Record<string, number> {
    return Object.fromEntries([...this.values.entries()].sort(([a], [b]) => (a < b ? -1 : 1)));
  }
}

export class Metrics {
  readonly counters = new Counters();
  /** Wall time of one world tick (all lines), ms. */
  readonly tickMs = new SampleWindow();
  /** How late a tick started relative to its schedule, ms (event-loop pressure). */
  readonly tickLateMs = new SampleWindow();
  /** Start of the current measurement window (performance.now ms) and counter values at that point. */
  private windowStart: number;
  private windowBase: Record<string, number> = {};

  constructor(private readonly now: () => number = () => performance.now()) {
    this.windowStart = now();
  }

  /** Start a fresh measurement window (e.g. after load-test warm-up). */
  resetWindow(): void {
    this.tickMs.reset();
    this.tickLateMs.reset();
    this.windowStart = this.now();
    this.windowBase = this.counters.snapshot();
  }

  /** Counters accumulated since the last `resetWindow`, plus the window length. */
  window(): { seconds: number; counters: Record<string, number> } {
    const all = this.counters.snapshot();
    const out: Record<string, number> = {};
    for (const [k, v] of Object.entries(all)) out[k] = v - (this.windowBase[k] ?? 0);
    return { seconds: (this.now() - this.windowStart) / 1000, counters: out };
  }
}
