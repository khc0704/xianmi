import {
  BufferAttribute,
  EquirectangularReflectionMapping,
  LinearMipmapLinearFilter,
  Matrix4,
  NoColorSpace,
  RepeatWrapping,
  SRGBColorSpace,
  TextureLoader,
  type BufferGeometry,
  type DataTexture,
  type Material,
  type Mesh,
  type Texture,
} from 'three/webgpu';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { HDRLoader } from 'three/addons/loaders/HDRLoader.js';
import { MeshoptDecoder } from 'three/addons/libs/meshopt_decoder.module.js';

export type TextureSetId =
  | 'leafy_grass'
  | 'aerial_grass_rock'
  | 'grass_path_2'
  | 'rocky_terrain_02'
  | 'monastery_stone_floor'
  | 'marble_01'
  | 'japanese_stone_wall'
  | 'rock_face_03'
  | 'mossy_rock'
  | 'grey_roof_tiles_02'
  | 'dark_wooden_planks';

export type SpriteAtlasId = 'meadow_atlas';

export type ModelId =
  | 'rock_moss_set_01'
  | 'rock_moss_set_02'
  | 'rock_07'
  | 'rock_09'
  | 'stone_01'
  | 'rock_face_01'
  | 'shrub_03'
  | 'shrub_04'
  | 'fern_02'
  | 'wooden_lantern_01'
  | 'stone_fire_pit'
  | 'chinese_tea_table'
  | 'chinese_stool'
  | 'ceramic_vase_01'
  | 'tree_stump_01';

export interface PbrMaps {
  diff: Texture;
  nor: Texture;
  arm: Texture;
}

export interface ModelPart {
  geometry: BufferGeometry;
  material: Material;
}

const BASE = `${import.meta.env.BASE_URL}assets`;
const textureLoader = new TextureLoader();
const textureSets = new Map<TextureSetId, Promise<PbrMaps>>();
const models = new Map<ModelId, Promise<ModelPart[]>>();

function loadTexture(url: string, srgb: boolean): Promise<Texture> {
  return textureLoader.loadAsync(url).then((t) => {
    t.colorSpace = srgb ? SRGBColorSpace : NoColorSpace;
    t.wrapS = RepeatWrapping;
    t.wrapT = RepeatWrapping;
    t.minFilter = LinearMipmapLinearFilter;
    t.anisotropy = 8;
    t.needsUpdate = true;
    return t;
  });
}

export function loadTextureSet(id: TextureSetId): Promise<PbrMaps> {
  let p = textureSets.get(id);
  if (!p) {
    const dir = `${BASE}/textures/${id}`;
    p = Promise.all([
      loadTexture(`${dir}/diff.webp`, true),
      loadTexture(`${dir}/nor.webp`, false),
      loadTexture(`${dir}/arm.webp`, false),
    ]).then(([diff, nor, arm]) => ({ diff, nor, arm }));
    textureSets.set(id, p);
  }
  return p;
}

const spriteAtlases = new Map<SpriteAtlasId, Promise<Texture>>();

export function loadSpriteAtlas(id: SpriteAtlasId): Promise<Texture> {
  let p = spriteAtlases.get(id);
  if (!p) {
    p = loadTexture(`${BASE}/textures/${id}/diff.webp`, true);
    spriteAtlases.set(id, p);
  }
  return p;
}

let gltfLoader: GLTFLoader | null = null;

function dequantized(geometry: BufferGeometry): BufferGeometry {
  for (const name of Object.keys(geometry.attributes)) {
    const a = geometry.getAttribute(name);
    if (a instanceof BufferAttribute && a.array instanceof Float32Array) continue;
    const n = a.itemSize;
    const out = new Float32Array(a.count * n);
    for (let i = 0; i < a.count; i++) {
      out[i * n] = a.getX(i);
      if (n > 1) out[i * n + 1] = a.getY(i);
      if (n > 2) out[i * n + 2] = a.getZ(i);
      if (n > 3) out[i * n + 3] = a.getW(i);
    }
    geometry.setAttribute(name, new BufferAttribute(out, n));
  }
  return geometry;
}

export function loadModel(id: ModelId): Promise<ModelPart[]> {
  let p = models.get(id);
  if (!p) {
    gltfLoader ??= new GLTFLoader().setMeshoptDecoder(MeshoptDecoder);
    p = gltfLoader.loadAsync(`${BASE}/models/${id}.glb`).then((gltf) => {
      gltf.scene.updateMatrixWorld(true);
      const parts: ModelPart[] = [];
      const m = new Matrix4();
      gltf.scene.traverse((o) => {
        const mesh = o as Mesh;
        if (!mesh.isMesh) return;
        const geometry = dequantized(mesh.geometry.clone()).applyMatrix4(m.copy(mesh.matrixWorld));
        parts.push({ geometry, material: Array.isArray(mesh.material) ? mesh.material[0]! : mesh.material });
      });
      return parts;
    });
    models.set(id, p);
  }
  return p;
}

let hdr: Promise<DataTexture> | null = null;

export function loadSkyHdr(): Promise<DataTexture> {
  hdr ??= new HDRLoader().loadAsync(`${BASE}/hdri/kloofendal_48d_partly_cloudy_puresky_1k.hdr`).then((t) => {
    t.mapping = EquirectangularReflectionMapping;
    return t;
  });
  return hdr;
}
