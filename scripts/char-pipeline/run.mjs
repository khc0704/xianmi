// Usage (see docs/tech/char-pipeline.md):
//   node scripts/char-pipeline/run.mjs lead [--outfit=<outfit.glb>] [--cap-edge=<hair_cap_edge.json>] [--tris=16000] [--texture=1024]
//   node scripts/char-pipeline/run.mjs lead-anime [--tris=25000] [--texture=1024]
//   node scripts/char-pipeline/run.mjs body <design.json> <out-dir> [--texture=2048] [--cap-edge=<hair_cap_edge.json>]
//   node scripts/char-pipeline/run.mjs skin <name-rest.glb> <name-rest.json> <out.glb> [--outfit=<outfit.glb>] [--tris=16000] [--texture=1024]
//   node scripts/char-pipeline/run.mjs fetch | pin <design.json>...
//   node scripts/char-pipeline/run.mjs rig <in.glb> <out.glb> [--facing=auto|+z|-z|+x|-x] [--tris=18000] [--texture=1024] [--weights=auto|direct|proxy] [--height=1.8292]
//   node scripts/char-pipeline/run.mjs standin <UAL2_Standard.glb> <out.glb>
//   node scripts/char-pipeline/run.mjs tools
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, '../..');
const CHARACTERS = join(ROOT, 'apps/client/public/assets/characters');
const UAL_SKELETON = join(CHARACTERS, 'cultivator.glb');
const MANIFEST = join(HERE, 'makehuman.json');
const VROID = join(HERE, 'vroid.json');
const BASE_FILES = [
  '3dobjs/base.obj',
  'rigs/default.mhskel',
  'rigs/default_weights.mhw',
  'eyes/high-poly/high-poly.mhclo',
  'eyes/high-poly/high-poly.obj',
  'eyes/materials/brown_eye.png',
];
const TOOLS = resolve(process.env.XIANMI_TOOLS ?? tmpdir());
const VENV = join(TOOLS, 'xianmi-bpy-5.3.0');
const NODE_TOOLS = join(TOOLS, 'xianmi-gltf-transform-4.5.1');
const PY_DEPS = ['bpy==5.3.0'];
const NODE_DEPS = [
  '@gltf-transform/core@4.5.1',
  '@gltf-transform/extensions@4.5.1',
  '@gltf-transform/functions@4.5.1',
  'meshoptimizer@1.3.0',
  'sharp@0.35.6',
];

function python() {
  const bin = join(VENV, 'bin/python');
  if (!existsSync(bin)) {
    console.log(`creating ${VENV} (bpy is about 430 MB)`);
    const base = ['python3.13', 'python3'].find((p) => {
      try {
        return execFileSync(p, ['-c', 'import sys; print(sys.version_info[:2] == (3, 13))']).toString().trim() === 'True';
      } catch {
        return false;
      }
    });
    if (!base) throw new Error('bpy 5.3.0 needs Python 3.13');
    execFileSync(base, ['-m', 'venv', VENV], { stdio: 'inherit' });
    execFileSync(bin, ['-m', 'pip', 'install', '--quiet', ...PY_DEPS], { stdio: 'inherit' });
  }
  return bin;
}

function nodeTools() {
  if (!existsSync(join(NODE_TOOLS, 'node_modules/@gltf-transform/functions'))) {
    console.log(`installing gltf-transform into ${NODE_TOOLS}`);
    mkdirSync(NODE_TOOLS, { recursive: true });
    writeFileSync(join(NODE_TOOLS, 'package.json'), '{ "private": true }\n');
    execFileSync('npm', ['install', '--no-audit', '--no-fund', '--silent', ...NODE_DEPS], { cwd: NODE_TOOLS, stdio: 'inherit' });
  }
  return NODE_TOOLS;
}

const manifest = () => JSON.parse(readFileSync(MANIFEST, 'utf8'));
const cacheDir = (m) => join(TOOLS, `xianmi-makehuman-${m.commit.slice(0, 12)}`);
const sha256 = (file) => createHash('sha256').update(readFileSync(file)).digest('hex');

function download(m, rel) {
  const file = join(cacheDir(m), rel);
  mkdirSync(dirname(file), { recursive: true });
  execFileSync('curl', ['--fail', '--silent', '--show-error', '--location', '--output', `${file}.part`, m.base_url + rel]);
  renameSync(`${file}.part`, file);
  return file;
}

function fetchMakeHuman() {
  const m = manifest();
  for (const [rel, hash] of Object.entries(m.files)) {
    const file = join(cacheDir(m), rel);
    if (!existsSync(file)) download(m, rel);
    if (sha256(file) !== hash) throw new Error(`checksum mismatch for ${rel} in ${cacheDir(m)}`);
  }
  return cacheDir(m);
}

function pin(designs) {
  const m = manifest();
  const wanted = [...BASE_FILES, ...designs.flatMap((d) => Object.keys(JSON.parse(readFileSync(d, 'utf8')).targets).map((t) => `targets/${t}.target`))];
  for (const rel of wanted) if (!m.files[rel]) m.files[rel] = sha256(download(m, rel));
  m.files = Object.fromEntries(Object.entries(m.files).sort(([a], [b]) => a.localeCompare(b)));
  writeFileSync(MANIFEST, `${JSON.stringify(m, null, 1)}\n`);
  console.log(`${Object.keys(m.files).length} files pinned at ${m.commit}`);
}

const bpyRun = (script, args) => execFileSync(python(), ['-I', join(HERE, script), ...args], { stdio: 'inherit' });
const nodeRun = (script, args) => execFileSync(process.execPath, [join(HERE, script), nodeTools(), ...args], { stdio: 'inherit' });

function body(design, outDir, texture, capEdge) {
  const cache = fetchMakeHuman();
  const name = JSON.parse(readFileSync(design, 'utf8')).name;
  mkdirSync(outDir, { recursive: true });
  const skeleton = join(outDir, 'ual-skeleton.json');
  nodeRun('skeleton.mjs', [UAL_SKELETON, skeleton]);
  const glb = join(outDir, `${name}-rest.glb`);
  const json = join(outDir, `${name}-rest.json`);
  bpyRun('body.py', [cache, design, skeleton, glb, '--joints', json, '--texture', String(texture ?? 2048), ...(capEdge ? ['--cap-edge', capEdge] : [])]);
  return { glb, json };
}

function skin(restGlb, restJson, output, { outfit, tris, texture }) {
  const work = mkdtempSync(join(TOOLS, 'xianmi-skin-'));
  const rigged = join(work, 'rigged.glb');
  const joints = join(work, 'joints.json');
  bpyRun('skin.py', [restGlb, restJson, rigged, '--joints', joints, ...(outfit ? ['--outfit', outfit] : []), ...(tris ? ['--tris', tris] : [])]);
  nodeRun('finish.mjs', [rigged, joints, UAL_SKELETON, output, `--texture=${texture ?? 1024}`]);
  console.log(`work files kept in ${work}`);
}

function fetchVroid(key) {
  const entry = JSON.parse(readFileSync(VROID, 'utf8')).files[key];
  const dir = join(TOOLS, `xianmi-vroid-${entry.zip_sha256.slice(0, 12)}`);
  const vrm = join(dir, 'x', entry.vrm);
  if (!existsSync(vrm)) {
    mkdirSync(dir, { recursive: true });
    const zip = join(dir, `${key}.zip`);
    execFileSync('curl', ['--fail', '--silent', '--show-error', '--location', '--output', `${zip}.part`, entry.url]);
    renameSync(`${zip}.part`, zip);
    if (sha256(zip) !== entry.zip_sha256) throw new Error(`checksum mismatch for ${entry.url}`);
    execFileSync('python3', ['-I', '-m', 'zipfile', '-e', zip, join(dir, 'x')], { stdio: 'inherit' });
  }
  if (sha256(vrm) !== entry.vrm_sha256) throw new Error(`checksum mismatch for ${vrm}`);
  return vrm;
}

function leadAnime({ tris, texture }) {
  const design = join(HERE, 'lead-anime.json');
  const vrm = fetchVroid(JSON.parse(readFileSync(design, 'utf8')).source);
  const work = mkdtempSync(join(TOOLS, 'xianmi-anime-'));
  const file = (name) => join(work, name);
  nodeRun('skeleton.mjs', [UAL_SKELETON, file('ual-skeleton.json')]);
  bpyRun('anime/body.py', [vrm, design, file('ual-skeleton.json'), file('rest.glb'), '--joints', file('rest.json')]);
  bpyRun('anime/dress.py', [file('rest.glb'), file('rest.json'), design, file('outfit.glb'), '--anchors', file('anchors.json')]);
  bpyRun('anime/assemble.py', [
    file('rest.glb'), file('rest.json'), file('outfit.glb'), file('anchors.json'), design, file('rigged.glb'),
    '--joints', file('joints.json'), ...(tris ? ['--tris', tris] : []),
  ]);
  nodeRun('finish.mjs', [file('rigged.glb'), file('joints.json'), UAL_SKELETON, join(CHARACTERS, 'lead-anime.glb'), `--texture=${texture ?? 1024}`]);
  console.log(`work files kept in ${work}`);
}

const [command, ...rest] = process.argv.slice(2);
const flags = rest.filter((a) => a.startsWith('--'));
const args = rest.filter((a) => !a.startsWith('--')).map((a) => resolve(a));
const flag = (name) => flags.find((f) => f.startsWith(`--${name}=`))?.slice(name.length + 3);
const opts = () => ({ outfit: flag('outfit') && resolve(flag('outfit')), tris: flag('tris'), texture: flag('texture') });

if (command === 'tools') {
  python();
  nodeTools();
  console.log(`tools ready in ${TOOLS}`);
} else if (command === 'fetch') {
  console.log(`MakeHuman data verified in ${fetchMakeHuman()}`);
} else if (command === 'pin' && args.length > 0) {
  pin(args);
} else if (command === 'body' && args.length === 2) {
  body(args[0], args[1], flag('texture'), flag('cap-edge') && resolve(flag('cap-edge')));
} else if (command === 'skin' && args.length === 3) {
  skin(args[0], args[1], args[2], opts());
} else if (command === 'lead' && args.length === 0) {
  const out = join(TOOLS, 'char-out');
  const rest = body(join(HERE, 'lead.json'), out, undefined, flag('cap-edge') && resolve(flag('cap-edge')));
  skin(rest.glb, rest.json, join(CHARACTERS, 'lead.glb'), opts());
} else if (command === 'lead-anime' && args.length === 0) {
  leadAnime(opts());
} else if (command === 'standin' && args.length === 2) {
  bpyRun('standin.py', [args[0], args[1], '--work', mkdtempSync(join(TOOLS, 'xianmi-standin-'))]);
} else if (command === 'rig' && args.length === 2) {
  const [input, output] = args;
  const work = mkdtempSync(join(TOOLS, 'xianmi-rig-'));
  const rigged = join(work, 'rigged.glb');
  const joints = join(work, 'joints.json');
  const passed = ['facing', 'tris', 'texture', 'weights', 'height'].flatMap((n) => (flag(n) ? [`--${n}`, flag(n)] : []));
  bpyRun('rig.py', [input, rigged, '--joints', joints, ...passed]);
  nodeRun('finish.mjs', [rigged, joints, UAL_SKELETON, output, `--texture=${flag('texture') ?? 1024}`]);
  console.log(`work files kept in ${work}`);
} else {
  console.error(readFileSync(fileURLToPath(import.meta.url), 'utf8').split('\n').filter((l) => l.startsWith('//')).join('\n'));
  process.exit(1);
}
