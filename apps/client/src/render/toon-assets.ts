// Builds toon character geometry from glTF primitives (lead-anime.glb contract) plus the procedural weapon.
// Owner: technical artist #5 (toon). Contract and attribute layout: docs/tech/toon.md §3.
import {
  BufferAttribute,
  BufferGeometry,
  Color,
  Matrix3,
  Vector3,
  type Bone,
  type Matrix4,
  type Mesh,
  type MeshStandardMaterial,
  type NodeMaterial,
  type Texture,
} from 'three/webgpu';
import {
  MAX_TOON_TEXTURES,
  TOON_GROUP,
  TOON_LOOK,
  createToonMaterial,
  createToonOutlineMaterial,
  shadeTint,
  type FaceSdf,
  type ToonGroup,
} from './toon-material';

const TOON_NAME = /^toon_(skin|face|eye|brow|hair|cloth|leather|metal|jade)(?:_|$)/;
const LEGACY_NAME: [RegExp, ToonGroup][] = [
  [/^skin/, 'skin'],
  [/^outfit/, 'cloth'],
  [/^hair/, 'hair'],
];

export function toonGroupOf(materialName: string): ToonGroup | null {
  const m = TOON_NAME.exec(materialName);
  if (m) return m[1] as ToonGroup;
  return LEGACY_NAME.find(([re]) => re.test(materialName))?.[1] ?? null;
}

export const isToonAsset = (materialNames: readonly string[]): boolean => materialNames.some((n) => TOON_NAME.test(n));

export interface ToonPrimitive {
  mesh: Mesh;
  /** Maps the primitive's stored positions to rest (bind) space: dequantization or the node's world matrix. */
  toRest: Matrix4;
  group: ToonGroup;
}

export interface ToonBuildOptions {
  /** Assets without a `toon_face` primitive: Head-dominant skin becomes face with ellipsoid-fitted normals. */
  faceFromHead?: { bones: readonly Bone[] };
  /** Face normals for assets whose face normals were not transferred from an ellipsoid (lookdev samples). */
  ellipsoidFace?: boolean;
  /** Blend of hair shading normals toward the welded outline normal, for strand cards with noisy normals. */
  hairSmoothing?: number;
  skinned: boolean;
}

interface Part {
  position: Float32Array;
  normal: Float32Array;
  outline: Float32Array | null;
  uv: Float32Array;
  toon: Float32Array;
  shade: Float32Array;
  color: Float32Array;
  glow: Float32Array;
  skinIndex: Uint32Array | null;
  skinWeight: Float32Array | null;
  index: ArrayLike<number>;
}

export class TextureSlots {
  readonly maps: Texture[] = [];
  private readonly keys: string[] = [];

  slot(map: Texture | null | undefined): number {
    if (!map) return -1;
    const key = `${map.source.uuid}:${map.wrapS}:${map.wrapT}:${map.flipY}`;
    let i = this.keys.indexOf(key);
    if (i < 0) {
      i = this.keys.length;
      this.keys.push(key);
      this.maps.push(map);
    }
    return i;
  }
}

function readPart(prim: ToonPrimitive, slots: TextureSlots, skinned: boolean): Part {
  const g = prim.mesh.geometry;
  const material = prim.mesh.material as MeshStandardMaterial;
  const pos = g.getAttribute('position');
  const nrm = g.getAttribute('normal');
  const tex = g.getAttribute('uv');
  const col = g.getAttribute('color');
  const outlineAttr = g.getAttribute('_xm_outline');
  const count = pos.count;
  const normalMatrix = new Matrix3().getNormalMatrix(prim.toRest);
  const position = new Float32Array(count * 3);
  const normal = new Float32Array(count * 3);
  const outline = outlineAttr ? new Float32Array(count * 3) : null;
  const uv = new Float32Array(count * 2);
  const toon = new Float32Array(count * 4);
  const shade = new Float32Array(count * 3);
  const color = new Float32Array(count * 3);
  const glow = new Float32Array(count * 2);
  const look = TOON_LOOK[prim.group];
  const tint = shadeTint(prim.group, material.userData?.shade);
  const base = material.color ?? new Color(1, 1, 1);
  const slot = slots.slot(material.map);
  const cutout = material.alphaTest > 0 || material.transparent || prim.group === 'hair' || prim.group === 'brow' ? 1 : 0;
  const p = new Vector3();
  for (let v = 0; v < count; v++) {
    p.fromBufferAttribute(pos, v).applyMatrix4(prim.toRest);
    position.set([p.x, p.y, p.z], v * 3);
    p.fromBufferAttribute(nrm, v).applyMatrix3(normalMatrix).normalize();
    normal.set([p.x, p.y, p.z], v * 3);
    if (outline && outlineAttr) {
      p.fromBufferAttribute(outlineAttr, v).applyMatrix3(normalMatrix).normalize();
      outline.set([p.x, p.y, p.z], v * 3);
    }
    if (tex) uv.set([tex.getX(v), tex.getY(v)], v * 2);
    toon.set([TOON_GROUP[prim.group], slot, cutout, col ? col.getX(v) : look.outline], v * 4);
    shade.set([tint.r, tint.g, tint.b], v * 3);
    color.set([base.r, base.g, base.b], v * 3);
  }
  let skinIndex: Uint32Array | null = null;
  let skinWeight: Float32Array | null = null;
  if (skinned) {
    const si = g.getAttribute('skinIndex');
    const sw = g.getAttribute('skinWeight');
    skinIndex = new Uint32Array(count * 4);
    skinWeight = new Float32Array(count * 4);
    for (let v = 0; v < count; v++) {
      for (let k = 0; k < 4; k++) {
        skinIndex[v * 4 + k] = si.getComponent(v, k);
        skinWeight[v * 4 + k] = sw.getComponent(v, k);
      }
    }
  }
  const index = g.index ? (g.index.array as ArrayLike<number>) : Array.from({ length: count }, (_, i) => i);
  return { position, normal, outline, uv, toon, shade, color, glow, skinIndex, skinWeight, index };
}

/** Converts the procedural sword and scabbard (vertex `color` / `surf`, see character-geometry.ts) to toon attributes. */
export function weaponPart(g: BufferGeometry): Part {
  const pos = g.getAttribute('position');
  const surf = g.getAttribute('surf');
  const col = g.getAttribute('color');
  const count = pos.count;
  const toon = new Float32Array(count * 4);
  const shade = new Float32Array(count * 3);
  const glow = new Float32Array(count * 2);
  for (let v = 0; v < count; v++) {
    const metal = surf.getY(v);
    const glowMask = surf.getZ(v);
    const group: ToonGroup = metal > 0.5 ? 'metal' : glowMask > 0 ? 'jade' : 'leather';
    const tint = shadeTint(group);
    toon.set([TOON_GROUP[group], -1, 0, TOON_LOOK.weapon.outline], v * 4);
    shade.set([tint.r, tint.g, tint.b], v * 3);
    glow.set([glowMask, surf.getW(v) < -0.5 ? 1 : 0], v * 2);
  }
  return {
    position: Float32Array.from(pos.array as ArrayLike<number>),
    normal: Float32Array.from(g.getAttribute('normal').array as ArrayLike<number>),
    outline: null,
    uv: new Float32Array(count * 2),
    toon,
    shade,
    color: Float32Array.from(col.array as ArrayLike<number>),
    glow,
    skinIndex: Uint32Array.from(g.getAttribute('skinIndex').array as ArrayLike<number>),
    skinWeight: Float32Array.from(g.getAttribute('skinWeight').array as ArrayLike<number>),
    index: g.index ? (g.index.array as ArrayLike<number>) : Array.from({ length: count }, (_, i) => i),
  };
}

function dominantBone(part: Part, v: number): number {
  const si = part.skinIndex!;
  const sw = part.skinWeight!;
  let best = 0;
  for (let k = 1; k < 4; k++) if (sw[v * 4 + k]! > sw[v * 4 + best]!) best = k;
  return si[v * 4 + best]!;
}

function markFace(part: Part, bones: readonly Bone[]): boolean {
  let any = false;
  const tint = shadeTint('face');
  for (let v = 0; v < part.toon.length / 4; v++) {
    if (part.toon[v * 4] !== TOON_GROUP.skin || bones[dominantBone(part, v)]?.name !== 'Head') continue;
    part.toon[v * 4] = TOON_GROUP.face;
    part.toon[v * 4 + 3] = TOON_LOOK.face.outline;
    part.shade.set([tint.r, tint.g, tint.b], v * 3);
    any = true;
  }
  return any;
}

const groupOf = (part: Part, v: number) => part.toon[v * 4]!;

function ellipsoidFaceNormals(parts: Part[]): void {
  const lo = new Vector3(Infinity, Infinity, Infinity);
  const hi = new Vector3(-Infinity, -Infinity, -Infinity);
  const p = new Vector3();
  for (const part of parts) {
    for (let v = 0; v < part.toon.length / 4; v++) {
      if (groupOf(part, v) !== TOON_GROUP.face) continue;
      p.fromArray(part.position, v * 3);
      lo.min(p);
      hi.max(p);
    }
  }
  if (lo.x > hi.x) return;
  const centre = lo.clone().add(hi).multiplyScalar(0.5);
  const radii = hi.clone().sub(lo).multiplyScalar(0.5);
  centre.z -= radii.z * FACE_CENTRE_BACK;
  radii.z *= 1 + FACE_CENTRE_BACK;
  for (const part of parts) {
    for (let v = 0; v < part.toon.length / 4; v++) {
      if (groupOf(part, v) !== TOON_GROUP.face) continue;
      p.fromArray(part.position, v * 3).sub(centre).divide(radii).divide(radii).normalize();
      part.normal.set([p.x, p.y, p.z], v * 3);
    }
  }
}

const FACE_CENTRE_BACK = 0.35;
const WELD = 1e-4;

function weldedNormals(parts: Part[]): void {
  const sums = new Map<string, Vector3>();
  const key = (part: Part, v: number) =>
    `${Math.round(part.position[v * 3]! / WELD)},${Math.round(part.position[v * 3 + 1]! / WELD)},${Math.round(part.position[v * 3 + 2]! / WELD)}`;
  const n = new Vector3();
  for (const part of parts) {
    if (part.outline) continue;
    for (let v = 0; v < part.position.length / 3; v++) {
      const k = key(part, v);
      const s = sums.get(k) ?? sums.set(k, new Vector3()).get(k)!;
      s.add(n.fromArray(part.normal, v * 3));
    }
  }
  for (const part of parts) {
    if (part.outline) continue;
    part.outline = new Float32Array(part.normal.length);
    for (let v = 0; v < part.position.length / 3; v++) {
      const s = sums.get(key(part, v))!;
      n.copy(s).normalize();
      part.outline.set(s.lengthSq() > 1e-8 ? [n.x, n.y, n.z] : [part.normal[v * 3]!, part.normal[v * 3 + 1]!, part.normal[v * 3 + 2]!], v * 3);
    }
  }
}

function smoothHair(parts: Part[], amount: number): void {
  const n = new Vector3();
  const o = new Vector3();
  for (const part of parts) {
    for (let v = 0; v < part.normal.length / 3; v++) {
      if (groupOf(part, v) !== TOON_GROUP.hair) continue;
      n.fromArray(part.normal, v * 3).lerp(o.fromArray(part.outline!, v * 3), amount).normalize();
      part.normal.set([n.x, n.y, n.z], v * 3);
    }
  }
}

function merge(parts: Part[], skinned: boolean): { geometry: BufferGeometry; outline: Float32Array } {
  const vCount = parts.reduce((s, p) => s + p.position.length / 3, 0);
  const iCount = parts.reduce((s, p) => s + p.index.length, 0);
  const cat = <T extends Float32Array | Uint32Array>(Arr: new (n: number) => T, size: number, pick: (p: Part) => ArrayLike<number> | null): T => {
    const out = new Arr(vCount * size);
    let off = 0;
    for (const p of parts) {
      const src = pick(p);
      if (src) out.set(src, off);
      off += (p.position.length / 3) * size;
    }
    return out;
  };
  const g = new BufferGeometry();
  g.setAttribute('position', new BufferAttribute(cat(Float32Array, 3, (p) => p.position), 3));
  g.setAttribute('normal', new BufferAttribute(cat(Float32Array, 3, (p) => p.normal), 3));
  g.setAttribute('uv', new BufferAttribute(cat(Float32Array, 2, (p) => p.uv), 2));
  g.setAttribute('toon', new BufferAttribute(cat(Float32Array, 4, (p) => p.toon), 4));
  g.setAttribute('shade', new BufferAttribute(cat(Float32Array, 3, (p) => p.shade), 3));
  g.setAttribute('color', new BufferAttribute(cat(Float32Array, 3, (p) => p.color), 3));
  g.setAttribute('glow', new BufferAttribute(cat(Float32Array, 2, (p) => p.glow), 2));
  if (skinned) {
    g.setAttribute('skinIndex', new BufferAttribute(cat(Uint32Array, 4, (p) => p.skinIndex), 4));
    g.setAttribute('skinWeight', new BufferAttribute(cat(Float32Array, 4, (p) => p.skinWeight), 4));
  }
  const index = vCount > 65535 ? new Uint32Array(iCount) : new Uint16Array(iCount);
  let io = 0;
  let vo = 0;
  for (const p of parts) {
    for (let i = 0; i < p.index.length; i++) index[io++] = p.index[i]! + vo;
    vo += p.position.length / 3;
  }
  g.setIndex(new BufferAttribute(index, 1));
  g.computeBoundingSphere();
  g.computeBoundingBox();
  return { geometry: g, outline: cat(Float32Array, 3, (p) => p.outline) };
}

/** Same buffers as the body except `normal`, which carries the outline normal so skinning moves it. */
export function outlineGeometry(body: BufferGeometry, outlineNormals: Float32Array): BufferGeometry {
  const g = new BufferGeometry();
  for (const [name, attr] of Object.entries(body.attributes)) if (name !== 'normal') g.setAttribute(name, attr);
  g.setAttribute('normal', new BufferAttribute(outlineNormals, 3));
  g.setIndex(body.index);
  g.boundingSphere = body.boundingSphere;
  g.boundingBox = body.boundingBox;
  return g;
}

export interface ToonLevel {
  geometry: BufferGeometry;
  outline: BufferGeometry | null;
}

export interface ToonBody {
  levels: ToonLevel[];
  maps: Texture[];
  material: NodeMaterial;
  outlineMaterial: NodeMaterial;
}

function faceSdfOf(prims: readonly ToonPrimitive[]): FaceSdf | undefined {
  const face = prims.find((p) => p.group === 'face' && (p.mesh.material as MeshStandardMaterial).aoMap);
  if (!face) return undefined;
  const material = face.mesh.material as MeshStandardMaterial;
  const axisU = material.userData.faceSdfAxisU;
  if (typeof axisU !== 'number') console.warn('[toon] toon_face has an SDF map but no extras.faceSdfAxisU; assuming 0.5');
  return { map: material.aoMap!, axisU: typeof axisU === 'number' ? axisU : 0.5 };
}

export function buildToonBody(levels: readonly ToonPrimitive[][], extra: readonly BufferGeometry[], o: ToonBuildOptions): ToonBody {
  const slots = new TextureSlots();
  const built = levels.map((prims, level) => {
    const parts = [...prims.map((prim) => readPart(prim, slots, o.skinned)), ...(o.skinned ? extra.map(weaponPart) : [])];
    const head = o.faceFromHead && parts.map((part) => markFace(part, o.faceFromHead!.bones)).some(Boolean);
    if (head || o.ellipsoidFace) ellipsoidFaceNormals(parts);
    const near = level === 0;
    if (near || (o.hairSmoothing ?? 0) > 0) weldedNormals(parts);
    if (o.hairSmoothing) smoothHair(parts, o.hairSmoothing);
    const { geometry, outline } = merge(parts, o.skinned);
    return { geometry, outline: near ? outlineGeometry(geometry, outline) : null };
  });
  const faceSdf = faceSdfOf(levels[0] ?? []);
  const textures = slots.maps.length + (faceSdf ? 1 : 0);
  if (textures > MAX_TOON_TEXTURES) {
    throw new Error(`toon: ${textures} distinct textures (base colour + face SDF); atlas them to at most ${MAX_TOON_TEXTURES}`);
  }
  return {
    levels: built,
    maps: slots.maps,
    material: createToonMaterial(slots.maps, faceSdf),
    outlineMaterial: createToonOutlineMaterial(slots.maps),
  };
}
