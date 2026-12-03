// Loads the Quaternius universal rig (UAL1 + UAL2), dresses it as the cultivator and prepares in-place clips.
// Owner: technical artist #2 (creatures). See docs/tech/creatures.md §5.
import {
  Bone,
  BufferAttribute,
  BufferGeometry,
  Group,
  Matrix4,
  Skeleton,
  SkinnedMesh,
  Vector3,
  type AnimationClip,
  type KeyframeTrack,
  type MeshBasicNodeMaterial,
  type MeshStandardNodeMaterial,
  type Object3D,
} from 'three/webgpu';
import { GLTFLoader, type GLTF } from 'three/addons/loaders/GLTFLoader.js';
import { MeshoptDecoder } from 'three/addons/libs/meshopt_decoder.module.js';
import { mergeParts, paintBy, type Vec3 } from './character-geometry';
import { createFxGeometry, createFxMaterial, type CreatureFxOptions } from './character-material';
import { createCultivatorMaterial } from './character-model';
import { bodyInflation, bodySurface, dressParts, type DressRig } from './character-skinned-dress';

export const CLIPS = [
  'Idle_Loop',
  'Sword_Idle',
  'Walk_Loop',
  'Jog_Fwd_Loop',
  'Sprint_Loop',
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
export type ClipName = (typeof CLIPS)[number];

export const EXTRA_BONES = ['sword', 'robe_f', 'robe_b', 'hair'] as const;
export const BODY_NAME = 'cultivator-body';

export const CULTIVATOR_FX: CreatureFxOptions = {
  name: 'creature-cultivator-fx',
  shadowRadius: 0.5,
  shadowAlpha: 0.32,
  runeOrbit: 0.42,
  runeHeight: 2.1,
  runeSize: 0.12,
};

export interface CultivatorTemplate {
  readonly root: Group;
  readonly clips: ReadonlyMap<ClipName, AnimationClip>;
  readonly geometry: BufferGeometry;
  readonly material: MeshStandardNodeMaterial;
  readonly fx: BufferGeometry;
  readonly fxMat: MeshBasicNodeMaterial;
  readonly triangles: number;
}

const URL_BASE = `${import.meta.env.BASE_URL}assets/characters/`;

let pending: Promise<CultivatorTemplate> | null = null;
let ready: CultivatorTemplate | null = null;

export function loadCultivatorTemplate(): Promise<CultivatorTemplate> {
  if (!pending) {
    const loader = new GLTFLoader();
    loader.setMeshoptDecoder(MeshoptDecoder);
    pending = Promise.all([loader.loadAsync(`${URL_BASE}ual2.glb`), loader.loadAsync(`${URL_BASE}ual1.glb`)]).then(([ual2, ual1]) => {
      ready = buildTemplate(ual2, ual1);
      return ready;
    });
    pending.catch(() => {
      pending = null;
    });
  }
  return pending;
}

export function disposeCultivatorTemplate(): void {
  if (!ready) return;
  ready.geometry.dispose();
  ready.material.dispose();
  ready.fx.dispose();
  ready.fxMat.dispose();
  ready = null;
  pending = null;
}

const UAL1_SIMPLE: Record<string, string> = {
  head: 'Head',
  neck: 'neck_01',
  hips: 'pelvis',
  spine001: 'spine_01',
  spine002: 'spine_02',
  spine003: 'spine_03',
};
const UAL1_LIMB: Record<string, string> = {
  shoulder: 'clavicle',
  upper_arm: 'upperarm',
  forearm: 'lowerarm',
  hand: 'hand',
  thigh: 'thigh',
  shin: 'calf',
  foot: 'foot',
  toe: 'ball',
};

export function ual1BoneName(node: string): string {
  const m = /^DEF-(.*)$/.exec(node);
  if (!m) return node;
  const s = m[1]!;
  if (UAL1_SIMPLE[s]) return UAL1_SIMPLE[s];
  const side = s.endsWith('L') ? 'l' : 'r';
  const base = s.slice(0, -1);
  if (UAL1_LIMB[base]) return `${UAL1_LIMB[base]}_${side}`;
  const f = /^(?:f_)?(index|middle|pinky|ring|thumb)(\d\d)$/.exec(base);
  return f ? `${f[1]}_${f[2]}_${side}` : node;
}

const FINGER = /^(index|middle|pinky|ring|thumb)_/;

function findSkinned(root: Object3D): SkinnedMesh[] {
  const out: SkinnedMesh[] = [];
  root.traverse((o) => {
    if ((o as SkinnedMesh).isSkinnedMesh) out.push(o as SkinnedMesh);
  });
  return out;
}

function bodyGeometry(meshes: SkinnedMesh[], bones: Bone[], dequant: Matrix4, keepFingers: boolean): BufferGeometry[] {
  const parts: BufferGeometry[] = [];
  const p = new Vector3();
  const n = new Vector3();
  for (const mesh of meshes) {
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
      p.fromBufferAttribute(pos, v).applyMatrix4(dequant);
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
      if (!keepFingers && FINGER.test(dominant[a]!) && FINGER.test(dominant[b]!) && FINGER.test(dominant[c]!)) continue;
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

const REST_EPS = 1e-4;

function isRestTrack(track: KeyframeTrack, node: Object3D | undefined, prop: string): boolean {
  if (!node) return true;
  const v = track.values;
  const rest = prop === 'quaternion' ? node.quaternion.toArray() : prop === 'position' ? node.position.toArray() : prop === 'scale' ? node.scale.toArray() : null;
  if (!rest) return false;
  const size = rest.length;
  for (let i = 0; i < v.length; i += size) {
    let sign = 1;
    if (size === 4 && v[i]! * rest[0]! + v[i + 1]! * rest[1]! + v[i + 2]! * rest[2]! + v[i + 3]! * rest[3]! < 0) sign = -1;
    for (let k = 0; k < size; k++) if (Math.abs(v[i + k]! * sign - rest[k]!) > REST_EPS) return false;
  }
  return true;
}

function prepareClips(ual2: GLTF, ual1: GLTF, names: Map<string, Object3D>, keepFingers: boolean): Map<ClipName, AnimationClip> {
  const wanted = new Set<string>(CLIPS);
  const out = new Map<ClipName, AnimationClip>();
  const sources: [AnimationClip[], (n: string) => string][] = [
    [ual2.animations, (n) => n],
    [ual1.animations, ual1BoneName],
  ];
  for (const [clips, rename] of sources) {
    for (const clip of clips) {
      if (!wanted.has(clip.name) || out.has(clip.name as ClipName)) continue;
      const c = clip.clone();
      c.tracks = c.tracks.filter((t) => {
        const dot = t.name.lastIndexOf('.');
        const bone = rename(t.name.slice(0, dot));
        const prop = t.name.slice(dot + 1);
        t.name = `${bone}.${prop}`;
        if (bone === 'root' && prop === 'position') return false;
        if (!keepFingers && FINGER.test(bone)) return false;
        if (/_leaf_|leaf_/.test(bone)) return false;
        return !isRestTrack(t, names.get(bone), prop);
      });
      out.set(clip.name as ClipName, c);
    }
  }
  for (const name of CLIPS) if (!out.has(name)) throw new Error(`cultivator clip missing: ${name}`);
  return out;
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

function buildTemplate(ual2: GLTF, ual1: GLTF, keepFingers = false): CultivatorTemplate {
  const scene = ual2.scene;
  scene.updateMatrixWorld(true);
  const meshes = findSkinned(scene);
  if (meshes.length === 0) throw new Error('cultivator rig: no skinned mesh');
  const skeleton = meshes[0]!.skeleton;
  const bones = skeleton.bones.slice();
  const dequant = new Matrix4().multiplyMatrices(bones[0]!.matrixWorld, skeleton.boneInverses[0]!);

  const armature = bones[0]!.parent ?? bones[0]!;
  const root = new Group();
  root.name = 'cultivator-rig';
  root.add(armature);
  root.updateMatrixWorld(true);

  const byName = new Map<string, Object3D>();
  armature.traverse((o) => byName.set(o.name, o));
  const pelvis = byName.get('pelvis')!;
  const head = byName.get('Head')!;
  const extra = [addBone('sword', root, [0, 0, 0]), addBone('robe_f', pelvis, [0, 1.0, 0.1]), addBone('robe_b', pelvis, [0, 1.0, -0.1]), addBone('hair', head, [0, 1.7, -0.13])];
  for (const b of extra) byName.set(b.name, b);
  root.updateMatrixWorld(true);

  const allBones = [...bones, ...extra];
  const index = new Map(allBones.map((b, i) => [b.name, i]));
  const wp = new Vector3();
  const rig: DressRig = {
    bone: (name) => {
      const i = index.get(name);
      if (i === undefined) throw new Error(`cultivator rig: no bone ${name}`);
      return i;
    },
    joint: (name) => {
      const b = byName.get(name);
      if (!b) throw new Error(`cultivator rig: no joint ${name}`);
      b.getWorldPosition(wp);
      return [wp.x, wp.y, wp.z];
    },
  };

  const geometry = mergeParts([...bodyGeometry(meshes, bones, dequant, keepFingers), ...dressParts(rig)]);
  const material = createCultivatorMaterial();
  const mesh = new SkinnedMesh(geometry, material);
  mesh.name = BODY_NAME;
  root.add(mesh);
  root.updateMatrixWorld(true);
  mesh.bind(new Skeleton(allBones), new Matrix4());

  const clips = prepareClips(ual2, ual1, byName, keepFingers);
  for (const m of meshes) m.geometry.dispose();

  return {
    root,
    clips,
    geometry,
    material,
    fx: createFxGeometry(CULTIVATOR_FX),
    fxMat: createFxMaterial(CULTIVATOR_FX),
    triangles: (geometry.index?.count ?? 0) / 3,
  };
}

