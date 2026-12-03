// World dressing: ground, mountains, foliage, sky, fog, lights, ambient effects.
// Owner: technical artist (render team).
// CONTRACT: `buildScenery` + `Scenery` are consumed by main.ts and game/.
import type { Scene, Vector3 } from 'three/webgpu';
import type { QualitySettings } from '../platform/quality';
import { loadSkyHdr, loadTextureSet } from './assets';
import { applyWorldFog, createCloudSea, createMist, createPetals, type FogKnobs } from './atmosphere';
import { focusPoint } from './context';
import { createContactShadows } from './contact-shadows';
import { buildCourtyard, createGroundLitter, createIncenseSmoke, planCourtyard, type Placement } from './courtyard';
import { buildProps, planProps } from './flora';
import { createGrassField } from './grass';
import { createLights } from './lighting';
import { scatterRimProps } from './rim-props';
import { createSkyEnvironment } from './sky';
import { CLOUD_SEA_LEVEL, buildTerrain } from './terrain';
import { buildTerraces } from './terrace';
import { createWaterfall, waterfallLip } from './waterfall';

export interface Scenery {
  /** Per-frame update for ambient animation. `focus` is the point the camera follows. */
  update(dt: number, focus: Vector3): void;
  readonly fog?: FogKnobs;
  dispose?(): void;
}

/** Playable area is the flat XZ plane at y = 0; solid set dressing collides only via `PLATEAU_OBSTACLES` (shared). */
export function buildScenery(scene: Scene, quality: QualitySettings): Scenery {
  const fog = applyWorldFog(scene);
  const tier = quality.tier;
  const lights = createLights(scene, tier);
  const environment = createSkyEnvironment();
  scene.environment = environment;
  scene.environmentIntensity = 0.6;

  const layout = planCourtyard();
  const terrace = buildTerraces();
  const keepout = [
    ...terrace.footprints,
    ...layout.lanterns.map((l) => ({ ...l, radius: 1.5 })),
    ...layout.gates.map((g) => ({ ...g, radius: 4 })),
    ...layout.pavilions.map((p) => ({ ...p, radius: 4.5 })),
    ...[...layout.steles, ...layout.flagpoles, ...layout.dings].map((p) => ({ ...p, radius: 1.5 })),
    { x: waterfallLip().at.x, z: waterfallLip().at.z, radius: 4 },
  ];
  const plan = planProps(keepout);
  for (const f of terrace.footprints) plan.footprints.push({ ...f, radius: f.radius * 1.05, ao: 0.6, moss: 0.75 });
  terrace.summits.forEach((s, i) => plan.pinesB.push({ x: s.x, y: s.y, z: s.z, yaw: i * 2.1 + 0.4, scale: 0.62 + i * 0.08 }));
  const courtyard = buildCourtyard(layout);
  const smoke = createIncenseSmoke(layout.dings);
  const litter = createGroundLitter(tier === 'low' ? 140 : tier === 'medium' ? 300 : 420, plan.plum);
  const grass = createGrassField(tier);
  const toSpot = (p: Placement) => ({ x: p.x, z: p.z, yaw: p.yaw, size: p.scale ?? 1 });
  const rimProps = scatterRimProps(tier, keepout, { rocks: layout.boulders.map(toSpot), shrubs: layout.shrubs.map(toSpot) });
  const terrain = buildTerrain(plan.footprints);
  const props = buildProps(plan);
  const petalCount = Math.max(40, Math.min(600, Math.round(quality.particleBudget * 0.3)));
  const petals = createPetals(petalCount);
  const mist = createMist(tier === 'low' ? 10 : 18);
  const cloudSea = createCloudSea(CLOUD_SEA_LEVEL);
  const waterfall = createWaterfall(terrace.falls);

  const objects = [...terrain.meshes, ...props.meshes, ...courtyard.meshes, smoke.mesh, litter.mesh, ...grass.meshes, rimProps.group, cloudSea.mesh, petals.mesh, mist.mesh, ...waterfall.meshes, ...(terrace.mesh ? [terrace.mesh] : [])];
  const contact = createContactShadows(tier === 'low' ? 0.7 : 0.4, tier !== 'low', new Set(objects));
  objects.push(contact.mesh);
  for (const o of objects) scene.add(o);

  let alive = true;
  const warn = (what: string) => (err: unknown) => console.warn(`[scenery] ${what} unavailable, keeping procedural fallback`, err);
  void Promise.all([
    loadTextureSet('rocky_terrain_02'),
    loadTextureSet('leafy_grass'),
    loadTextureSet('grass_path_2'),
    loadTextureSet('mossy_rock'),
    loadTextureSet('marble_01'),
    loadTextureSet('monastery_stone_floor'),
  ])
    .then(([grass, leafy, dirt, rock, marble, flag]) => {
      if (alive) terrain.useGroundMaps({ grass, leafy, dirt, rock, marble, flag }, tier !== 'low');
    })
    .catch(warn('ground textures'));
  void Promise.all([
    loadTextureSet('grey_roof_tiles_02'),
    loadTextureSet('dark_wooden_planks'),
    loadTextureSet('japanese_stone_wall'),
    loadTextureSet('marble_01'),
  ])
    .then(([roofMaps, woodMaps, stoneMaps, marbleMaps]) => {
      if (alive) courtyard.useTextures({ roof: roofMaps, wood: woodMaps, stone: stoneMaps, marble: marbleMaps }, tier !== 'low');
    })
    .catch(warn('courtyard textures'));
  void Promise.all([loadTextureSet('rock_face_03'), loadTextureSet('mossy_rock')])
    .then(([face, moss]) => {
      if (!alive) return;
      terrain.useRockMaps(face, moss, tier !== 'low');
      terrace.useRockMaps(face, moss, tier !== 'low');
    })
    .catch(warn('rock textures'));
  void loadSkyHdr()
    .then((hdr) => {
      if (!alive) return;
      scene.environment = hdr;
      scene.environmentIntensity = 0.45;
    })
    .catch(warn('sky HDRI'));

  return {
    fog,
    update: (dt, focus) => {
      focusPoint.value.copy(focus);
      lights.follow(focus);
      mist.update(dt, focus);
      cloudSea.update(focus);
      contact.update(scene, dt);
    },
    dispose: () => {
      alive = false;
      for (const o of objects) scene.remove(o);
      lights.dispose();
      environment?.dispose();
      scene.environment = null;
      terrain.dispose();
      props.dispose();
      courtyard.dispose();
      smoke.dispose();
      litter.dispose();
      grass.dispose();
      rimProps.dispose();
      petals.dispose();
      mist.dispose();
      cloudSea.dispose();
      waterfall.dispose();
      terrace.dispose();
      contact.dispose();
    },
  };
}
