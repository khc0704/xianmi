export interface ClockSyncOptions {
  window: number;
  snapThresholdMs: number;
  slewRate: number;
}

const DEFAULTS: ClockSyncOptions = { window: 16, snapThresholdMs: 250, slewRate: 0.01 };

interface Sample {
  rtt: number;
  offset: number;
}

export class ClockSync {
  private readonly opts: ClockSyncOptions;
  private samples: Sample[] = [];
  private target = 0;
  private applied: number | undefined;
  private lastSlewAt = 0;
  rttMs = 0;
  jitterMs = 0;

  constructor(opts: Partial<ClockSyncOptions> = {}) {
    this.opts = { ...DEFAULTS, ...opts };
  }

  get synced(): boolean {
    return this.applied !== undefined;
  }

  get sampleCount(): number {
    return this.samples.length;
  }

  reset(): void {
    this.samples = [];
    this.applied = undefined;
    this.rttMs = 0;
    this.jitterMs = 0;
  }

  addSample(clientSendMs: number, serverMs: number, clientRecvMs: number): void {
    const rtt = Math.max(0, clientRecvMs - clientSendMs);
    const offset = serverMs + rtt / 2 - clientRecvMs;
    this.samples.push({ rtt, offset });
    if (this.samples.length > this.opts.window) this.samples.shift();

    if (this.samples.length === 1) {
      this.rttMs = rtt;
      this.jitterMs = rtt / 4;
    } else {
      this.jitterMs += (Math.abs(rtt - this.rttMs) - this.jitterMs) / 4;
      this.rttMs += (rtt - this.rttMs) / 8;
    }

    let best = this.samples[0]!;
    for (const s of this.samples) if (s.rtt < best.rtt) best = s;
    this.target = best.offset;
    this.slew(clientRecvMs);
    if (this.applied === undefined || Math.abs(this.target - this.applied) > this.opts.snapThresholdMs) {
      this.applied = this.target;
    }
  }

  offsetMs(clientNowMs: number): number {
    this.slew(clientNowMs);
    return this.applied ?? 0;
  }

  serverNow(clientNowMs: number): number {
    return clientNowMs + this.offsetMs(clientNowMs);
  }

  private slew(nowMs: number): void {
    const elapsed = Math.max(0, nowMs - this.lastSlewAt);
    this.lastSlewAt = nowMs;
    if (this.applied === undefined) return;
    const maxStep = elapsed * this.opts.slewRate;
    const diff = this.target - this.applied;
    this.applied += Math.max(-maxStep, Math.min(maxStep, diff));
  }
}
