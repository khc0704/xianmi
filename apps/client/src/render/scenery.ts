// World dressing: ground, mountains, foliage, sky, fog, lights, ambient effects.
// Owner: technical artist (render team).
// CONTRACT: `buildScenery` + `Scenery` are consumed by main.ts and game/.
import {
  AmbientLight,
  Color,
  DirectionalLight,
  Mesh,
  MeshStandardMaterial,
  PlaneGeometry,
  type Scene,
  type Vector3,
} from 'three/webgpu';
import type { QualitySettings } from '../platform/quality';

export interface Scenery {
  /** Per-frame update for ambient animation. `focus` is the point the camera follows. */
  update(dt: number, focus: Vector3): void;
}

/** STUB — flat ground and basic lights. Playable area is the flat XZ plane at y = 0. */
export function buildScenery(scene: Scene, _quality: QualitySettings): Scenery {
  scene.background = new Color('#efe6d2');
  scene.add(new AmbientLight('#ffffff', 1.2));
  const sun = new DirectionalLight('#ffffff', 2);
  sun.position.set(10, 20, 8);
  scene.add(sun);

  const ground = new Mesh(
    new PlaneGeometry(200, 200),
    new MeshStandardMaterial({ color: '#d9cfb8' }),
  );
  ground.rotation.x = -Math.PI / 2;
  scene.add(ground);

  return { update: () => {} };
}
