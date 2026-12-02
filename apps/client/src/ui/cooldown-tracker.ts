const RESTART_EPSILON = 0.05;

export class CooldownTracker {
  private total = 0;
  remaining = 0;

  update(raw: number | undefined): number {
    const remaining = raw !== undefined && Number.isFinite(raw) && raw > 0 ? raw : 0;
    if (remaining > this.remaining + RESTART_EPSILON) this.total = remaining;
    this.remaining = remaining;
    return remaining > 0 && this.total > 0 ? Math.min(1, remaining / this.total) : 0;
  }
}
