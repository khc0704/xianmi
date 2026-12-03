import { DirectionalLight, HemisphereLight, Vector3, type Scene } from 'three/webgpu';
import type { QualityTier } from '../platform/quality';
import { towardSun } from './context';
import { worldColor } from './palette';

export interface WorldLights {
  readonly sun: DirectionalLight;
  readonly hemi: HemisphereLight;
  readonly shadowRadius: number;
  follow(focus: Vector3): void;
  dispose(): void;
}

const SHADOW = {
  low: null,
  medium: { mapSize: 1024, radius: 22, softness: 2 },
  high: { mapSize: 2048, radius: 28, softness: 3 },
} as const;

const SUN_DISTANCE = 90;

export function createLights(scene: Scene, tier: QualityTier): WorldLights {
  const sun = new DirectionalLight(worldColor('sun'), 3.1);
  sun.name = 'sun';
  const hemi = new HemisphereLight(worldColor('hemiSky'), worldColor('hemiGround'), 0.85);
  hemi.name = 'sky-fill';
  scene.add(sun, sun.target, hemi);

  const shadow = SHADOW[tier];
  if (shadow) {
    sun.castShadow = true;
    sun.shadow.mapSize.set(shadow.mapSize, shadow.mapSize);
    const cam = sun.shadow.camera;
    cam.left = -shadow.radius;
    cam.right = shadow.radius;
    cam.top = shadow.radius;
    cam.bottom = -shadow.radius;
    cam.near = 1;
    cam.far = SUN_DISTANCE + 70;
    cam.updateProjectionMatrix();
    sun.shadow.radius = shadow.softness;
    sun.shadow.bias = -0.0004;
    sun.shadow.normalBias = tier === 'high' ? 0.035 : 0.06;
  }

  const dir = new Vector3();
  const right = new Vector3();
  const up = new Vector3();
  const centre = new Vector3();
  const texel = shadow ? (2 * shadow.radius) / shadow.mapSize : 0;

  const follow = (focus: Vector3) => {
    dir.copy(towardSun.value).normalize();
    right.set(0, 1, 0).cross(dir).normalize();
    up.copy(dir).cross(right).normalize();
    centre.copy(focus);
    if (texel > 0) {
      const x = Math.round(centre.dot(right) / texel) * texel;
      const y = Math.round(centre.dot(up) / texel) * texel;
      const z = centre.dot(dir);
      centre.copy(right).multiplyScalar(x).addScaledVector(up, y).addScaledVector(dir, z);
    }
    sun.target.position.copy(centre);
    sun.position.copy(centre).addScaledVector(dir, SUN_DISTANCE);
    sun.target.updateMatrixWorld();
  };
  follow(new Vector3());

  return {
    sun,
    hemi,
    shadowRadius: shadow?.radius ?? 0,
    follow,
    dispose: () => {
      scene.remove(sun, sun.target, hemi);
      sun.dispose();
      hemi.dispose();
    },
  };
}
