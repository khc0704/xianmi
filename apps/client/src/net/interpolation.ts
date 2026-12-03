import {
  MOVEMENT_DT,
  type CombatEntityView,
  type EntityKind,
  type MovementMode,
  type MovementState,
  type Team,
} from '@xianmi/shared';
import {
  combatFieldsAt,
  isUpdateDue,
  type CombatView,
  type EntityEnter,
  type EntityView,
  type UpdateRate,
} from '@xianmi/shared/protocol';

export interface RemoteView extends CombatEntityView {
  handle: number;
  name: string;
  hostile: boolean;
}

interface Sample {
  tick: number;
  x: number;
  z: number;
  altitude: number;
  facing: number;
  mode: MovementMode;
  modeSince: number;
  vx: number;
  vz: number;
  hold: boolean;
}

interface CombatSample {
  tick: number;
  view: CombatView;
}

interface Remote {
  handle: number;
  id: string;
  name: string;
  kind: EntityKind;
  team: Team;
  faction: string | undefined;
  samples: Sample[];
  combat: CombatSample[];
  lastSnapshotTick: number;
  leaveTick: number;
  cutTick: number;
  every: number;
  delay: number;
}

export interface RemoteEntitiesOptions {
  maxSamples: number;
  maxExtrapolationTicks: number;
  delaySlewPerSample: number;
}

export type Hostility = (remote: CombatEntityView) => boolean;

const TAU = 2 * Math.PI;
const NEVER = Number.POSITIVE_INFINITY;
const MAX_COMBAT_SAMPLES = 16;

function wrapAngle(a: number): number {
  return a - TAU * Math.floor((a + Math.PI) / TAU);
}

function sampleOf(v: EntityView, tick: number, prev: Sample | undefined): Sample {
  const modeSince = prev && prev.mode === v.mode ? prev.modeSince : tick;
  return { tick, x: v.x, z: v.z, altitude: v.altitude, facing: v.facing, mode: v.mode, modeSince, vx: v.vx, vz: v.vz, hold: false };
}

export class RemoteEntities {
  private readonly byHandle = new Map<number, Remote>();
  private readonly opts: RemoteEntitiesOptions;
  hostility: Hostility = (r) => r.team === 'enemy';
  ticksPerSnapshot = 2;

  constructor(opts: Partial<RemoteEntitiesOptions> = {}) {
    this.opts = { maxSamples: 64, maxExtrapolationTicks: 3, delaySlewPerSample: 0.1, ...opts };
  }

  get size(): number {
    return this.byHandle.size;
  }

  clear(): void {
    this.byHandle.clear();
  }

  idOf(handle: number): string | undefined {
    return this.byHandle.get(handle)?.id;
  }

  enter(tick: number, ents: readonly EntityEnter[]): void {
    for (const e of ents) {
      this.byHandle.set(e.view.h, {
        handle: e.view.h,
        id: e.id,
        name: e.name,
        kind: e.kind,
        team: e.team,
        faction: e.faction,
        samples: [sampleOf(e.view, tick, undefined)],
        combat: [{ tick, view: e.combat }],
        lastSnapshotTick: tick,
        leaveTick: NEVER,
        cutTick: NEVER,
        every: 1,
        delay: 0,
      });
    }
  }

  leave(tick: number, handles: readonly number[]): void {
    for (const h of handles) {
      const r = this.byHandle.get(h);
      if (r) r.leaveTick = tick;
    }
  }

  respawned(handle: number, tick: number): void {
    const r = this.byHandle.get(handle);
    if (r) r.cutTick = tick;
  }

  snapshot(tick: number, views: readonly EntityView[], combat: readonly CombatView[] = [], rates: readonly UpdateRate[] = []): void {
    for (const rate of rates) {
      const r = this.byHandle.get(rate.h);
      if (!r) continue;
      r.every = rate.every;
      if (r.samples.length <= 1) r.delay = (rate.every - 1) * this.ticksPerSnapshot;
    }
    for (const c of combat) {
      const r = this.byHandle.get(c.h);
      if (!r || r.leaveTick !== NEVER) continue;
      r.combat.push({ tick, view: c });
      if (r.combat.length > MAX_COMBAT_SAMPLES) r.combat.shift();
    }
    for (const v of views) {
      const r = this.byHandle.get(v.h);
      if (!r || r.leaveTick !== NEVER) continue;
      if (tick >= r.cutTick) {
        r.samples.length = 0;
        r.cutTick = NEVER;
      }
      this.push(r, sampleOf(v, tick, r.samples[r.samples.length - 1]));
      r.lastSnapshotTick = tick;
    }
    for (const r of this.byHandle.values()) {
      if (r.lastSnapshotTick === tick || r.leaveTick !== NEVER) continue;
      if (!isUpdateDue(tick, this.ticksPerSnapshot, r.handle, r.every)) continue;
      r.lastSnapshotTick = tick;
      const last = r.samples[r.samples.length - 1];
      if (!last || last.tick >= tick) continue;
      if (last.hold) last.tick = tick;
      else this.push(r, { ...last, tick, hold: true });
    }
  }

  sample(renderTick: number): RemoteView[] {
    const out: RemoteView[] = [];
    for (const [h, r] of this.byHandle) {
      const t = renderTick - this.easeDelay(r);
      if (t >= r.leaveTick) {
        this.byHandle.delete(h);
        continue;
      }
      const s = r.samples;
      while (s.length >= 2 && s[1]!.tick <= t) s.shift();
      const c = r.combat;
      while (c.length >= 2 && c[1]!.tick <= t) c.shift();
      if (s.length === 0) continue;
      out.push(this.viewAt(r, t));
    }
    return out;
  }

  private easeDelay(r: Remote): number {
    const target = (r.every - 1) * this.ticksPerSnapshot;
    const step = this.opts.delaySlewPerSample;
    r.delay = r.delay < target ? Math.min(target, r.delay + step) : Math.max(target, r.delay - step);
    return r.delay;
  }

  private push(r: Remote, sample: Sample): void {
    r.samples.push(sample);
    if (r.samples.length > this.opts.maxSamples) r.samples.shift();
  }

  private viewAt(r: Remote, renderTick: number): RemoteView {
    const view: RemoteView = {
      id: r.id,
      team: r.team,
      kind: r.kind,
      ...(r.faction !== undefined ? { faction: r.faction } : {}),
      movement: this.movementAt(r.samples, renderTick),
      ...combatFieldsAt(r.combat[0]!.view, renderTick),
      handle: r.handle,
      name: r.name,
      hostile: false,
    };
    view.hostile = this.hostility(view);
    return view;
  }

  private movementAt(s: Sample[], renderTick: number): MovementState {
    const a = s[0]!;
    if (renderTick <= a.tick || s.length === 1) {
      const ahead = s.length === 1 && !a.hold ? Math.min(renderTick - a.tick, this.opts.maxExtrapolationTicks) : 0;
      const dt = Math.max(0, ahead) * MOVEMENT_DT;
      return movement(a, a.x + a.vx * dt, a.z + a.vz * dt, a.altitude, a.facing, a.vx, a.vz, renderTick);
    }
    const b = s[1]!;
    const t = (renderTick - a.tick) / (b.tick - a.tick);
    const lerp = (p: number, q: number) => p + (q - p) * t;
    return movement(
      a,
      lerp(a.x, b.x),
      lerp(a.z, b.z),
      lerp(a.altitude, b.altitude),
      wrapAngle(a.facing + wrapAngle(b.facing - a.facing) * t),
      lerp(a.vx, b.vx),
      lerp(a.vz, b.vz),
      renderTick,
    );
  }
}

function movement(
  a: Sample,
  x: number,
  z: number,
  altitude: number,
  facing: number,
  vx: number,
  vz: number,
  renderTick: number,
): MovementState {
  return { x, z, altitude, facing, mode: a.mode, vx, vz, vy: 0, modeTime: Math.max(0, renderTick - a.modeSince) * MOVEMENT_DT };
}
