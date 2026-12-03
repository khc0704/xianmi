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
  readonly tickMs = new SampleWindow();
  readonly tickLateMs = new SampleWindow();
  readonly simMs = new SampleWindow();
  readonly netMs = new SampleWindow();
  readonly rttMs = new SampleWindow(4096);
  readonly gcMs = new SampleWindow(4096);
  private windowStart: number;
  private windowBase: Record<string, number> = {};
  private windowCpu = process.cpuUsage();

  constructor(private readonly now: () => number = () => performance.now()) {
    this.windowStart = now();
  }

  get clock(): () => number {
    return this.now;
  }

  resetWindow(): void {
    this.tickMs.reset();
    this.tickLateMs.reset();
    this.simMs.reset();
    this.netMs.reset();
    this.rttMs.reset();
    this.gcMs.reset();
    this.windowStart = this.now();
    this.windowBase = this.counters.snapshot();
    this.windowCpu = process.cpuUsage();
  }

  gcSummary(seconds: number): { count: number; totalMs: number; maxMs: number; sharePercent: number } {
    const s = this.gcMs.summary();
    const totalMs = s.mean * s.count;
    return { count: s.count, totalMs, maxMs: s.max, sharePercent: seconds > 0 ? (totalMs / (seconds * 1000)) * 100 : 0 };
  }

  window(): { seconds: number; cpuPercent: number; counters: Record<string, number> } {
    const all = this.counters.snapshot();
    const out: Record<string, number> = {};
    for (const [k, v] of Object.entries(all)) out[k] = v - (this.windowBase[k] ?? 0);
    const seconds = (this.now() - this.windowStart) / 1000;
    const cpu = process.cpuUsage(this.windowCpu);
    const cpuPercent = seconds > 0 ? ((cpu.user + cpu.system) / 1e6 / seconds) * 100 : 0;
    return { seconds, cpuPercent, counters: out };
  }
}
