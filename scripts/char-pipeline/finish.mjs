// Usage: node scripts/char-pipeline/finish.mjs <tools-dir> <rigged.glb> <joints.json> <cultivator.glb> <out.glb> [--texture=1024] [--lod=0.45]
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';

const [toolsDir, riggedPath, jointsPath, ualPath, outPath, ...flags] = process.argv.slice(2);
if (!outPath) {
  console.error('usage: node scripts/char-pipeline/finish.mjs <tools-dir> <rigged.glb> <joints.json> <cultivator.glb> <out.glb> [--texture=1024] [--lod=0.45]');
  process.exit(1);
}
const option = (name, fallback) => Number(flags.find((f) => f.startsWith(`--${name}=`))?.slice(name.length + 3) ?? fallback);
const textureSize = option('texture', 1024);
const lodRatio = option('lod', 0.45);
const LOD_ERROR = 0.01;
const toolsRequire = createRequire(path.resolve(toolsDir, 'package.json'));
const load = (name) => import(pathToFileURL(toolsRequire.resolve(name)).href);
const { NodeIO } = await load('@gltf-transform/core');
const { ALL_EXTENSIONS } = await load('@gltf-transform/extensions');
const { dedup, meshopt, prune, simplifyPrimitive, textureCompress } = await load('@gltf-transform/functions');
const { MeshoptDecoder, MeshoptEncoder, MeshoptSimplifier } = await load('meshoptimizer');
const sharp = (await load('sharp')).default;

const CHILD = {
  pelvis: 'spine_01',
  spine_01: 'spine_02',
  spine_02: 'spine_03',
  spine_03: 'neck_01',
  neck_01: 'Head',
};
for (const s of ['l', 'r']) {
  Object.assign(CHILD, {
    [`clavicle_${s}`]: `upperarm_${s}`,
    [`upperarm_${s}`]: `lowerarm_${s}`,
    [`lowerarm_${s}`]: `hand_${s}`,
    [`thigh_${s}`]: `calf_${s}`,
    [`calf_${s}`]: `foot_${s}`,
    [`foot_${s}`]: `ball_${s}`,
  });
}
const CLOTH_PARENT = { skirt_l: 'pelvis', skirt_r: 'pelvis', robe_f: 'pelvis', robe_b: 'pelvis', hair: 'Head', hair_1: 'hair', hair_2: 'hair_1', hair_3: 'hair_2' };
const DROPPED_BONE = /^(index|middle|pinky|ring|thumb)_|leaf/;

const sub = (a, b) => a.map((v, i) => v - b[i]);
const add = (a, b) => a.map((v, i) => v + b[i]);
const scale = (a, k) => a.map((v) => v * k);
const len = (a) => Math.hypot(...a);
const norm = (a) => scale(a, 1 / (len(a) || 1));
const dot = (a, b) => a.reduce((s, v, i) => s + v * b[i], 0);
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const qmul = ([ax, ay, az, aw], [bx, by, bz, bw]) => [
  aw * bx + ax * bw + ay * bz - az * by,
  aw * by - ax * bz + ay * bw + az * bx,
  aw * bz + ax * by - ay * bx + az * bw,
  aw * bw - ax * bx - ay * by - az * bz,
];
const qinv = ([x, y, z, w]) => [-x, -y, -z, w];
const qrot = (q, v) => qmul(qmul(q, [...v, 0]), qinv(q)).slice(0, 3);
function qfromTo(a, b) {
  const d = dot(a, b);
  if (d < -0.999999) {
    const axis = norm(Math.abs(a[0]) < 0.9 ? cross([1, 0, 0], a) : cross([0, 1, 0], a));
    return [...axis, 0];
  }
  const c = cross(a, b);
  const q = [c[0], c[1], c[2], 1 + d];
  return scale(q, 1 / len(q));
}
function inverseMatrix({ p, q }) {
  const qi = qinv(q);
  const t = scale(qrot(qi, p), -1);
  const x = qrot(qi, [1, 0, 0]);
  const y = qrot(qi, [0, 1, 0]);
  const z = qrot(qi, [0, 0, 1]);
  return [x[0], x[1], x[2], 0, y[0], y[1], y[2], 0, z[0], z[1], z[2], 0, t[0], t[1], t[2], 1];
}

await Promise.all([MeshoptDecoder.ready, MeshoptEncoder.ready, MeshoptSimplifier.ready]);
const io = new NodeIO()
  .registerExtensions(ALL_EXTENSIONS)
  .registerDependencies({ 'meshopt.decoder': MeshoptDecoder, 'meshopt.encoder': MeshoptEncoder });

const report = JSON.parse(readFileSync(jointsPath, 'utf8'));
const J = report.joints;
const ual = await io.read(ualPath);
const ualJoints = ual
  .getRoot()
  .listSkins()[0]
  .listJoints()
  .filter((n) => !DROPPED_BONE.test(n.getName()));
const bones = ualJoints.map((n) => ({
  name: n.getName(),
  parent: ualJoints.includes(n.getParentNode()) ? n.getParentNode().getName() : null,
  t: n.getTranslation(),
  q: n.getRotation(),
}));
for (const [name, parent] of Object.entries(CLOTH_PARENT)) if (J[name]) bones.push({ name, parent, cloth: true });
const byName = new Map(bones.map((b) => [b.name, b]));

const rest = new Map();
const bind = new Map();
const Q = new Map();
const world = (parent, local) => (parent ? { p: add(parent.p, qrot(parent.q, local.p)), q: qmul(parent.q, local.q) } : local);
for (const b of bones) {
  const parent = b.parent ? rest.get(b.parent) : null;
  if (report.rest_pose) {
    b.local = parent
      ? { p: qrot(qinv(parent.q), sub(J[b.name], parent.p)), q: b.cloth ? qinv(parent.q) : b.q }
      : { p: b.t, q: b.q };
    rest.set(b.name, world(parent, b.local));
    bind.set(b.name, rest.get(b.name));
    continue;
  }
  if (b.cloth) {
    const qp = Q.get(b.parent);
    const offset = qrot(qinv(qp), sub(J[b.name], J[b.parent]));
    b.local = { p: qrot(qinv(parent.q), offset), q: qinv(parent.q) };
  } else if (!b.parent || b.name === 'pelvis') {
    const p = parent ? qrot(qinv(parent.q), sub(J[b.name], parent.p)) : b.t;
    b.local = { p, q: b.q };
  } else {
    b.local = { p: scale(norm(b.t), len(sub(J[b.name], J[b.parent]))), q: b.q };
  }
  rest.set(b.name, world(parent, b.local));
  const child = CHILD[b.name];
  if (child && J[child] && byName.has(child)) {
    const childRest = world(rest.get(b.name), {
      p: scale(norm(byName.get(child).t), len(sub(J[child], J[b.name]))),
      q: [0, 0, 0, 1],
    });
    Q.set(b.name, qfromTo(norm(sub(childRest.p, rest.get(b.name).p)), norm(sub(J[child], J[b.name]))));
  } else {
    Q.set(b.name, b.parent ? Q.get(b.parent) : [0, 0, 0, 1]);
  }
  bind.set(b.name, { p: J[b.name] ?? rest.get(b.name).p, q: qmul(Q.get(b.name), rest.get(b.name).q) });
}

const doc = await io.read(riggedPath);
const root = doc.getRoot();
const oldSkin = root.listSkins()[0];
const meshNode = root.listNodes().find((n) => n.getMesh() && n.getSkin() === oldSkin);
if (!meshNode) throw new Error('rigged input has no skinned mesh');
const m = meshNode.getWorldMatrix();
if (m.some((v, i) => Math.abs(v - (i % 5 === 0 ? 1 : 0)) > 1e-5)) throw new Error('skinned mesh node must have an identity world transform');
const oldNames = oldSkin.listJoints().map((n) => n.getName());
const oldNodes = new Set(oldSkin.listJoints());
for (const n of root.listNodes()) if (n.listChildren().includes(meshNode)) n.removeChild(meshNode);
for (const scene of root.listScenes()) for (const n of scene.listChildren()) if (n !== meshNode) scene.removeChild(n);
for (const n of oldNodes) n.dispose();
oldSkin.dispose();
for (const n of root.listNodes()) if (n !== meshNode && !n.getMesh() && n.listChildren().length === 0) n.dispose();

const armature = doc.createNode('Armature');
const nodes = new Map();
for (const b of bones) {
  const n = doc.createNode(b.name).setTranslation(b.local.p).setRotation(b.local.q);
  nodes.set(b.name, n);
  (b.parent ? nodes.get(b.parent) : armature).addChild(n);
}
armature.addChild(meshNode);
for (const scene of root.listScenes()) scene.addChild(armature);

const buffer = root.listBuffers()[0];
const ibm = doc
  .createAccessor('inverseBindMatrices')
  .setType('MAT4')
  .setArray(new Float32Array(bones.flatMap((b) => inverseMatrix(bind.get(b.name)))))
  .setBuffer(buffer);
const skin = doc.createSkin('UAL').setSkeleton(nodes.get(bones[0].name)).setInverseBindMatrices(ibm);
for (const b of bones) skin.addJoint(nodes.get(b.name));
meshNode.setSkin(skin);

const remap = oldNames.map((n) => {
  const i = bones.findIndex((b) => b.name === n);
  if (i < 0) throw new Error(`rigged joint ${n} is not on the UAL skeleton`);
  return i;
});
for (const prim of meshNode.getMesh().listPrimitives()) {
  const joints = prim.getAttribute('JOINTS_0');
  const array = new Uint8Array(joints.getCount() * 4);
  const el = [];
  for (let i = 0; i < joints.getCount(); i++) {
    joints.getElement(i, el);
    for (let k = 0; k < 4; k++) array[i * 4 + k] = remap[el[k]];
  }
  prim.setAttribute('JOINTS_0', doc.createAccessor().setType('VEC4').setArray(array).setBuffer(buffer));
}
meshNode.setName('character');
const levels = [meshNode];
if (lodRatio > 0) {
  const near = meshNode.getMesh();
  const far = doc.createMesh(`${near.getName()}_lod1`);
  for (const prim of near.listPrimitives()) far.addPrimitive(simplifyPrimitive(prim.clone(), { simplifier: MeshoptSimplifier, ratio: lodRatio, error: LOD_ERROR }));
  const lod = doc.createNode('character_lod1').setMesh(far).setSkin(skin);
  armature.addChild(lod);
  levels.push(lod);
}
if (report.face_sdf) {
  const face = root.listMaterials().find((mat) => /^toon_face/.test(mat.getName()));
  if (!face) throw new Error('face_sdf given but there is no toon_face material');
  const sdf = doc.createTexture('toon_face_sdf').setURI('toon_face_sdf.png').setMimeType('image/png').setImage(readFileSync(report.face_sdf.image));
  face.setOcclusionTexture(sdf).setOcclusionStrength(1);
  face.setExtras({ ...face.getExtras(), faceSdfAxisU: report.face_sdf.axis_u });
}
const CUTOUT = /^toon_(brow|hair)/;
for (const m of root.listMaterials()) {
  if (CUTOUT.test(m.getName())) m.setAlphaMode('MASK').setAlphaCutoff(0.5);
  else m.setAlphaMode('OPAQUE');
}

await doc.transform(
  prune(),
  dedup(),
  textureCompress({ encoder: sharp, targetFormat: 'webp', resize: [textureSize, textureSize], quality: 88, slots: /^(?!normalTexture)/, pattern: /^(?!toon_face_sdf)/ }),
  textureCompress({ encoder: sharp, targetFormat: 'webp', resize: [textureSize, textureSize], nearLossless: true, slots: /normalTexture/ }),
  textureCompress({ encoder: sharp, targetFormat: 'webp', nearLossless: true, pattern: /^toon_face_sdf/ }),
  meshopt({ encoder: MeshoptEncoder, level: 'high' }),
);
await io.write(outPath, doc);
const tris = levels.map((node) =>
  node
    .getMesh()
    .listPrimitives()
    .reduce((s, p) => s + (p.getIndices()?.getCount() ?? p.getAttribute('POSITION').getCount()) / 3, 0),
);
console.log(JSON.stringify({ out: outPath, joints: bones.length, tris, textures: root.listTextures().map((t) => `${t.getName() || t.getURI()} ${t.getSize()?.join('x')} ${t.getMimeType()}`) }));
