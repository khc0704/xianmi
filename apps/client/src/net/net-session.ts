import type { MovementInput, MovementState } from '@xianmi/shared';
import { wireMovementInput } from '@xianmi/shared/protocol';
import { RemoteEntities, type RemoteView } from './interpolation';
import { NetClient, type NetClientOptions } from './net-client';
import { Prediction } from './prediction';

export interface NetSessionOptions extends NetClientOptions {
  interpolationDelayMs?: number;
  maxInterpolationDelayMs?: number;
  snapDistance?: number;
  correctionHalfLifeMs?: number;
}

export interface CorrectionStats {
  count: number;
  last: number;
  max: number;
}

export class NetSession {
  readonly client: NetClient;
  readonly remotes = new RemoteEntities();
  readonly renderOffset = { x: 0, z: 0, altitude: 0 };
  readonly corrections: CorrectionStats = { count: 0, last: 0, max: 0 };
  selfId: string | undefined;
  lastSnapshotTick = -1;

  private prediction: Prediction | undefined;
  private seq = 0;
  private previousState: MovementState | undefined;
  private lastReturned: MovementState | undefined;
  private readonly interpolationDelayMs: number;
  private readonly maxInterpolationDelayMs: number;
  private readonly snapDistance: number;
  private readonly correctionHalfLifeMs: number;

  constructor(opts: NetSessionOptions) {
    this.client = new NetClient(opts);
    this.interpolationDelayMs = opts.interpolationDelayMs ?? 100;
    this.maxInterpolationDelayMs = opts.maxInterpolationDelayMs ?? 250;
    this.snapDistance = opts.snapDistance ?? 4;
    this.correctionHalfLifeMs = opts.correctionHalfLifeMs ?? 80;

    this.client.on('welcome', (w) => {
      this.selfId = w.id;
      this.prediction = new Prediction(w.state);
      this.previousState = w.state;
      this.lastReturned = undefined;
      this.remotes.clear();
      this.clearOffset();
    });
    this.client.on('snapshot', (s) => {
      this.lastSnapshotTick = s.tick;
      const r = this.prediction?.reconcile(s.ack, s.you);
      if (r && r.distance > 0) {
        this.corrections.count++;
        this.corrections.last = r.distance;
        this.corrections.max = Math.max(this.corrections.max, r.distance);
      }
      this.remotes.snapshot(s.tick, s.ents);
    });
    this.client.on('enter', (m) => this.remotes.enter(m.tick, m.ents));
    this.client.on('leave', (m) => this.remotes.leave(m.tick, m.hs));
  }

  get online(): boolean {
    return this.client.online && this.prediction !== undefined;
  }

  get predicted(): MovementState | undefined {
    return this.prediction?.state;
  }

  get previous(): MovementState | undefined {
    return this.previousState;
  }

  connect(): void {
    this.client.connect();
  }

  close(): void {
    this.client.close();
  }

  tick(input: MovementInput): MovementState | undefined {
    const p = this.prediction;
    if (!p || !this.client.online) return undefined;
    const wire = wireMovementInput(input);
    const before = p.state;
    if (this.lastReturned) this.absorbCorrection(this.lastReturned, before);
    this.previousState = before;
    const seq = this.seq++;
    this.client.sendInput(seq, input);
    this.lastReturned = p.apply(seq, wire);
    return this.lastReturned;
  }

  update(frameDtSec: number): void {
    const k = 0.5 ** ((frameDtSec * 1000) / this.correctionHalfLifeMs);
    this.renderOffset.x *= k;
    this.renderOffset.z *= k;
    this.renderOffset.altitude *= k;
  }

  interpolationDelay(): number {
    const c = this.client;
    const snapshotIntervalMs = 1000 / (c.welcome?.snapshotRate ?? 15);
    const wanted = Math.max(this.interpolationDelayMs, snapshotIntervalMs + 2 * c.clock.jitterMs);
    return Math.min(wanted, this.maxInterpolationDelayMs);
  }

  renderTick(clientNowMs?: number): number {
    const c = this.client;
    const newestDataMs = c.serverTimeMs(clientNowMs) - c.clock.rttMs / 2;
    return (newestDataMs - this.interpolationDelay()) / c.tickMs;
  }

  remoteViews(clientNowMs?: number): RemoteView[] {
    return this.remotes.sample(this.renderTick(clientNowMs));
  }

  private absorbCorrection(shown: MovementState, corrected: MovementState): void {
    const dx = shown.x - corrected.x;
    const dz = shown.z - corrected.z;
    const da = shown.altitude - corrected.altitude;
    if (dx === 0 && dz === 0 && da === 0) return;
    if (Math.hypot(dx, dz, da) > this.snapDistance) {
      this.clearOffset();
      return;
    }
    this.renderOffset.x += dx;
    this.renderOffset.z += dz;
    this.renderOffset.altitude += da;
  }

  private clearOffset(): void {
    this.renderOffset.x = 0;
    this.renderOffset.z = 0;
    this.renderOffset.altitude = 0;
  }
}
