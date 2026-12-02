import { MOVEMENT_DT } from '@xianmi/shared';
import type { EntityEnter, EntityKind, EntityView, MovementMode } from '@xianmi/shared/protocol';

export interface RemoteView {
  id: string;
  name: string;
  kind: EntityKind;
  x: number;
  z: number;
  altitude: number;
  facing: number;
  mode: MovementMode;
  vx: number;
  vz: number;
}

interface Sample {
  tick: number;
  x: number;
  z: number;
  altitude: number;
  facing: number;
  mode: MovementMode;
  vx: number;
  vz: number;
  hold: boolean;
}

interface Remote {
  id: string;
  name: string;
  kind: EntityKind;
  samples: Sample[];
  lastSnapshotTick: number;
  leaveTick: number;
}

export interface RemoteEntitiesOptions {
  maxSamples: number;
  maxExtrapolationTicks: number;
}

const TAU = 2 * Math.PI;

function wrapAngle(a: number): number {
  return a - TAU * Math.floor((a + Math.PI) / TAU);
}

function sampleOf(v: EntityView, tick: number): Sample {
  return { tick, x: v.x, z: v.z, altitude: v.altitude, facing: v.facing, mode: v.mode, vx: v.vx, vz: v.vz, hold: false };
}

export class RemoteEntities {
  private readonly byHandle = new Map<number, Remote>();
  private readonly opts: RemoteEntitiesOptions;

  constructor(opts: Partial<RemoteEntitiesOptions> = {}) {
    this.opts = { maxSamples: 64, maxExtrapolationTicks: 3, ...opts };
  }

  get size(): number {
    return this.byHandle.size;
  }

  clear(): void {
    this.byHandle.clear();
  }

  enter(tick: number, ents: readonly EntityEnter[]): void {
    for (const e of ents) {
      this.byHandle.set(e.view.h, {
        id: e.id,
        name: e.name,
        kind: e.kind,
        samples: [sampleOf(e.view, tick)],
        lastSnapshotTick: tick,
        leaveTick: Number.POSITIVE_INFINITY,
      });
    }
  }

  leave(tick: number, handles: readonly number[]): void {
    for (const h of handles) {
      const r = this.byHandle.get(h);
      if (r) r.leaveTick = tick;
    }
  }

  snapshot(tick: number, views: readonly EntityView[]): void {
    for (const v of views) {
      const r = this.byHandle.get(v.h);
      if (!r || r.leaveTick !== Number.POSITIVE_INFINITY) continue;
      this.push(r, sampleOf(v, tick));
      r.lastSnapshotTick = tick;
    }
    for (const r of this.byHandle.values()) {
      if (r.lastSnapshotTick === tick || r.leaveTick !== Number.POSITIVE_INFINITY) continue;
      r.lastSnapshotTick = tick;
      const last = r.samples[r.samples.length - 1]!;
      if (last.tick >= tick) continue;
      if (last.hold) last.tick = tick;
      else this.push(r, { ...last, tick, hold: true });
    }
  }

  sample(renderTick: number): RemoteView[] {
    const out: RemoteView[] = [];
    for (const [h, r] of this.byHandle) {
      if (renderTick >= r.leaveTick) {
        this.byHandle.delete(h);
        continue;
      }
      const s = r.samples;
      while (s.length >= 2 && s[1]!.tick <= renderTick) s.shift();
      out.push(this.viewAt(r, renderTick));
    }
    return out;
  }

  private push(r: Remote, sample: Sample): void {
    r.samples.push(sample);
    if (r.samples.length > this.opts.maxSamples) r.samples.shift();
  }

  private viewAt(r: Remote, renderTick: number): RemoteView {
    const s = r.samples;
    const a = s[0]!;
    const base = { id: r.id, name: r.name, kind: r.kind };
    if (renderTick <= a.tick || s.length === 1) {
      const ahead = s.length === 1 && !a.hold ? Math.min(renderTick - a.tick, this.opts.maxExtrapolationTicks) : 0;
      const dt = Math.max(0, ahead) * MOVEMENT_DT;
      return { ...base, ...pick(a), x: a.x + a.vx * dt, z: a.z + a.vz * dt };
    }
    const b = s[1]!;
    const t = (renderTick - a.tick) / (b.tick - a.tick);
    const lerp = (p: number, q: number) => p + (q - p) * t;
    return {
      ...base,
      x: lerp(a.x, b.x),
      z: lerp(a.z, b.z),
      altitude: lerp(a.altitude, b.altitude),
      facing: wrapAngle(a.facing + wrapAngle(b.facing - a.facing) * t),
      mode: a.mode,
      vx: lerp(a.vx, b.vx),
      vz: lerp(a.vz, b.vz),
    };
  }
}

function pick(s: Sample): Omit<RemoteView, 'id' | 'name' | 'kind'> {
  return { x: s.x, z: s.z, altitude: s.altitude, facing: s.facing, mode: s.mode, vx: s.vx, vz: s.vz };
}
