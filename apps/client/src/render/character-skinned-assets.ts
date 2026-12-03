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
    pending = loader.loadAsync(`${URL_BASE}cultivator.glb`).then((gltf) => {
      ready = buildTemplate(gltf);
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

const FINGER = /^(index|middle|pinky|ring|thumb)_/;

function findSkinned(root: Object3D): SkinnedMesh[] {
  const out: SkinnedMesh[] = [];
  root.traverse((o) => {
    if ((o as SkinnedMesh).isSkinnedMesh) out.push(o as SkinnedMesh);
  });
  return out;
}

function bodyGeometry(meshes: SkinnedMesh[], bones: Bone[], dequant: Matrix4): BufferGeometry[] {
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

function buildTemplate(gltf: GLTF): CultivatorTemplate {
  const scene = gltf.scene;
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
  const hip = (name: string): Vec3 => {
    const p = byName.get(name)!.getWorldPosition(new Vector3());
    return [p.x, p.y, p.z];
  };
  const extra = [
    addBone('sword', root, [0, 0, 0]),
    addBone('robe_f', pelvis, [0, 1.0, 0.1]),
    addBone('robe_b', pelvis, [0, 1.0, -0.1]),
    addBone('hair', head, [0, 1.7, -0.13]),
    addBone('skirt_l', pelvis, hip('thigh_l')),
    addBone('skirt_r', pelvis, hip('thigh_r')),
  ];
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

  const geometry = mergeParts([...bodyGeometry(meshes, bones, dequant), ...dressParts(rig)]);
  const material = createCultivatorMaterial();
  const mesh = new SkinnedMesh(geometry, material);
  mesh.name = BODY_NAME;
  root.add(mesh);
  root.updateMatrixWorld(true);
  mesh.bind(new Skeleton(allBones), new Matrix4());

  const clips = prepareClips(gltf.animations);
  for (const m of meshes) {
    m.removeFromParent();
    m.geometry.dispose();
  }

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

