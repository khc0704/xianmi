// Usage: node scripts/build-cultivator-glb.mjs <tools-dir> <ual1.glb> <ual2.glb> <out.glb>  (see docs/assets.md)
import path from 'node:path';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';

const [toolsDir, ual1Path, ual2Path, outPath] = process.argv.slice(2);
if (!outPath) {
  console.error('usage: node scripts/build-cultivator-glb.mjs <tools-dir> <ual1.glb> <ual2.glb> <out.glb>');
  process.exit(1);
}
const toolsRequire = createRequire(path.resolve(toolsDir, 'package.json'));
const load = (name) => import(pathToFileURL(toolsRequire.resolve(name)).href);
const { NodeIO } = await load('@gltf-transform/core');
const { ALL_EXTENSIONS } = await load('@gltf-transform/extensions');
const { dedup, meshopt, prune, resample } = await load('@gltf-transform/functions');
const { MeshoptDecoder, MeshoptEncoder } = await load('meshoptimizer');

const CLIPS = [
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
];

const UAL1_SIMPLE = { head: 'Head', neck: 'neck_01', hips: 'pelvis', spine001: 'spine_01', spine002: 'spine_02', spine003: 'spine_03' };
const UAL1_LIMB = { shoulder: 'clavicle', upper_arm: 'upperarm', forearm: 'lowerarm', hand: 'hand', thigh: 'thigh', shin: 'calf', foot: 'foot', toe: 'ball' };

function ual1BoneName(raw) {
  const m = /^DEF-(.*)$/.exec(raw.replace(/[.:/[\]]/g, ''));
  if (!m) return raw;
  const s = m[1];
  if (UAL1_SIMPLE[s]) return UAL1_SIMPLE[s];
  const side = s.endsWith('L') ? 'l' : 'r';
  const base = s.slice(0, -1);
  if (UAL1_LIMB[base]) return `${UAL1_LIMB[base]}_${side}`;
  const f = /^(?:f_)?(index|middle|pinky|ring|thumb)(\d\d)$/.exec(base);
  return f ? `${f[1]}_${f[2]}_${side}` : raw;
}

const DROPPED_BONE = /^(index|middle|pinky|ring|thumb)_|leaf/;
const REST_EPS = 1e-4;

function restValue(node, targetPath) {
  if (targetPath === 'rotation') return node.getRotation();
  if (targetPath === 'translation') return node.getTranslation();
  if (targetPath === 'scale') return node.getScale();
  return null;
}

function isRest(output, rest) {
  if (!rest) return false;
  const el = [];
  for (let i = 0; i < output.getCount(); i++) {
    output.getElement(i, el);
    const flip = rest.length === 4 && el.reduce((s, v, k) => s + v * rest[k], 0) < 0 ? -1 : 1;
    if (el.some((v, k) => Math.abs(v * flip - rest[k]) > REST_EPS)) return false;
  }
  return true;
}

function keepChannel(node, targetPath, output) {
  const name = node.getName();
  if (name === 'root' && targetPath === 'translation') return false;
  if (DROPPED_BONE.test(name)) return false;
  return !isRest(output, restValue(node, targetPath));
}

await Promise.all([MeshoptDecoder.ready, MeshoptEncoder.ready]);
const io = new NodeIO()
  .registerExtensions(ALL_EXTENSIONS)
  .registerDependencies({ 'meshopt.decoder': MeshoptDecoder, 'meshopt.encoder': MeshoptEncoder });

const doc = await io.read(ual2Path);
const ual1 = await io.read(ual1Path);
const root = doc.getRoot();
const buffer = root.listBuffers()[0];
const nodes = new Map(root.listNodes().map((n) => [n.getName(), n]));
const wanted = new Set(CLIPS);
const found = new Set();

for (const anim of root.listAnimations()) {
  const name = anim.getName();
  if (!wanted.has(name) || found.has(name)) {
    for (const s of anim.listSamplers()) s.dispose();
    anim.dispose();
    continue;
  }
  found.add(name);
  for (const ch of anim.listChannels()) {
    const s = ch.getSampler();
    if (keepChannel(ch.getTargetNode(), ch.getTargetPath(), s.getOutput())) continue;
    ch.dispose();
    if (!anim.listChannels().some((c) => c.getSampler() === s)) s.dispose();
  }
}

const copyAccessor = (a) =>
  doc.createAccessor().setType(a.getType()).setArray(a.getArray().slice()).setNormalized(a.getNormalized()).setBuffer(buffer);

for (const src of ual1.getRoot().listAnimations()) {
  const name = src.getName();
  if (!wanted.has(name) || found.has(name)) continue;
  found.add(name);
  const anim = doc.createAnimation(name);
  for (const ch of src.listChannels()) {
    const target = nodes.get(ual1BoneName(ch.getTargetNode().getName()));
    const s = ch.getSampler();
    if (!target || !keepChannel(target, ch.getTargetPath(), s.getOutput())) continue;
    const sampler = doc
      .createAnimationSampler()
      .setInput(copyAccessor(s.getInput()))
      .setOutput(copyAccessor(s.getOutput()))
      .setInterpolation(s.getInterpolation());
    anim.addSampler(sampler).addChannel(doc.createAnimationChannel().setTargetNode(target).setTargetPath(ch.getTargetPath()).setSampler(sampler));
  }
}

const missing = CLIPS.filter((c) => !found.has(c));
if (missing.length) throw new Error(`clips not found: ${missing.join(', ')}`);

await doc.transform(resample(), prune(), dedup(), meshopt({ encoder: MeshoptEncoder, level: 'high' }));
await io.write(outPath, doc);
console.log(`${outPath}: ${root.listAnimations().length} clips, ${root.listMeshes().length} mesh`);
