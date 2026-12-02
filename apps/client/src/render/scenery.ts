// World dressing: ground, mountains, foliage, sky, fog, lights, ambient effects.
// Owner: technical artist (render team).
// CONTRACT: `buildScenery` + `Scenery` are consumed by main.ts and game/.
import type { Scene, Vector3 } from 'three/webgpu';
import type { QualitySettings } from '../platform/quality';
import { applyWorldFog, createCloudSea, createMist, createPetals, type FogKnobs } from './atmosphere';
import { focusPoint } from './context';
import { buildProps, planProps } from './flora';
import { createLights } from './lighting';
import { createSkyEnvironment } from './sky';
import { CLOUD_SEA_LEVEL, buildTerrain } from './terrain';

export interface Scenery {
  /** Per-frame update for ambient animation. `focus` is the point the camera follows. */
  update(dt: number, focus: Vector3): void;
  readonly fog?: FogKnobs;
  dispose?(): void;
}

/** Playable area is the flat XZ plane at y = 0 (clear of props within 25 m of the origin). */
export function buildScenery(scene: Scene, quality: QualitySettings): Scenery {
  const fog = applyWorldFog(scene);
  const tier = quality.tier;
  const lights = createLights(scene, tier);
  const environment = createSkyEnvironment();
  scene.environment = environment;
  scene.environmentIntensity = 0.6;

  const grassCount = tier === 'high' ? 2600 : tier === 'medium' ? 1500 : 700;
  const plan = planProps(grassCount);
  const terrain = buildTerrain(plan.footprints);
  const props = buildProps(plan);
  const petalCount = Math.max(40, Math.min(600, Math.round(quality.particleBudget * 0.3)));
  const petals = createPetals(petalCount);
  const mist = createMist(tier === 'low' ? 10 : 18);
  const cloudSea = createCloudSea(CLOUD_SEA_LEVEL);

  const objects = [...terrain.meshes, ...props.meshes, cloudSea.mesh, petals.mesh, mist.mesh];
  for (const o of objects) scene.add(o);

  return {
    fog,
    update: (dt, focus) => {
      focusPoint.value.copy(focus);
      lights.follow(focus);
      mist.update(dt, focus);
      cloudSea.update(focus);
    },
    dispose: () => {
      for (const o of objects) scene.remove(o);
      lights.dispose();
      environment?.dispose();
      if (scene.environment === environment) scene.environment = null;
      terrain.dispose();
      props.dispose();
      petals.dispose();
      mist.dispose();
      cloudSea.dispose();
    },
  };
}
