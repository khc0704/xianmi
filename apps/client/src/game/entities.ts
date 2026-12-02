import { Vector3, type Scene } from 'three/webgpu';
import {
  MOVEMENT_DT,
  maxPlanarSpeed,
  type CombatEntityView,
  type CombatEvent,
  type EntityId,
  type EntityKind,
  type Team,
} from '@xianmi/shared';
import { createCultivator, type CharacterVisual } from '../render/characters';
import type { CombatAnimState } from '../render/combat-anim';
import { createEnemyVisual } from '../render/enemies';
import { EntityHistory, type SampledEntity } from './entity-history';
import type { HitFeel } from './hitfeel';

export const DEATH_LINGER = 1.4;
const VANISH_LINGER = 0.4;
const HISTORY_TICKS = 16;

export const BODY_HEIGHT: Record<EntityKind, number> = {
  cultivator: 1.9,
  inkling: 1.1,
  stoneGolem: 3.2,
};

export interface PresentedEntity {
  readonly id: EntityId;
  readonly kind: EntityKind;
  readonly team: Team;
  readonly position: Vector3;
  readonly sample: SampledEntity | undefined;
  readonly latest: CombatEntityView | undefined;
  readonly dying: boolean;
}

interface Entry extends PresentedEntity {
  readonly history: EntityHistory;
  readonly local: boolean;
  visual: CharacterVisual | null;
  sample: SampledEntity | undefined;
  latest: CombatEntityView | undefined;
  dying: boolean;
  deathTime: number;
  linger: number;
  seenThisTick: boolean;
}

export class EntityPresenter {
  private readonly entries = new Map<EntityId, Entry>();
  private retired = new Set<EntityId>();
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

  get size(): number {
    return this.entries.size;
  }

  positionOf = (id: EntityId): Vector3 | undefined => this.entries.get(id)?.position;

  resetHistory(id: EntityId): void {
    const e = this.entries.get(id);
    if (!e) return;
    e.history.clear();
    e.dying = false;
    e.deathTime = 0;
  }

  afterTick(views: Iterable<CombatEntityView>, tick: number, events: readonly CombatEvent[]): void {
    for (const e of this.entries.values()) e.seenThisTick = false;
    for (const ev of events) {
      if (ev.type !== 'spawn') continue;
      this.retired.delete(ev.id);
      this.resetHistory(ev.id);
    }
    const stillRetired = new Set<EntityId>();

    for (const v of views) {
      if (this.retired.has(v.id)) {
        stillRetired.add(v.id);
        continue;
      }
      const e = this.entries.get(v.id) ?? this.create(v);
      e.history.push(tick, v);
      e.latest = e.history.latest;
      e.seenThisTick = true;
      if (!e.dying && !e.local && (v.action === 'dead' || v.hp <= 0))
        this.startDeath(e, DEATH_LINGER);
    }
    this.retired = stillRetired;

    for (const ev of events) {
      if (ev.type !== 'death') continue;
      const e = this.entries.get(ev.target);
      if (e && !e.dying && !e.local) this.startDeath(e, DEATH_LINGER);
    }
    const localId = this.localId();
    for (const e of this.entries.values()) {
      if (e.local && e.id !== localId) this.entries.delete(e.id);
      else if (!e.seenThisTick && !e.dying && !e.local) this.startDeath(e, VANISH_LINGER);
    }
  }

  render(now: number, dt: number, realNow: number, realDt: number, hitfeel: HitFeel): void {
    for (const e of this.entries.values()) {
      const s = e.history.sample(hitfeel.visualTime(e.id, now) / MOVEMENT_DT);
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
    const visual = local
      ? this.localVisual
      : v.kind === 'cultivator'
        ? createCultivator()
        : createEnemyVisual(v.kind);
    if (!local) this.scene.add(visual.root);
    const m = v.movement;
    visual.root.position.set(m.x, m.altitude, m.z);
    visual.root.rotation.y = m.facing;
    const e: Entry = {
      id: v.id,
      kind: v.kind,
      team: v.team,
      history: new EntityHistory(HISTORY_TICKS),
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
