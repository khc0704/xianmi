import {
  ENTITY_STATS,
  areHostile,
  createCombatWorld,
  type CombatEntityView,
  type CombatEvent,
  type CombatWorld,
  type EntityId,
  type MovementState,
} from '@xianmi/shared';
import {
  combatFieldsAt,
  cooldownSecondsAt,
  fromNetEvent,
  quantizeView,
  wireMovementInput,
  type ClientInput,
  type Cooldowns,
  type CombatView,
  type SnapshotMsg,
  type WelcomeMsg,
} from '@xianmi/shared/protocol';
import { EventQueue, primaryActor } from './events';
import { RemoteEntities, type RemoteView } from './interpolation';
import { NetClient, type NetClientOptions } from './net-client';
import { Prediction, type Constrain } from './prediction';
import { installedProbe, type NetProbe } from './probe';

export interface NetSessionOptions extends NetClientOptions {
  interpolationDelayMs?: number;
  maxInterpolationDelayMs?: number;
  snapDistance?: number;
  correctionHalfLifeMs?: number;
  constrain?: Constrain;
}

export interface CorrectionStats {
  count: number;
  last: number;
  max: number;
}

export interface NetFrame {
  tick: number;
  selfTick: number;
  renderTick: number;
  self: CombatEntityView;
  autoplay: boolean;
  remotes: readonly RemoteView[];
  views: readonly CombatEntityView[];
  events: readonly CombatEvent[];
}

interface SelfAuthority {
  tick: number;
  combat: CombatView;
  cooldowns: Cooldowns;
}

const CORRECTION_EPSILON = 1e-6;
const RENDER_TICK_SNAP = 5;
const RENDER_TICK_SLEW = 0.1;
const RENDER_TICK_MAX_SLEW = 0.25;
const CULTIVATOR_HP = ENTITY_STATS.cultivator.maxHp;

export class NetSession {
  readonly client: NetClient;
  readonly remotes = new RemoteEntities();
  readonly renderOffset = { x: 0, z: 0, altitude: 0 };
  readonly corrections: CorrectionStats = { count: 0, last: 0, max: 0 };
  selfId: EntityId | undefined;
  selfHandle = 0;
  lastSnapshotTick = -1;
  frameTick = 0;

  private prediction: Prediction | undefined;
  private authority: SelfAuthority | undefined;
  private welcome: WelcomeMsg | undefined;
  private hostilityWorld: CombatWorld = createCombatWorld({ seed: 0, idPrefix: 'view' });
  private seq = 0;
  private remoteTick: number | undefined;
  private lastShown: MovementState | undefined;
  private selfView: CombatEntityView | undefined;
  private readonly autoplayTrack = new RemoteEntities();
  private autoplayOn = false;
  private readonly queued = new EventQueue();
  private readonly immediate: CombatEvent[] = [];
  private readonly interpolationDelayMs: number;
  private readonly maxInterpolationDelayMs: number;
  private readonly snapDistance: number;
  private readonly correctionHalfLifeMs: number;
  private readonly probe: NetProbe | undefined = installedProbe();

  constructor(private readonly opts: NetSessionOptions) {
    this.client = new NetClient(opts);
    this.interpolationDelayMs = opts.interpolationDelayMs ?? 100;
    this.maxInterpolationDelayMs = opts.maxInterpolationDelayMs ?? 250;
    this.snapDistance = opts.snapDistance ?? 4;
    this.correctionHalfLifeMs = opts.correctionHalfLifeMs ?? 80;
    this.remotes.hostility = (v) => (this.selfView ? areHostile(this.hostilityWorld, this.selfView, v) : v.team === 'enemy');

    this.client.on('welcome', (w) => this.onWelcome(w));
    this.client.on('snapshot', (s) => this.onSnapshot(s));
  }

  get online(): boolean {
    return this.client.online && this.prediction !== undefined;
  }

  get predicted(): MovementState | undefined {
    return this.prediction?.state;
  }

  get autoplay(): boolean {
    return this.autoplayOn;
  }

  setAutoplay(on: boolean): boolean {
    return this.client.sendAutoplay(on);
  }

  get pendingEvents(): number {
    return this.queued.length + this.immediate.length;
  }

  connect(): void {
    this.client.connect();
  }

  close(): void {
    this.client.close();
  }

  tick(input: ClientInput): NetFrame | undefined {
    const p = this.prediction;
    if (!p || !this.client.online) return undefined;
    const renderTick = this.advanceRenderTick();
    if (this.autoplayOn) {
      this.clearOffset();
    } else {
      this.decayOffset();
      if (this.lastShown) this.absorbCorrection(this.lastShown, p.state);
    }

    const seq = this.seq++;
    this.client.sendInput(seq, { ...input, viewTick: Math.max(0, Math.floor(renderTick)) });
    const state = p.apply(seq, wireMovementInput(input.move));
    this.frameTick++;

    const self = (this.autoplayOn && this.autoplaySelf(renderTick)) || this.buildSelf(state, p.predictedTick);
    this.lastShown = this.autoplayOn ? self.movement : state;
    this.selfView = self;
    const remotes = this.remotes.sample(renderTick);
    const events = this.queued.release(renderTick, []);
    if (this.immediate.length > 0) {
      events.push(...this.immediate.splice(0));
      events.sort((a, b) => a.tick - b.tick);
    }
    const frame: NetFrame = {
      tick: this.frameTick,
      selfTick: p.predictedTick,
      renderTick,
      self,
      autoplay: this.autoplayOn,
      remotes,
      views: [self, ...remotes],
      events,
    };
    this.probe?.frame(frame);
    return frame;
  }

  interpolationDelay(): number {
    const c = this.client;
    const snapshotIntervalMs = 1000 / (c.welcome?.snapshotRate ?? 15);
    const wanted = Math.max(this.interpolationDelayMs, snapshotIntervalMs + 2 * c.clock.jitterMs);
    return Math.min(wanted, this.maxInterpolationDelayMs);
  }

  renderTickTarget(clientNowMs?: number): number {
    const c = this.client;
    const newestDataMs = c.serverTimeMs(clientNowMs) - c.clock.rttMs / 2;
    return (newestDataMs - this.interpolationDelay()) / c.tickMs;
  }

  private advanceRenderTick(): number {
    const target = this.renderTickTarget();
    const prev = this.remoteTick;
    if (prev === undefined || Math.abs(target - (prev + 1)) > RENDER_TICK_SNAP) {
      this.remoteTick = target;
    } else {
      const slew = Math.max(-RENDER_TICK_MAX_SLEW, Math.min(RENDER_TICK_MAX_SLEW, (target - (prev + 1)) * RENDER_TICK_SLEW));
      this.remoteTick = prev + 1 + slew;
    }
    return this.remoteTick;
  }

  private onWelcome(w: WelcomeMsg): void {
    this.welcome = w;
    this.selfId = w.id;
    this.selfHandle = w.h;
    this.prediction = new Prediction(w.state, w.tick, this.opts.constrain ? { constrain: this.opts.constrain } : {});
    this.authority = undefined;
    this.selfView = undefined;
    this.lastShown = undefined;
    this.remoteTick = undefined;
    this.lastSnapshotTick = -1;
    this.remotes.clear();
    this.remotes.ticksPerSnapshot = Math.max(1, Math.round(w.tickRate / w.snapshotRate));
    this.autoplayTrack.clear();
    this.autoplayOn = false;
    this.queued.clear();
    this.immediate.length = 0;
    this.hostilityWorld = createCombatWorld({ seed: 0, idPrefix: 'view', ...(w.pvp ? { pvp: { mode: w.pvp } } : {}) });
    this.clearOffset();
  }

  private onSnapshot(s: SnapshotMsg): void {
    const p = this.prediction;
    if (!p || s.tick <= this.lastSnapshotTick) return;
    this.lastSnapshotTick = s.tick;
    if (s.lv) this.remotes.leave(s.tick, s.lv);
    if (s.en) this.remotes.enter(s.tick, s.en);
    const selfId = this.selfId!;
    const idOf = (h: number): EntityId => (h === this.selfHandle ? selfId : (this.remotes.idOf(h) ?? ''));
    const auto = this.trackAutoplay(s, selfId);
    for (const ne of s.ev) {
      if (ne.type === 'spawn' && ne.h !== this.selfHandle) this.remotes.respawned(ne.h, ne.tick);
      if (ne.type === 'hit' && ne.target === this.selfHandle) {
        p.noteKnockback({ tick: ne.tick, dirX: ne.dirX, dirZ: ne.dirZ, distance: ne.knockback });
      }
      const e = fromNetEvent(ne, idOf);
      if (primaryActor(e) === selfId && !auto) this.immediate.push(e);
      else this.queued.push(e, this.immediate);
    }

    this.authority = { tick: s.tick, combat: s.you.combat, cooldowns: s.you.cooldowns };
    const r = p.reconcile({ tick: s.tick, ack: s.ack, state: s.you.state, combat: s.you.combat });
    if (r && r.distance > CORRECTION_EPSILON) {
      this.corrections.count++;
      this.corrections.last = r.distance;
      this.corrections.max = Math.max(this.corrections.max, r.distance);
    }
    this.remotes.snapshot(s.tick, s.ents, s.cs, s.rt);
  }

  private trackAutoplay(s: SnapshotMsg, selfId: EntityId): boolean {
    const auto = s.you.auto === true;
    if (auto) {
      const view = quantizeView(this.selfHandle, s.you.state);
      if (this.autoplayOn) {
        this.autoplayTrack.snapshot(s.tick, [view], [s.you.combat]);
      } else {
        const faction = this.welcome?.faction;
        this.autoplayTrack.enter(s.tick, [
          { id: selfId, kind: 'cultivator', team: 'player', name: '', ...(faction !== undefined ? { faction } : {}), view, combat: s.you.combat },
        ]);
      }
    } else if (this.autoplayOn) {
      this.autoplayTrack.clear();
    }
    this.autoplayOn = auto;
    return auto;
  }

  private autoplaySelf(renderTick: number): CombatEntityView | undefined {
    const v = this.autoplayTrack.sample(renderTick)[0];
    const a = this.authority;
    if (!v || !a) return undefined;
    const { handle: _h, name: _n, hostile: _x, ...view } = v;
    return { ...view, cooldowns: cooldownSecondsAt(a.cooldowns, renderTick - a.tick) };
  }

  private buildSelf(state: MovementState, tick: number): CombatEntityView {
    const a = this.authority;
    const o = this.renderOffset;
    const shown = o.x === 0 && o.z === 0 && o.altitude === 0 ? state : { ...state, x: state.x + o.x, z: state.z + o.z, altitude: state.altitude + o.altitude };
    const faction = this.welcome?.faction;
    const base = {
      id: this.selfId!,
      team: 'player' as const,
      kind: 'cultivator' as const,
      ...(faction !== undefined ? { faction } : {}),
      movement: shown,
    };
    if (!a) {
      return { ...base, hp: CULTIVATOR_HP, maxHp: CULTIVATOR_HP, action: 'idle', actionTime: 0, thunderMarks: 0, invulnerable: false };
    }
    return { ...base, ...combatFieldsAt(a.combat, tick), cooldowns: cooldownSecondsAt(a.cooldowns, tick - a.tick) };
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

  private decayOffset(): void {
    const k = 0.5 ** (this.client.tickMs / this.correctionHalfLifeMs);
    const o = this.renderOffset;
    o.x = Math.abs(o.x * k) < CORRECTION_EPSILON ? 0 : o.x * k;
    o.z = Math.abs(o.z * k) < CORRECTION_EPSILON ? 0 : o.z * k;
    o.altitude = Math.abs(o.altitude * k) < CORRECTION_EPSILON ? 0 : o.altitude * k;
  }

  private clearOffset(): void {
    this.renderOffset.x = 0;
    this.renderOffset.z = 0;
    this.renderOffset.altitude = 0;
  }
}
