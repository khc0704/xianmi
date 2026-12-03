// Usage: node scripts/char-pipeline/skeleton.mjs <tools-dir> <cultivator.glb> <out.json>
import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';

const [toolsDir, ualPath, outPath] = process.argv.slice(2);
const toolsRequire = createRequire(path.resolve(toolsDir, 'package.json'));
const load = (name) => import(pathToFileURL(toolsRequire.resolve(name)).href);
const { NodeIO } = await load('@gltf-transform/core');
const { ALL_EXTENSIONS } = await load('@gltf-transform/extensions');
const { MeshoptDecoder } = await load('meshoptimizer');

await MeshoptDecoder.ready;
const io = new NodeIO().registerExtensions(ALL_EXTENSIONS).registerDependencies({ 'meshopt.decoder': MeshoptDecoder });
const doc = await io.read(ualPath);
const joints = doc.getRoot().listSkins()[0].listJoints();
const out = {};
for (const j of joints) out[j.getName()] = { p: j.getWorldTranslation(), parent: j.getParentNode()?.getName() ?? null };
writeFileSync(outPath, JSON.stringify({ source: path.basename(ualPath), axes: 'glTF (+Y up, faces +Z, left +X)', joints: out }, null, 1));
