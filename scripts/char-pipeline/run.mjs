// Usage (see docs/tech/char-pipeline.md):
//   node scripts/char-pipeline/run.mjs rig <in.glb> <out.glb> [--facing=auto|+z|-z|+x|-x] [--tris=18000] [--texture=1024] [--weights=auto|direct|proxy] [--height=1.8292]
//   node scripts/char-pipeline/run.mjs standin <UAL2_Standard.glb> <out.glb>
//   node scripts/char-pipeline/run.mjs tools
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, '../..');
const UAL_SKELETON = join(ROOT, 'apps/client/public/assets/characters/cultivator.glb');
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

const bpyRun = (script, args) => execFileSync(python(), ['-I', join(HERE, script), ...args], { stdio: 'inherit' });

const [command, ...rest] = process.argv.slice(2);
const flags = rest.filter((a) => a.startsWith('--'));
const args = rest.filter((a) => !a.startsWith('--')).map((a) => resolve(a));
const flag = (name) => flags.find((f) => f.startsWith(`--${name}=`))?.slice(name.length + 3);

if (command === 'tools') {
  python();
  nodeTools();
  console.log(`tools ready in ${TOOLS}`);
} else if (command === 'standin' && args.length === 2) {
  const work = mkdtempSync(join(TOOLS, 'xianmi-standin-'));
  bpyRun('standin.py', [args[0], args[1], '--work', work]);
} else if (command === 'rig' && args.length === 2) {
  const [input, output] = args;
  const work = mkdtempSync(join(TOOLS, 'xianmi-rig-'));
  const rigged = join(work, 'rigged.glb');
  const joints = join(work, 'joints.json');
  const passed = ['facing', 'tris', 'texture', 'weights', 'height'].flatMap((n) => (flag(n) ? [`--${n}`, flag(n)] : []));
  bpyRun('rig.py', [input, rigged, '--joints', joints, ...passed]);
  execFileSync(
    process.execPath,
    [join(HERE, 'finish.mjs'), nodeTools(), rigged, joints, UAL_SKELETON, output, `--texture=${flag('texture') ?? 1024}`],
    { stdio: 'inherit' },
  );
  console.log(`work files kept in ${work}`);
} else {
  console.error('usage: node scripts/char-pipeline/run.mjs rig <in.glb> <out.glb> [--facing=..] [--tris=..] [--texture=..] [--weights=..]');
  console.error('       node scripts/char-pipeline/run.mjs standin <UAL2_Standard.glb> <out.glb>');
  console.error('       node scripts/char-pipeline/run.mjs tools');
  process.exit(1);
}
