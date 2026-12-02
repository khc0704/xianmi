import {
  Box3,
  DynamicDrawUsage,
  InstancedBufferAttribute,
  InstancedMesh,
  Matrix4,
  Mesh,
  MeshBasicNodeMaterial,
  PlaneGeometry,
  Quaternion,
  Vector3,
  type Material,
  type Object3D,
  type Scene,
} from 'three/webgpu';
import { float, instancedBufferAttribute, length, uv, vec3 } from 'three/tsl';
import { towardSun } from './context';
import { applyTransparentMRT } from './materials';

export interface ContactShadows {
  readonly mesh: InstancedMesh;
  update(scene: Scene, dt: number): void;
  dispose(): void;
}

interface Actor {
  radius: number;
  checkedAt: number;
}

const MAX_ACTORS = 64;
const RESCAN_SECONDS = 1;
const SUN_OFFSET = 0.45;

const isOpaque = (m: Material | Material[]) => (Array.isArray(m) ? m : [m]).every((x) => !x.transparent);

export function createContactShadows(strength: number, castShadows: boolean, ignore: Set<Object3D>): ContactShadows {
  const geo = new PlaneGeometry(2, 2);
  geo.rotateX(-Math.PI / 2);
  const fadeAttr = new InstancedBufferAttribute(new Float32Array(MAX_ACTORS), 1);
  fadeAttr.setUsage(DynamicDrawUsage);
  const fade = instancedBufferAttribute<'float'>(fadeAttr, 'float');

  const material = new MeshBasicNodeMaterial();
  material.name = 'contact-shadow';
  material.transparent = true;
  material.depthWrite = false;
  material.polygonOffset = true;
  material.polygonOffsetFactor = -2;
  material.polygonOffsetUnits = -2;
  const falloff = float(1).sub(length(uv().sub(0.5).mul(2))).mul(1.5).clamp(0, 1);
  material.colorNode = vec3(0.04, 0.06, 0.05);
  material.opacityNode = falloff.mul(falloff).mul(float(3).sub(falloff.mul(2))).mul(fade).mul(strength);
  applyTransparentMRT(material);

  const mesh = new InstancedMesh(geo, material, MAX_ACTORS);
  mesh.name = 'contact-shadows';
  mesh.instanceMatrix.setUsage(DynamicDrawUsage);
  mesh.frustumCulled = false;
  mesh.renderOrder = 1;
  mesh.count = 0;

  const actors = new WeakMap<Object3D, Actor>();
  const box = new Box3();
  const size = new Vector3();
  const pos = new Vector3();
  const scale = new Vector3();
  const q = new Quaternion();
  const m = new Matrix4();
  let clock = 0;

  const inspect = (root: Object3D): Actor | null => {
    let solid = false;
    root.traverse((o) => {
      const mesh = o as Mesh;
      if (!mesh.isMesh || !o.visible || !isOpaque(mesh.material)) return;
      solid = true;
      if (castShadows && o.userData.castShadow !== false) mesh.castShadow = true;
    });
    if (!solid) return null;
    box.setFromObject(root, false).getSize(size);
    const radius = Math.min(2.5, Math.max(0.95, Math.max(size.x, size.z) * 0.9));
    return { radius, checkedAt: clock };
  };

  return {
    mesh,
    update: (scene, dt) => {
      clock += dt;
      let n = 0;
      for (const root of scene.children) {
        if (n >= MAX_ACTORS || ignore.has(root) || root === mesh || !root.visible || (root as { isLight?: boolean }).isLight) continue;
        let actor = actors.get(root) ?? null;
        if (!actor || clock - actor.checkedAt > RESCAN_SECONDS) {
          actor = inspect(root);
          if (actor) actors.set(root, actor);
          else actors.delete(root);
        }
        if (!actor) continue;
        root.getWorldPosition(pos);
        const lift = Math.max(0, pos.y);
        const k = Math.max(0, 1 - lift / 4);
        if (k <= 0) continue;
        const r = actor.radius * (1 + lift * 0.15);
        pos.x -= towardSun.value.x * SUN_OFFSET;
        pos.z -= towardSun.value.z * SUN_OFFSET;
        mesh.setMatrixAt(n, m.compose(pos.setY(0.03), q, scale.set(r, 1, r)));
        fadeAttr.setX(n, k);
        n++;
      }
      mesh.count = n;
      mesh.instanceMatrix.needsUpdate = true;
      fadeAttr.needsUpdate = true;
    },
    dispose: () => {
      geo.dispose();
      material.dispose();
    },
  };
}
