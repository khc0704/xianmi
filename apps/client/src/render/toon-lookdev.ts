// Lookdev-only: shows a static glTF / VRM sample (e.g. a VRoid CC0 model) with the toon materials.
// Owner: technical artist #5 (toon). Not imported by the game. See docs/tech/toon.md §8.
import { Group, Mesh, Vector4, type Material, type MeshStandardMaterial, type Texture } from 'three/webgpu';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { FX_KEY, GLOW_KEY } from './character-material';
import { HEAD_KEY, MAX_TOON_TEXTURES, type ToonGroup } from './toon-material';
import { buildToonBody, type ToonPrimitive } from './toon-assets';

const VROID_GROUPS: [RegExp, ToonGroup][] = [
  [/Eye(Highlight|Iris|White|Extra)/, 'eye'],
  [/Face(Brow|Eyelash|Eyeline|Mouth)/, 'brow'],
  [/Face_\d+_SKIN/, 'face'],
  [/_SKIN/, 'skin'],
  [/HAIR/, 'hair'],
  [/CLOTH/, 'cloth'],
];

const groupOf = (name: string): ToonGroup | null => VROID_GROUPS.find(([re]) => re.test(name))?.[1] ?? null;

function batches(prims: ToonPrimitive[]): ToonPrimitive[][] {
  const out: { prims: ToonPrimitive[]; maps: Set<Texture> }[] = [];
  const ordered = [...prims].sort((a, b) => Number(b.group === 'face') - Number(a.group === 'face'));
  for (const prim of ordered) {
    const map = (prim.mesh.material as MeshStandardMaterial).map;
    let batch = out.find((b) => !map || b.maps.has(map) || b.maps.size < MAX_TOON_TEXTURES);
    if (!batch) out.push((batch = { prims: [], maps: new Set() }));
    batch.prims.push(prim);
    if (map) batch.maps.add(map);
  }
  return out.map((b) => b.prims);
}

export async function loadStaticToon(url: string): Promise<Group> {
  const gltf = await new GLTFLoader().loadAsync(url);
  gltf.scene.updateMatrixWorld(true);
  const prims: ToonPrimitive[] = [];
  gltf.scene.traverse((o) => {
    const mesh = o as Mesh;
    if (!mesh.isMesh) return;
    const group = groupOf((mesh.material as Material).name);
    if (group) prims.push({ mesh, toRest: mesh.matrixWorld.clone(), group });
  });
  const root = new Group();
  root.name = 'toon-static';
  const holder = new Group();
  holder.rotation.y = Math.PI;
  root.add(holder);
  const fx = new Vector4(0, 0, 0, 0.37);
  const glow = new Vector4(1, 1, 0, 0);
  const headLook = new Vector4(0, 1, 1, 0);
  for (const batch of batches(prims)) {
    const body = buildToonBody([batch], [], { skinned: false, ellipsoidFace: true, hairSmoothing: 0.6 });
    const level = body.levels[0]!;
    const meshes = [new Mesh(level.geometry, body.material), new Mesh(level.outline!, body.outlineMaterial)];
    meshes[0]!.castShadow = true;
    meshes[0]!.receiveShadow = true;
    meshes[1]!.userData.castShadow = false;
    for (const m of meshes) {
      m.userData[FX_KEY] = fx;
      m.userData[GLOW_KEY] = glow;
      m.userData[HEAD_KEY] = headLook;
      holder.add(m);
    }
  }
  return root;
}
