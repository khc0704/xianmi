// Combat VFX driven by sim events. Owner: technical artist. CONTRACT: `createVfx` + `Vfx` (consumed by game/).
import type { Scene, Vector3 } from 'three/webgpu';
import type { CombatEvent, EntityId } from '@xianmi/shared';
import type { QualitySettings } from '../platform/quality';
import { VfxSystem, type VfxStats } from './vfx-system';

export type { VfxStats } from './vfx-system';

export interface VfxContext {
  /** Current *visual* position (after interpolation and hitstop) of an entity, or undefined. */
  positionOf(id: EntityId): Vector3 | undefined;
}

export interface Vfx {
  /** Called once per sim tick with that tick's events (slash, lightning, impacts, telegraphs, deaths…). */
  onEvents(events: readonly CombatEvent[], ctx: VfxContext): void;
  /** Called once per rendered frame. `dt` is already scaled by global hitstop. */
  update(dt: number, ctx: VfxContext): void;
  dispose(): void;
  /** Optional: live particle / decal counts for debug HUDs. */
  stats?(): VfxStats;
}

export function createVfx(scene: Scene, quality: QualitySettings): Vfx {
  const system = new VfxSystem(scene, quality);
  return {
    onEvents: (events, ctx) => system.onEvents(events, ctx),
    update: (dt, ctx) => system.update(dt, ctx),
    dispose: () => system.dispose(),
    stats: () => system.stats(),
  };
}
