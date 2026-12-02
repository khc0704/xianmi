// Entity presentation: one visual per combat entity, driven by sampled snapshot history.
// Owner: gameplay engineer. Consumes render/ contracts (createEnemyVisual, createCultivator,
// CombatAnimState); never feeds anything back into the sim (D-015).
import { Vector3, type Scene } from 'three/webgpu';
import {
  MOVEMENT_DT,
  maxPlanarSpeed,
  type CombatEntityView,
  type CombatEvent,
  type EntityId,
  type EntityKind,
  type SkillId,
  type Team,
} from '@xianmi/shared';
import type { CharacterVisual } from '../render/characters';
import { createCultivator } from '../render/characters';
import type { CombatAnimState } from '../render/combat-anim';
import { createEnemyVisual } from '../render/enemies';
import { EntityHistory, type SampledEntity } from './entity-history';
import type { HitFeel } from './hitfeel';

/** How long a dead entity's visual stays (death animation / ink-smoke handled by render). */
export const DEATH_LINGER = 1.4;
/** An entity that vanishes from the world without a death event fades out this fast. */
const VANISH_LINGER = 0.4;

/** Body height above the feet (m), for bars and damage numbers. */
export const BODY_HEIGHT: Record<EntityKind, number> = {
  cultivator: 1.9,
  inkling: 1.1,
  stoneGolem: 3.2,
};

/** A swing / dodge started this tick (used for whoosh SFX). */
export interface ActionCue {
  id: EntityId;
  team: Team;
  kind: 'swing' | 'dodge';
  skillId?: SkillId;
}

export interface PresentedEntity {
  readonly id: EntityId;
  readonly kind: EntityKind;
  readonly team: Team;
  /** Visual (interpolated, hitstop-lagged) position, feet on the ground plane + altitude. */
  readonly position: Vector3;
  /** Latest sampled state (undefined before the first render). */
  readonly sample: SampledEntity | undefined;
  /** Latest sim view (for HUD / cooldowns); not lagged. */
  readonly latest: CombatEntityView | undefined;
  readonly dying: boolean;
}

interface Entry extends PresentedEntity {
  readonly history: EntityHistory;
  visual: CharacterVisual | null;
  readonly local: boolean;
  position: Vector3;
  sample: SampledEntity | undefined;
  latest: CombatEntityView | undefined;
  dying: boolean;
  /** Real seconds since death started. */
  deathTime: number;
  linger: number;
  seenThisTick: boolean;
}

export class EntityPresenter {
  private readonly entries = new Map<EntityId, Entry>();
  /** Entities whose visual has been retired; never recreated even if the world still lists them. */
  private readonly retired = new Set<EntityId>();
  private readonly anim: CombatAnimState = {
    speed01: 0,
    flying: false,
    action: 'idle',
    actionTime: 0,
    hitFlash: 0,
    thunderMarks: 0,
    hp01: 1,
  };

  constructor(
    private readonly scene: Scene,
    private readonly localVisual: CharacterVisual,
    private readonly localId: () => EntityId | undefined,
  ) {}

  get(id: EntityId): PresentedEntity | undefined {
    return this.entries.get(id);
  }

  all(): Iterable<PresentedEntity> {
    return this.entries.values();
  }

  positionOf = (id: EntityId): Vector3 | undefined => this.entries.get(id)?.position;

  /** Drop interpolation history (respawn / teleport) so the visual does not slide across. */
  resetHistory(id: EntityId): void {
    const e = this.entries.get(id);
    if (!e) return;
    e.history.clear();
    e.dying = false;
    e.deathTime = 0;
  }

  /** Record this tick's views, create visuals for new entities, start deaths. */
  afterTick(
    views: Iterable<CombatEntityView>,
    tick: number,
    events: readonly CombatEvent[],
  ): ActionCue[] {
    const cues: ActionCue[] = [];
    for (const e of this.entries.values()) e.seenThisTick = false;

    for (const v of views) {
      if (this.retired.has(v.id)) continue;
      let e = this.entries.get(v.id);
      if (!e) e = this.create(v);
      const prev = e.history.latest;
      e.history.push(tick, v);
      e.latest = e.history.latest;
      e.seenThisTick = true;
      if (prev && !e.dying) {
        if (v.skillPhase === 'active' && (prev.skillPhase !== 'active' || prev.skillId !== v.skillId)) {
          cues.push({ id: v.id, team: v.team, kind: 'swing', skillId: v.skillId });
        }
        if (v.action === 'dodge' && prev.action !== 'dodge') {
          cues.push({ id: v.id, team: v.team, kind: 'dodge', skillId: v.skillId });
        }
      }
      if (!e.dying && (v.action === 'dead' || v.hp <= 0) && !e.local) this.startDeath(e, DEATH_LINGER);
    }

    for (const ev of events) {
      if (ev.type !== 'death') continue;
      const e = this.entries.get(ev.target);
      if (e && !e.dying && !e.local) this.startDeath(e, DEATH_LINGER);
    }
    for (const e of this.entries.values()) {
      if (!e.seenThisTick && !e.dying && !e.local) this.startDeath(e, VANISH_LINGER);
    }
    return cues;
  }

  /**
   * Per rendered frame. `now` is the shared render clock (s), `dt` its advance, `realNow` wall
   * time (s), `realDt` the frame time. Visual clocks come from the hit-feel controller.
   */
  render(now: number, dt: number, realNow: number, realDt: number, hitfeel: HitFeel): void {
    for (const e of this.entries.values()) {
      const vt = hitfeel.visualTime(e.id, now);
      const s = e.history.sample(vt / MOVEMENT_DT);
      if (!s) continue;
      e.sample = s;
      e.position.set(s.x, s.altitude, s.z);
      if (e.dying) e.deathTime += realDt;

      const visual = e.visual;
      if (!visual) continue;
      visual.root.position.copy(e.position);
      visual.root.rotation.y = s.facing;
      const a = this.anim;
      a.speed01 = e.dying ? 0 : Math.min(1, Math.hypot(s.vx, s.vz) / maxPlanarSpeed(s.altitude));
      a.flying = s.airborne;
      a.action = e.dying ? 'dead' : s.action;
      a.skillId = e.dying ? undefined : s.skillId;
      a.skillPhase = e.dying ? undefined : s.skillPhase;
      a.actionTime = e.dying && s.action !== 'dead' ? e.deathTime : s.actionTime;
      a.hitFlash = hitfeel.flash(e.id, realNow);
      a.thunderMarks = e.dying ? 0 : s.thunderMarks;
      a.hp01 = s.maxHp > 0 ? Math.max(0, Math.min(1, s.hp / s.maxHp)) : 0;
      // Visual dt: 0 while frozen, > dt while catching up — the model's own clock follows hitstop.
      visual.update(hitfeel.visualDt(e.id, dt), a);

      if (e.dying && !e.local && e.deathTime >= e.linger) this.retire(e, hitfeel);
    }
  }

  dispose(): void {
    for (const e of this.entries.values()) {
      if (e.visual && !e.local) {
        this.scene.remove(e.visual.root);
        e.visual.dispose();
      }
    }
    this.entries.clear();
  }

  private create(v: CombatEntityView): Entry {
    const local = v.id === this.localId();
    let visual: CharacterVisual;
    if (local) visual = this.localVisual;
    else if (v.kind === 'cultivator') visual = createCultivator();
    else visual = createEnemyVisual(v.kind);
    if (!local) this.scene.add(visual.root);
    const m = v.movement;
    visual.root.position.set(m.x, m.altitude, m.z);
    visual.root.rotation.y = m.facing;
    const e: Entry = {
      id: v.id,
      kind: v.kind,
      team: v.team,
      history: new EntityHistory(16),
      visual,
      local,
      position: new Vector3(m.x, m.altitude, m.z),
      sample: undefined,
      latest: undefined,
      dying: false,
      deathTime: 0,
      linger: DEATH_LINGER,
      seenThisTick: true,
    };
    this.entries.set(v.id, e);
    return e;
  }

  private startDeath(e: Entry, linger: number): void {
    e.dying = true;
    e.deathTime = 0;
    e.linger = linger;
  }

  private retire(e: Entry, hitfeel: HitFeel): void {
    if (e.visual) {
      this.scene.remove(e.visual.root);
      e.visual.dispose();
      e.visual = null;
    }
    this.entries.delete(e.id);
    this.retired.add(e.id);
    hitfeel.forget(e.id);
  }
}
