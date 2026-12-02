// Combat VFX driven by sim events. Owner: technical artist. CONTRACT: `createVfx` + `Vfx` (consumed by game/).
import type { Scene, Vector3 } from 'three/webgpu';
import type { CombatEvent, EntityId } from '@xianmi/shared';
import type { QualitySettings } from '../platform/quality';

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
}

/** STUB — no effects yet. */
export function createVfx(_scene: Scene, _quality: QualitySettings): Vfx {
  return { onEvents: () => {}, update: () => {}, dispose: () => {} };
}
