import type { CombatEvent, EntityId, HitWeight } from '@xianmi/shared';

export type ScreenFlashKind = 'thunder' | 'burst' | 'hurt';

interface FeelRow {
  hitstop: number;
  shake: number;
  shakeDuration: number;
  flash: number;
  globalFreeze: number;
}

export const HIT_FEEL = {
  weights: {
    light: { hitstop: 0.06, shake: 0.15, shakeDuration: 0.18, flash: 0.08, globalFreeze: 0 },
    medium: { hitstop: 0.09, shake: 0.25, shakeDuration: 0.24, flash: 0.1, globalFreeze: 0 },
    heavy: { hitstop: 0.12, shake: 0.45, shakeDuration: 0.32, flash: 0.12, globalFreeze: 0.04 },
    burst: { hitstop: 0.16, shake: 0.6, shakeDuration: 0.42, flash: 0.14, globalFreeze: 0.06 },
  } satisfies Record<HitWeight, FeelRow>,
  playerHurt: { hitstop: 0.07, shake: 0.3, shakeDuration: 0.25, flash: 0.1, globalFreeze: 0 },
  poiseBreak: { hitstop: 0.14, shake: 0.4, shakeDuration: 0.35, flash: 0.12, globalFreeze: 0.04 },
  attackerShare: 1,
  maxLag: 0.3,
  catchUp: { maxExtraRate: 1.5, tau: 0.05 },
  screenFlash: {
    thunder: { color: '#e0a526', alpha: 0.16, duration: 0.18, vignette: false },
    burst: { color: '#e0a526', alpha: 0.24, duration: 0.24, vignette: false },
    hurt: { color: '#c0392b', alpha: 0.3, duration: 0.35, vignette: true },
  } satisfies Record<ScreenFlashKind, ScreenFlashSpec>,
  reducedMotionFlashScale: 0.3,
} as const;

export interface ScreenFlashSpec {
  color: string;
  alpha: number;
  duration: number;
  vignette: boolean;
}

export interface HitFeelEffects {
  shake(intensity: number, durationSec: number): void;
  screenFlash(spec: ScreenFlashSpec): void;
}

export class HitstopTrack {
  lag = 0;
  visualDt = 0;
  impactAt = Number.NEGATIVE_INFINITY;
  private flashDuration = 0;
  private freezeLeft = 0;
  private pendingAt = Number.POSITIVE_INFINITY;
  private pendingDuration = 0;
  private pendingFlash = 0;

  schedule(at: number, duration: number, flash = 0): void {
    if (!(duration > 0) && !(flash > 0)) return;
    if (this.pendingAt === Number.POSITIVE_INFINITY) {
      this.pendingAt = at;
      this.pendingDuration = Math.max(0, duration);
      this.pendingFlash = Math.max(0, flash);
    } else {
      this.pendingAt = Math.min(this.pendingAt, at);
      this.pendingDuration = Math.max(this.pendingDuration, duration);
      this.pendingFlash = Math.max(this.pendingFlash, flash);
    }
  }

  get frozen(): boolean {
    return this.freezeLeft > 0;
  }

  get pending(): boolean {
    return this.pendingAt !== Number.POSITIVE_INFINITY;
  }

  flash(realNow: number): number {
    if (!(this.flashDuration > 0)) return 0;
    const k = 1 - (realNow - this.impactAt) / this.flashDuration;
    return k > 0 ? Math.min(1, k) : 0;
  }

  advance(now: number, dt: number, realNow: number): number {
    const cfg = HIT_FEEL;
    const lag0 = this.lag;
    let lag = lag0;
    let budget = dt > 0 && Number.isFinite(dt) ? dt : 0;
    let v = now - budget - lag;
    for (let guard = 0; budget > 1e-9 && guard < 16; guard++) {
      if (this.freezeLeft > 0) {
        const room = Math.max(0, cfg.maxLag - lag);
        const use = Math.min(budget, this.freezeLeft, room);
        this.freezeLeft -= use;
        lag += use;
        budget -= use;
        if (lag >= cfg.maxLag - 1e-9) this.freezeLeft = 0;
        continue;
      }
      if (v >= this.pendingAt) {
        this.freezeLeft = lag >= cfg.maxLag - 1e-9 ? 0 : this.pendingDuration;
        this.flashDuration = this.pendingFlash;
        this.impactAt = realNow - budget;
        this.pendingAt = Number.POSITIVE_INFINITY;
        this.pendingDuration = 0;
        this.pendingFlash = 0;
        continue;
      }
      const drained =
        lag > 0
          ? lag -
            Math.max(
              lag - budget * cfg.catchUp.maxExtraRate,
              lag * Math.exp(-budget / cfg.catchUp.tau),
            )
          : 0;
      const advanceV = budget + drained;
      if (v + advanceV >= this.pendingAt) {
        const f = advanceV > 0 ? (this.pendingAt - v) / advanceV : 0;
        lag -= drained * f;
        budget -= budget * f;
        v = this.pendingAt;
        continue;
      }
      lag -= drained;
      v += advanceV;
      budget = 0;
    }
    if (lag < 1e-5) lag = 0;
    this.lag = lag;
    this.visualDt = (dt > 0 && Number.isFinite(dt) ? dt : 0) - (lag - lag0);
    return now - lag;
  }
}

interface QueuedEffect {
  at: number;
  fire: () => void;
}

export class HitFeel {
  private readonly tracks = new Map<EntityId, HitstopTrack>();
  private readonly queue: QueuedEffect[] = [];
  private globalFreezeLeft = 0;

  constructor(
    private readonly fx: HitFeelEffects,
    private readonly opts: { reducedMotion: boolean } = { reducedMotion: false },
  ) {}

  track(id: EntityId): HitstopTrack {
    let t = this.tracks.get(id);
    if (!t) {
      t = new HitstopTrack();
      this.tracks.set(id, t);
    }
    return t;
  }

  forget(id: EntityId): void {
    this.tracks.delete(id);
  }

  get timeScale(): number {
    return this.globalFreezeLeft > 0 ? 0 : 1;
  }

  onTick(events: readonly CombatEvent[], tickTime: number, playerId: EntityId | undefined): void {
    let shake = 0;
    let shakeDuration = 0;
    let globalFreeze = 0;
    let flash: ScreenFlashKind | undefined;
    const attackerFreeze = new Map<EntityId, number>();
    const rank: Record<ScreenFlashKind, number> = { thunder: 1, burst: 2, hurt: 3 };
    const wantFlash = (k: ScreenFlashKind) => {
      if (!flash || rank[k] > rank[flash]) flash = k;
    };
    const apply = (
      row: FeelRow,
      target: EntityId,
      attacker: EntityId | undefined,
      involvesPlayer: boolean,
    ) => {
      this.track(target).schedule(tickTime, row.hitstop, row.flash);
      if (attacker !== undefined) {
        const d = row.hitstop * HIT_FEEL.attackerShare;
        attackerFreeze.set(attacker, Math.max(attackerFreeze.get(attacker) ?? 0, d));
      }
      if (involvesPlayer) {
        shake = Math.max(shake, row.shake);
        shakeDuration = Math.max(shakeDuration, row.shakeDuration);
      }
      globalFreeze = Math.max(globalFreeze, row.globalFreeze);
    };

    for (const e of events) {
      switch (e.type) {
        case 'hit': {
          const playerHurt = playerId !== undefined && e.target === playerId;
          const playerHit = playerId !== undefined && e.attacker === playerId;
          const row = playerHurt ? HIT_FEEL.playerHurt : HIT_FEEL.weights[e.weight];
          apply(row, e.target, e.attacker, playerHurt || playerHit);
          if (playerHurt) wantFlash('hurt');
          else if (e.element === 'thunder' && (e.weight === 'heavy' || e.weight === 'burst')) {
            wantFlash(e.weight === 'burst' ? 'burst' : 'thunder');
          }
          break;
        }
        case 'thunderBurst':
          apply(HIT_FEEL.weights.burst, e.target, e.attacker, true);
          wantFlash('burst');
          break;
        case 'poiseBreak':
          apply(HIT_FEEL.poiseBreak, e.target, undefined, true);
          break;
        default:
          break;
      }
    }

    for (const [id, d] of attackerFreeze) this.track(id).schedule(tickTime, d, 0);
    if (shake > 0) {
      this.queue.push({ at: tickTime, fire: () => this.fx.shake(shake, shakeDuration) });
    }
    if (flash) {
      const spec = HIT_FEEL.screenFlash[flash];
      const scale = this.opts.reducedMotion ? HIT_FEEL.reducedMotionFlashScale : 1;
      this.queue.push({
        at: tickTime,
        fire: () => this.fx.screenFlash({ ...spec, alpha: spec.alpha * scale }),
      });
    }
    if (globalFreeze > 0) {
      this.queue.push({
        at: tickTime,
        fire: () => {
          this.globalFreezeLeft = Math.max(this.globalFreezeLeft, globalFreeze);
        },
      });
    }
  }

  advance(now: number, dt: number, realNow: number): void {
    this.globalFreezeLeft = Math.max(0, this.globalFreezeLeft - (dt > 0 ? dt : 0));
    for (const t of this.tracks.values()) t.advance(now, dt, realNow);
    for (let i = 0; i < this.queue.length;) {
      const q = this.queue[i]!;
      if (q.at <= now) {
        this.queue.splice(i, 1);
        q.fire();
      } else i++;
    }
  }

  visualTime(id: EntityId, now: number): number {
    return now - (this.tracks.get(id)?.lag ?? 0);
  }

  visualDt(id: EntityId, dt: number): number {
    const t = this.tracks.get(id);
    return t ? t.visualDt : dt;
  }

  flash(id: EntityId, realNow: number): number {
    return this.tracks.get(id)?.flash(realNow) ?? 0;
  }

  clear(): void {
    this.tracks.clear();
    this.queue.length = 0;
    this.globalFreezeLeft = 0;
  }
}
