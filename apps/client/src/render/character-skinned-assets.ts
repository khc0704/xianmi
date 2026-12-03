// Loads the derived Quaternius rig (characters/cultivator.glb), dresses it as the cultivator and prepares its clips.
// Owner: technical artist #2 (creatures). See docs/tech/creatures.md §5.
import {
  AnimationClip,
  Bone,
  BufferAttribute,
  BufferGeometry,
  Group,
  Matrix4,
  Skeleton,
  SkinnedMesh,
  Vector3,
  type KeyframeTrack,
  type MeshBasicNodeMaterial,
  type MeshStandardMaterial,
  type NodeMaterial,
  type Object3D,
} from 'three/webgpu';
import { GLTFLoader, type GLTF } from 'three/addons/loaders/GLTFLoader.js';
import { MeshoptDecoder } from 'three/addons/libs/meshopt_decoder.module.js';
import { mergeParts, paintBy, type Vec3 } from './character-geometry';
import { createFxGeometry, createFxMaterial, type CreatureFxOptions } from './character-material';
import { CULTIVATOR_PALETTE, HERO_GROUP, createCultivatorMaterial, createHeroMaterial, type TextureSet } from './character-model';
import { BACK_HILT, NECK_Y, bodyInflation, bodySurface, dressParts, weaponParts, type DressRig } from './character-skinned-dress';
import { buildToonBody, isToonAsset, toonGroupOf, type ToonPrimitive } from './toon-assets';

export const CLIPS = [
  'Idle_Loop',
  'Sword_Idle',
  'Walk_Loop',
  'Jog_Fwd_Loop',
  'Roll',
  'Hit_Chest',
  'Hit_Head',
  'Death01',
  'Spell_Simple_Enter',
  'Spell_Simple_Shoot',
  'Spell_Simple_Exit',
  'Sword_Regular_A',
  'Sword_Regular_A_Rec',
  'Sword_Regular_B',
  'Sword_Regular_B_Rec',
  'Sword_Regular_C',
  'Sword_Dash_RM',
  'Hit_Knockback',
  'NinjaJump_Idle_Loop',
  'Zombie_Idle_Loop',
] as const;
export type ClipName = (typeof CLIPS)[number] | 'Fly';

const UPPER_BODY = /^(spine_02|spine_03|neck_01|Head|clavicle_|upperarm_|lowerarm_|hand_|thumb_|index_|middle_|ring_|pinky_)/;
export const BODY_NAME = 'cultivator-body';

export const CULTIVATOR_FX: CreatureFxOptions = {
  name: 'creature-cultivator-fx',
  shadowRadius: 0.5,
  shadowAlpha: 0.32,
  runeOrbit: 0.42,
  runeHeight: 2.1,
  runeSize: 0.12,
};

export interface ClothTuning {
  follow: number;
  followForward: number;
  limit: number;
  limitForward: number;
  tuck: number;
}

const DRESS_CLOTH: ClothTuning = { follow: 0.6, followForward: 0.6, limit: 0.8, limitForward: 0.8, tuck: 0.35 };
const GARMENT_CLOTH: ClothTuning = { follow: 0.92, followForward: 0.95, limit: 1.7, limitForward: 1.9, tuck: 0 };

export interface OutlineTemplate {
  readonly geometry: BufferGeometry;
  readonly material: NodeMaterial;
}

export interface CultivatorTemplate {
  readonly root: Group;
  readonly clips: ReadonlyMap<ClipName, AnimationClip>;
  readonly geometry: BufferGeometry;
  readonly lods: readonly BufferGeometry[];
  readonly material: NodeMaterial;
  /** Inverted-hull outline for LOD0 (toon heroes only). */
  readonly outline: OutlineTemplate | null;
  readonly cloth: ClothTuning;
  readonly fx: BufferGeometry;
  readonly fxMat: MeshBasicNodeMaterial;
  readonly triangles: number;
  readonly stride: number;
  readonly backHilt: Vec3;
}

const URL_BASE = `${import.meta.env.BASE_URL}assets/characters/`;
const HERO_NAME = /^[a-z0-9_-]+$/;

export interface HeroChoice {
  /** File under assets/characters/ without `.glb`; null = the mannequin cultivator. */
  file: string | null;
  toon: boolean;
}

export const DEFAULT_HERO: HeroChoice = { file: 'lead-anime', toon: true };
const MANNEQUIN: HeroChoice = { file: null, toon: false };
const HERO_ALIASES: Record<string, HeroChoice> = { anime: DEFAULT_HERO, mannequin: MANNEQUIN };

export function heroFromUrl(): HeroChoice {
  if (typeof location === 'undefined') return DEFAULT_HERO;
  const q = new URLSearchParams(location.search);
  const name = q.get('hero');
  if (!name || !HERO_NAME.test(name)) return DEFAULT_HERO;
  return HERO_ALIASES[name] ?? { file: name, toon: q.get('toon') === '1' };
}

const pending = new Map<string, Promise<CultivatorTemplate>>();
const ready = new Map<string, CultivatorTemplate>();

/** Without an argument: the hero chosen by `?hero=` (see docs/tech/toon.md §2). */
export function loadCultivatorTemplate(choice: HeroChoice = heroFromUrl()): Promise<CultivatorTemplate> {
  const key = `${choice.file ?? ''}:${choice.toon}`;
  let p = pending.get(key);
  if (!p) {
    const loader = new GLTFLoader();
    loader.setMeshoptDecoder(MeshoptDecoder);
    const { file } = choice;
    p = Promise.all([
      loader.loadAsync(`${URL_BASE}cultivator.glb`),
      file ? loader.loadAsync(`${URL_BASE}${file}.glb`) : Promise.resolve(null),
    ]).then(([gltf, heroGltf]) => {
      const tpl = heroGltf ? buildHeroTemplate(gltf, heroGltf, choice.toon) : buildTemplate(gltf);
      ready.set(key, tpl);
      return tpl;
    });
    pending.set(key, p);
    p.catch(() => pending.delete(key));
  }
  return p;
}

export function disposeCultivatorTemplate(): void {
  for (const tpl of ready.values()) {
    tpl.geometry.dispose();
    for (const g of tpl.lods) g.dispose();
    tpl.material.dispose();
    tpl.outline?.geometry.dispose();
    tpl.outline?.material.dispose();
    tpl.fx.dispose();
    tpl.fxMat.dispose();
  }
  ready.clear();
  pending.clear();
}

const FINGER = /^(index|middle|pinky|ring|thumb)_/;

function findSkinned(root: Object3D): SkinnedMesh[] {
  const out: SkinnedMesh[] = [];
  root.traverse((o) => {
    if ((o as SkinnedMesh).isSkinnedMesh) out.push(o as SkinnedMesh);
  });
  return out;
}

function bodyGeometry(meshes: SkinnedMesh[], bones: Bone[], dequant: (mesh: SkinnedMesh) => Matrix4): BufferGeometry[] {
  const parts: BufferGeometry[] = [];
  const p = new Vector3();
  const n = new Vector3();
  for (const mesh of meshes) {
    const toRest = dequant(mesh);
    const g = mesh.geometry;
    const pos = g.getAttribute('position');
    const nrm = g.getAttribute('normal');
    const si = g.getAttribute('skinIndex');
    const sw = g.getAttribute('skinWeight');
    const count = pos.count;
    const position = new Float32Array(count * 3);
    const normal = new Float32Array(count * 3);
    const skinIndex = new Uint32Array(count * 4);
    const skinWeight = new Float32Array(count * 4);
    const dominant: string[] = new Array<string>(count);
    for (let v = 0; v < count; v++) {
      let best = 0;
      let bestW = -1;
      for (let k = 0; k < 4; k++) {
        const w = sw.getComponent(v, k);
        const j = si.getComponent(v, k);
        skinIndex[v * 4 + k] = j;
        skinWeight[v * 4 + k] = w;
        if (w > bestW) {
          bestW = w;
          best = j;
        }
      }
      const bone = bones[best]!.name;
      dominant[v] = bone;
      p.fromBufferAttribute(pos, v).applyMatrix4(toRest);
      n.fromBufferAttribute(nrm, v).normalize();
      p.addScaledVector(n, bodyInflation(bone, p));
      position.set([p.x, p.y, p.z], v * 3);
      normal.set([n.x, n.y, n.z], v * 3);
    }
    const index = g.index!;
    const kept: number[] = [];
    for (let t = 0; t < index.count; t += 3) {
      const a = index.getX(t);
      const b = index.getX(t + 1);
      const c = index.getX(t + 2);
      if (FINGER.test(dominant[a]!) && FINGER.test(dominant[b]!) && FINGER.test(dominant[c]!)) continue;
      kept.push(a, b, c);
    }
    const out = new BufferGeometry();
    out.setAttribute('position', new BufferAttribute(position, 3));
    out.setAttribute('normal', new BufferAttribute(normal, 3));
    out.setAttribute('skinIndex', new BufferAttribute(skinIndex, 4));
    out.setAttribute('skinWeight', new BufferAttribute(skinWeight, 4));
    out.setIndex(kept);
    let v = 0;
    paintBy(out, (pp, nn) => bodySurface(dominant[v++]!, pp, nn));
    parts.push(out);
  }
  return parts;
}

function prepareClips(animations: AnimationClip[]): Map<ClipName, AnimationClip> {
  const out = new Map<ClipName, AnimationClip>();
  for (const clip of animations) out.set(clip.name as ClipName, clip);
  for (const name of CLIPS) if (!out.has(name)) throw new Error(`cultivator clip missing: ${name}`);
  out.set('Fly', flyClip(out.get('NinjaJump_Idle_Loop')!, out.get('Sword_Idle')!));
  return out;
}

function flyClip(upper: AnimationClip, lower: AnimationClip): AnimationClip {
  const bone = (t: KeyframeTrack) => t.name.slice(0, t.name.lastIndexOf('.'));
  const tracks = [
    ...upper.tracks.filter((t) => UPPER_BODY.test(bone(t))).map((t) => t.clone()),
    ...lower.tracks.filter((t) => !UPPER_BODY.test(bone(t))).map((t) => t.clone().scale(upper.duration / lower.duration)),
  ];
  return new AnimationClip('Fly', upper.duration, tracks);
}

function addBone(name: string, parent: Object3D, worldAt: Vec3): Bone {
  const b = new Bone();
  b.name = name;
  parent.updateWorldMatrix(true, false);
  const inv = new Matrix4().copy(parent.matrixWorld).invert();
  const local = new Matrix4().makeTranslation(worldAt[0], worldAt[1], worldAt[2]).premultiply(inv);
  local.decompose(b.position, b.quaternion, b.scale);
  parent.add(b);
  return b;
}

interface Rig {
  readonly root: Group;
  readonly bones: Bone[];
  readonly byName: Map<string, Object3D>;
  readonly dress: DressRig;
  readonly dequant: (mesh: SkinnedMesh) => Matrix4;
  readonly meshes: SkinnedMesh[];
  readonly levels: SkinnedMesh[][];
}

const LOD_NODE = /_lod(\d+)$/;

function levelOf(mesh: SkinnedMesh): number {
  const node = String(mesh.userData.name ?? mesh.parent?.userData.name ?? '');
  return Number(LOD_NODE.exec(node)?.[1] ?? 0);
}

const worldOf = (o: Object3D): Vec3 => {
  const p = o.getWorldPosition(new Vector3());
  return [p.x, p.y, p.z];
};

function rigFrom(gltf: GLTF, name: string): Rig {
  const scene = gltf.scene;
  scene.updateMatrixWorld(true);
  const meshes = findSkinned(scene);
  if (meshes.length === 0) throw new Error(`${name}: no skinned mesh`);
  const skeleton = meshes[0]!.skeleton;
  const bones = skeleton.bones.slice();
  const toRest = new Map(meshes.map((m) => [m, new Matrix4().multiplyMatrices(m.skeleton.bones[0]!.matrixWorld, m.skeleton.boneInverses[0]!)]));
  const dequant = (m: SkinnedMesh) => toRest.get(m)!;
  const levels: SkinnedMesh[][] = [];
  for (const m of meshes) (levels[levelOf(m)] ??= []).push(m);
  if (!levels.every(Boolean)) throw new Error(`${name}: LOD levels are not contiguous`);

  const armature = bones[0]!.parent ?? bones[0]!;
  const root = new Group();
  root.name = name;
  root.add(armature);
  root.updateMatrixWorld(true);

  const byName = new Map<string, Object3D>();
  armature.traverse((o) => byName.set(o.name, o));
  const pelvis = byName.get('pelvis')!;
  const head = byName.get('Head')!;
  const extra: Bone[] = [];
  const ensure = (bone: string, parent: Object3D, at: () => Vec3) => {
    if (byName.has(bone)) return;
    const b = addBone(bone, parent, at());
    byName.set(bone, b);
    extra.push(b);
  };
  ensure('sword', root, () => [0, 0, 0]);
  ensure('robe_f', pelvis, () => [0, 1.0, 0.1]);
  ensure('robe_b', pelvis, () => [0, 1.0, -0.1]);
  ensure('hair', head, () => [0, 1.7, -0.13]);
  ensure('skirt_l', pelvis, () => worldOf(byName.get('thigh_l')!));
  ensure('skirt_r', pelvis, () => worldOf(byName.get('thigh_r')!));
  root.updateMatrixWorld(true);

  const all = [...bones, ...extra];
  const index = new Map(all.map((b, i) => [b.name, i]));
  const dress: DressRig = {
    bone: (bone) => {
      const i = index.get(bone);
      if (i === undefined) throw new Error(`${name}: no bone ${bone}`);
      return i;
    },
    joint: (bone) => {
      const b = byName.get(bone);
      if (!b) throw new Error(`${name}: no joint ${bone}`);
      return worldOf(b);
    },
  };
  return { root, bones: all, byName, dress, dequant, meshes, levels };
}

function finishTemplate(
  rig: Rig,
  geometry: BufferGeometry,
  material: NodeMaterial,
  clips: Map<ClipName, AnimationClip>,
  stride: number,
  backHilt: Vec3,
  lods: BufferGeometry[] = [],
  cloth: ClothTuning = DRESS_CLOTH,
  outline: OutlineTemplate | null = null,
): CultivatorTemplate {
  const mesh = new SkinnedMesh(geometry, material);
  mesh.name = BODY_NAME;
  rig.root.add(mesh);
  rig.root.updateMatrixWorld(true);
  mesh.bind(new Skeleton(rig.bones), new Matrix4());
  for (const m of rig.meshes) {
    m.removeFromParent();
    m.geometry.dispose();
  }
  return {
    root: rig.root,
    clips,
    geometry,
    lods,
    material,
    outline,
    cloth,
    fx: createFxGeometry(CULTIVATOR_FX),
    fxMat: createFxMaterial(CULTIVATOR_FX),
    triangles: (geometry.index?.count ?? 0) / 3,
    stride,
    backHilt,
  };
}

function buildTemplate(gltf: GLTF): CultivatorTemplate {
  const rig = rigFrom(gltf, 'cultivator-rig');
  const geometry = mergeParts([...bodyGeometry(rig.levels[0]!, rig.bones, rig.dequant), ...dressParts(rig.dress)]);
  return finishTemplate(rig, geometry, createCultivatorMaterial(), prepareClips(gltf.animations), 1, BACK_HILT);
}

const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const add = (a: Vec3, b: Vec3): Vec3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const heroSurface = (group: number) => ({ color: '#ffffff', rough: 0.5, metal: 0, glow: 0, aux: group });
const HERO_SKIN = heroSurface(HERO_GROUP.skin);

function counterpart(bone: string, rig: Rig): string {
  if (rig.byName.has(bone)) return bone;
  if (FINGER.test(bone)) return `hand_${bone.slice(-1)}`;
  return 'pelvis';
}

type Shift = (bone: string) => Vec3;
const CROWN_SEAT: Vec3 = [0, -0.03, 0.01];

function topOf(rig: Rig, bone: string): Vec3 {
  const p = new Vector3();
  let best: Vec3 = [0, -Infinity, 0];
  for (const mesh of rig.levels[0]!) {
    const toRest = rig.dequant(mesh);
    const pos = mesh.geometry.getAttribute('position');
    const si = mesh.geometry.getAttribute('skinIndex');
    const sw = mesh.geometry.getAttribute('skinWeight');
    for (let v = 0; v < pos.count; v++) {
      let k = 0;
      for (let j = 1; j < 4; j++) if (sw.getComponent(v, j) > sw.getComponent(v, k)) k = j;
      if (rig.bones[si.getComponent(v, k)]!.name !== bone) continue;
      p.fromBufferAttribute(pos, v).applyMatrix4(toRest);
      if (p.y > best[1]) best = [0, p.y, p.z];
    }
  }
  return best;
}

function heroShift(from: Rig, to: Rig): Shift {
  const joint = (bone: string): Vec3 => sub(to.dress.joint(bone), from.dress.joint(bone));
  const special = new Map<string, Vec3>([
    ['Head', add(sub(topOf(to, 'Head'), topOf(from, 'Head')), CROWN_SEAT)],
    ['spine_03', joint('neck_01')],
  ]);
  return (bone) => special.get(bone) ?? joint(bone);
}

function retargetDress(parts: BufferGeometry[], from: Rig, to: Rig, shift: Shift): void {
  const map = from.bones.map((b) => {
    const name = counterpart(b.name, to);
    return { index: to.dress.bone(name), offset: shift(name) };
  });
  for (const g of parts) {
    const pos = g.getAttribute('position');
    const si = g.getAttribute('skinIndex');
    const sw = g.getAttribute('skinWeight');
    for (let v = 0; v < pos.count; v++) {
      let x = pos.getX(v);
      let y = pos.getY(v);
      let z = pos.getZ(v);
      for (let k = 0; k < 4; k++) {
        const w = sw.getComponent(v, k);
        const m = map[si.getComponent(v, k)]!;
        x += w * m.offset[0];
        y += w * m.offset[1];
        z += w * m.offset[2];
        si.setComponent(v, k, m.index);
      }
      pos.setXYZ(v, x, y, z);
    }
  }
}

const COLLAR_BONES = new Set(['spine_03', 'clavicle_l', 'clavicle_r']);
const underCollar = (bone: string, q: Vector3) => COLLAR_BONES.has(bone) && q.y > NECK_Y - 0.03 && Math.abs(q.x) < 0.1;

function heroBody(mesh: SkinnedMesh, hero: Rig, mannequin: Rig, shift: Shift): BufferGeometry {
  const src = mesh.geometry;
  const pos = src.getAttribute('position');
  const nrm = src.getAttribute('normal');
  const tex = src.getAttribute('uv');
  const si = src.getAttribute('skinIndex');
  const sw = src.getAttribute('skinWeight');
  const back = hero.bones.map((b) => sub([0, 0, 0], shift(counterpart(b.name, mannequin))));
  const toRest = hero.dequant(mesh);
  const count = pos.count;
  const position = new Float32Array(count * 3);
  const normal = new Float32Array(count * 3);
  const uv = new Float32Array(count * 2);
  const skinIndex = new Uint32Array(count * 4);
  const skinWeight = new Float32Array(count * 4);
  const surfaces = new Array<ReturnType<typeof bodySurface>>(count);
  const p = new Vector3();
  const q = new Vector3();
  const n = new Vector3();
  for (let v = 0; v < count; v++) {
    let best = 0;
    let bestW = -1;
    p.fromBufferAttribute(pos, v).applyMatrix4(toRest);
    q.copy(p);
    for (let k = 0; k < 4; k++) {
      const w = sw.getComponent(v, k);
      const j = si.getComponent(v, k);
      skinIndex[v * 4 + k] = j;
      skinWeight[v * 4 + k] = w;
      q.x += w * back[j]![0];
      q.y += w * back[j]![1];
      q.z += w * back[j]![2];
      if (w > bestW) {
        bestW = w;
        best = j;
      }
    }
    const bone = hero.bones[best]!.name;
    n.fromBufferAttribute(nrm, v).normalize();
    const s = bodySurface(bone, q, n);
    const skin = bone === 'Head' || bone === 'neck_01' || s === CULTIVATOR_PALETTE.skin || underCollar(bone, q);
    surfaces[v] = skin ? HERO_SKIN : s;
    if (!skin) p.addScaledVector(n, bodyInflation(bone, q));
    position.set([p.x, p.y, p.z], v * 3);
    normal.set([n.x, n.y, n.z], v * 3);
    uv.set([tex.getX(v), tex.getY(v)], v * 2);
  }
  const out = new BufferGeometry();
  out.setAttribute('position', new BufferAttribute(position, 3));
  out.setAttribute('normal', new BufferAttribute(normal, 3));
  out.setAttribute('uv', new BufferAttribute(uv, 2));
  out.setAttribute('skinIndex', new BufferAttribute(skinIndex, 4));
  out.setAttribute('skinWeight', new BufferAttribute(skinWeight, 4));
  out.setIndex(Array.from(src.index!.array as ArrayLike<number>));
  let i = 0;
  return paintBy(out, () => surfaces[i++]!);
}

function scalePelvis(clips: AnimationClip[], from: Object3D, to: Object3D, ratio: number): void {
  const a = from.position;
  const b = to.position;
  for (const clip of clips) {
    for (const track of clip.tracks) {
      if (track.name !== 'pelvis.position') continue;
      const v = track.values;
      for (let i = 0; i < v.length; i += 3) {
        v[i] = b.x + ratio * (v[i]! - a.x);
        v[i + 1] = b.y + ratio * (v[i + 1]! - a.y);
        v[i + 2] = b.z + ratio * (v[i + 2]! - a.z);
      }
    }
  }
}

const materialOf = (m: SkinnedMesh) => m.material as MeshStandardMaterial;
const meshesNamed = (meshes: SkinnedMesh[], pattern: RegExp) => meshes.filter((m) => pattern.test(materialOf(m).name));

function garment(mesh: SkinnedMesh, dequant: Matrix4, group: number): BufferGeometry {
  const src = mesh.geometry;
  const pos = src.getAttribute('position');
  const nrm = src.getAttribute('normal');
  const tex = src.getAttribute('uv');
  const si = src.getAttribute('skinIndex');
  const sw = src.getAttribute('skinWeight');
  const count = pos.count;
  const position = new Float32Array(count * 3);
  const normal = new Float32Array(count * 3);
  const uv = new Float32Array(count * 2);
  const skinIndex = new Uint32Array(count * 4);
  const skinWeight = new Float32Array(count * 4);
  const p = new Vector3();
  const n = new Vector3();
  for (let v = 0; v < count; v++) {
    p.fromBufferAttribute(pos, v).applyMatrix4(dequant);
    n.fromBufferAttribute(nrm, v).normalize();
    position.set([p.x, p.y, p.z], v * 3);
    normal.set([n.x, n.y, n.z], v * 3);
    uv.set([tex.getX(v), tex.getY(v)], v * 2);
    for (let k = 0; k < 4; k++) {
      skinIndex[v * 4 + k] = si.getComponent(v, k);
      skinWeight[v * 4 + k] = sw.getComponent(v, k);
    }
  }
  const out = new BufferGeometry();
  out.setAttribute('position', new BufferAttribute(position, 3));
  out.setAttribute('normal', new BufferAttribute(normal, 3));
  out.setAttribute('uv', new BufferAttribute(uv, 2));
  out.setAttribute('skinIndex', new BufferAttribute(skinIndex, 4));
  out.setAttribute('skinWeight', new BufferAttribute(skinWeight, 4));
  out.setIndex(Array.from(src.index!.array as ArrayLike<number>));
  const surface = heroSurface(group);
  return paintBy(out, () => surface);
}

function textureSet(meshes: SkinnedMesh[]): TextureSet | null {
  const sets = new Set(meshes.map((m) => materialOf(m).map));
  if (sets.size > 1) throw new Error('hero-rig: one texture set per garment group');
  const [first] = meshes;
  if (!first) return null;
  const m = materialOf(first);
  if (!m.map) throw new Error(`hero-rig: garment ${m.name} has no base colour texture`);
  return { map: m.map, normalMap: m.normalMap, orm: m.roughnessMap };
}

interface HeroBody {
  geometry: BufferGeometry;
  lods: BufferGeometry[];
  material: NodeMaterial;
  outline: OutlineTemplate | null;
}

function pbrBody(hero: Rig, mannequin: Rig, shift: Shift, dress: BufferGeometry[]): HeroBody {
  const near = hero.levels[0]!;
  const [skin] = meshesNamed(near, /^skin/);
  const map = skin && materialOf(skin).map;
  if (!map) throw new Error('hero-rig: no textured skin primitive');
  const [geometry, ...lods] = hero.levels.map((meshes, i) => {
    const [body] = meshesNamed(meshes, /^skin/);
    if (!body) throw new Error(`hero-rig: LOD${i} has no skin primitive`);
    return mergeParts([
      heroBody(body, hero, mannequin, shift),
      ...(i === 0 ? dress : dress.map((g) => g.clone())),
      ...meshesNamed(meshes, /^outfit/).map((m) => garment(m, hero.dequant(m), HERO_GROUP.outfit)),
      ...meshesNamed(meshes, /^hair/).map((m) => garment(m, hero.dequant(m), HERO_GROUP.hair)),
    ]);
  });
  const material = createHeroMaterial({ skin: map, outfit: textureSet(meshesNamed(near, /^outfit/)), hair: textureSet(meshesNamed(near, /^hair/)) });
  return { geometry: geometry!, lods, material, outline: null };
}

const TOON_HAIR_SMOOTHING = 0.6;

function toonBody(hero: Rig, dress: BufferGeometry[]): HeroBody {
  const names = hero.meshes.map((m) => materialOf(m).name);
  const levels = hero.levels.map((meshes) =>
    meshes.flatMap((mesh): ToonPrimitive[] => {
      const group = toonGroupOf(materialOf(mesh).name);
      if (!group) console.warn(`[toon] ignoring primitive with material ${materialOf(mesh).name}`);
      return group ? [{ mesh, toRest: hero.dequant(mesh), group }] : [];
    }),
  );
  const body = buildToonBody(levels, dress, {
    skinned: true,
    faceFromHead: isToonAsset(names) ? undefined : { bones: hero.bones },
    hairSmoothing: TOON_HAIR_SMOOTHING,
  });
  for (const g of dress) g.dispose();
  const [near, ...far] = body.levels;
  return {
    geometry: near!.geometry,
    lods: far.map((l) => l.geometry),
    material: body.material,
    outline: near!.outline ? { geometry: near!.outline, material: body.outlineMaterial } : null,
  };
}

function buildHeroTemplate(base: GLTF, heroGltf: GLTF, toonRequested: boolean): CultivatorTemplate {
  const mannequin = rigFrom(base, 'cultivator-rig');
  const hero = rigFrom(heroGltf, 'hero-rig');
  const toon = toonRequested || isToonAsset(hero.meshes.map((m) => materialOf(m).name));
  const shift = heroShift(mannequin, hero);
  const outfit = toon || meshesNamed(hero.levels[0]!, /^outfit/).length > 0;
  const dress = outfit ? weaponParts(mannequin.dress) : dressParts(mannequin.dress, { hands: false, face: false });
  retargetDress(dress, mannequin, hero, shift);
  const body = toon ? toonBody(hero, dress) : pbrBody(hero, mannequin, shift, dress);

  const leg = (r: Rig) => r.dress.joint('thigh_l')[1] - r.dress.joint('foot_l')[1];
  const stride = leg(hero) / leg(mannequin);
  scalePelvis(base.animations, mannequin.byName.get('pelvis')!, hero.byName.get('pelvis')!, stride);
  const chest = shift('spine_03');
  const backHilt = add(BACK_HILT, chest);

  for (const m of mannequin.meshes) {
    m.removeFromParent();
    m.geometry.dispose();
  }
  return finishTemplate(
    hero,
    body.geometry,
    body.material,
    prepareClips(base.animations),
    stride,
    backHilt,
    body.lods,
    outfit ? GARMENT_CLOTH : DRESS_CLOTH,
    body.outline,
  );
}
