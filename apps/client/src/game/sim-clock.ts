export class FixedStepClock {
  private acc = 0;

  constructor(
    readonly step: number,
    readonly maxFrameDt = 0.25,
    readonly maxTicksPerFrame = 5,
  ) {}

  advance(frameDt: number): number {
    const dt = Number.isFinite(frameDt) && frameDt > 0 ? Math.min(frameDt, this.maxFrameDt) : 0;
    this.acc += dt;
    let ticks = 0;
    while (this.acc >= this.step && ticks < this.maxTicksPerFrame) {
      this.acc -= this.step;
      ticks++;
    }
    if (this.acc >= this.step) this.acc %= this.step;
    return ticks;
  }

  get alpha(): number {
    return this.acc / this.step;
  }

  reset(): void {
    this.acc = 0;
  }
}

export class EdgeLatch {
  private count = 0;

  constructor(private readonly max = 2) {}

  press(): void {
    this.count = Math.min(this.count + 1, this.max);
  }

  consume(): boolean {
    if (this.count === 0) return false;
    this.count--;
    return true;
  }

  get pending(): number {
    return this.count;
  }
}
