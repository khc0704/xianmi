// World dressing: ground, mountains, foliage, sky, fog, lights, ambient effects.
// Owner: technical artist (render team).
// CONTRACT: `buildScenery` + `Scenery` are consumed by main.ts and game/.
//
// The showcase zone (see layout.ts): a mountaintop plateau (flat y = 0, clear within 25 m of the
// origin) with a stream, a lake, pines, bamboo, plum trees and rocks; beyond the cliff rim a sea of
// clouds with layered peaks fading into paper. Ink look comes from materials.ts (+ ink-post.ts).
import type { Scene, Vector3 } from 'three/webgpu';
import type { QualitySettings } from '../platform/quality';
import { applyInkFog, createMist, createPetals, type FogKnobs } from './atmosphere';
import { focusPoint } from './context';
import { buildProps, planProps } from './flora';
import { buildTerrain } from './terrain';

export interface Scenery {
  /** Per-frame update for ambient animation. `focus` is the point the camera follows. */
  update(dt: number, focus: Vector3): void;
  /** Optional: fog tuning knobs (TSL uniforms). */
  readonly fog?: FogKnobs;
  /** Optional: remove everything from the scene and free GPU resources. */
  dispose?(): void;
}

/** Playable area is the flat XZ plane at y = 0 (clear of props within 25 m of the origin). */
export function buildScenery(scene: Scene, quality: QualitySettings): Scenery {
  const fog = applyInkFog(scene);

  const tier = quality.tier;
  const grassCount = tier === 'high' ? 2600 : tier === 'medium' ? 1500 : 700;
  const plan = planProps(grassCount);
  const terrain = buildTerrain(plan.footprints);
  const props = buildProps(plan);
  // Petals take at most ~30 % of the particle budget (the rest is reserved for gameplay VFX).
  const petalCount = Math.max(40, Math.min(600, Math.round(quality.particleBudget * 0.3)));
  const petals = createPetals(petalCount);
  const mist = createMist(tier === 'low' ? 10 : 18);

  const objects = [...terrain.meshes, ...props.meshes, petals.mesh, mist.mesh];
  for (const o of objects) scene.add(o);

  return {
    fog,
    update: (dt, focus) => {
      focusPoint.value.copy(focus);
      mist.update(dt, focus);
    },
    dispose: () => {
      for (const o of objects) scene.remove(o);
      terrain.dispose();
      props.dispose();
      petals.dispose();
      mist.dispose();
    },
  };
}
