import {
  BufferAttribute,
  BufferGeometry,
  Color,
  FrontSide,
  InstancedMesh,
  LinearMipmapLinearFilter,
  MeshStandardNodeMaterial,
  SRGBColorSpace,
  TextureLoader,
  type Node,
  type Texture,
} from 'three/webgpu';
import {
  abs,
  attribute,
  cos,
  dot,
  float,
  floor,
  instanceIndex,
  length,
  max,
  min,
  mix,
  normalize,
  positionGeometry,
  sin,
  smoothstep,
  step,
  texture,
  time,
  uv,
  vec2,
  vec3,
} from 'three/tsl';
import type { QualityTier } from '../platform/quality';
import { focusPoint, windVector } from './context';
import { pavingTSL } from './courtyard';
import { colorUniform } from './materials';
import { meadowFields, surfaceColor, surfaceNoiseAt, type MeadowFields } from './surfaces';
import { lakeTSL, rimTSL, streamTSL } from './terrain';
import { hash12 } from './tsl-utils';
import { runnelDistanceTSL } from './waterfall';

type FloatNode = Node<'float'>;
type Vec2Node = Node<'vec2'>;
type Vec3Node = Node<'vec3'>;

export const GRASS_TIERS: Record<QualityTier, { side: number; patch: number; accents: number }> = {
  low: { side: 60, patch: 30, accents: 0 },
  medium: { side: 96, patch: 44, accents: 72 },
  high: { side: 120, patch: 52, accents: 96 },
};

const ATLAS_URL = `${import.meta.env.BASE_URL}assets/textures/meadow_atlas/diff.webp`;
const DENSE_CELLS = 5;
const TUFT_CELLS = 7;
const FLOWER_CELLS = 3;
const LEAF_CELLS = 5;
const GRASS_TINT = new Color(0.86, 1.85, 1.75);
const LEAF_TINT = new Color(0.9, 1.15, 1.4);

let atlas: { texture: Texture; ready: Promise<void> } | null = null;

function meadowAtlas(): { texture: Texture; ready: Promise<void> } {
  if (!atlas) {
    let resolve!: () => void;
    let reject!: (err: unknown) => void;
    const ready = new Promise<void>((res, rej) => {
      resolve = res;
      reject = rej;
    });
    const t = new TextureLoader().load(ATLAS_URL, () => resolve(), undefined, (err) => reject(err));
    t.colorSpace = SRGBColorSpace;
    t.minFilter = LinearMipmapLinearFilter;
    t.anisotropy = 4;
    atlas = { texture: t, ready };
  }
  return atlas;
}

const grassCellUV = (cell: FloatNode, local: Vec2Node): Vec2Node =>
  vec2(cell.mod(4).add(local.x).div(4), float(1).sub(floor(cell.div(4)).add(1).div(8)).add(local.y.div(8)));

const accentCellUV = (cell: FloatNode, local: Vec2Node): Vec2Node =>
  vec2(cell.mod(4).add(local.x).div(4), float(0.5).sub(floor(cell.div(4)).add(1).div(4)).add(local.y.div(4)));

function cardGeometry(quads: { x: number; z: number; yaw: number }[], normal: [number, number, number]): BufferGeometry {
  const pos: number[] = [];
  const nrm: number[] = [];
  const uvs: number[] = [];
  const sub: number[] = [];
  const idx: number[] = [];
  const n = Math.hypot(...normal);
  quads.forEach((q, i) => {
    const base = pos.length / 3;
    for (const [x, y] of [
      [-0.5, 0],
      [0.5, 0],
      [0.5, 1],
      [-0.5, 1],
    ] as const) {
      pos.push(x, y, 0);
      nrm.push(normal[0] / n, normal[1] / n, normal[2] / n);
      uvs.push(x + 0.5, y);
      sub.push(q.x, q.z, q.yaw, i);
    }
    idx.push(base, base + 1, base + 2, base, base + 2, base + 3);
  });
  const g = new BufferGeometry();
  g.setAttribute('position', new BufferAttribute(new Float32Array(pos), 3));
  g.setAttribute('normal', new BufferAttribute(new Float32Array(nrm), 3));
  g.setAttribute('uv', new BufferAttribute(new Float32Array(uvs), 2));
  g.setAttribute('sub', new BufferAttribute(new Float32Array(sub), 4));
  g.setIndex(idx);
  return g;
}

function cellPosition(side: number, patch: number, salt: number): { world: Vec2Node; id: Vec2Node; edge: FloatNode } {
  const cell = patch / side;
  const i = float(instanceIndex);
  const ix = i.mod(side);
  const iz = floor(i.div(side));
  const local = vec2(ix, iz).add(0.5).mul(cell);
  const base = focusPoint.xz.sub(patch / 2);
  const wrapped = local.add(base.sub(local).div(patch).ceil().mul(patch));
  const id = floor(wrapped.div(cell));
  const jitter = vec2(hash12(id.add(salt)), hash12(id.add(salt + 17.3))).sub(0.5).mul(cell * 0.95);
  const world = wrapped.add(jitter);
  const d = world.sub(focusPoint.xz);
  const edge = float(1).sub(smoothstep(patch / 2 - 6, patch / 2, max(abs(d.x), abs(d.y))));
  return { world, id, edge };
}

export interface GroundCover {
  bare: FloatNode;
  bank: FloatNode;
  pave: FloatNode;
  fields: MeadowFields;
}

export function groundCover(p: Vec2Node): GroundCover {
  const st = streamTSL(p);
  const wd = min(st.sdf, lakeTSL(p));
  const rim = smoothstep(0.6, 1.8, rimTSL(p));
  const pave = pavingTSL(p, { distance: wd, side: step(0, st.s) });
  const paveK = mix(float(1), float(1).sub(pave.stone).mul(0.15), pave.cover).mul(float(1).sub(pave.apron.mul(0.7)));
  const water = smoothstep(0.2, 0.8, wd);
  const bank = float(1).sub(smoothstep(0.6, 2.5, wd)).mul(water);
  const runnel = smoothstep(0.7, 1.5, runnelDistanceTSL(p));
  return { bare: water.mul(rim).mul(paveK).mul(runnel), bank, pave: pave.cover, fields: meadowFields(p) };
}

function rotateY(v: Vec3Node, yaw: FloatNode): Vec3Node {
  const c = cos(yaw);
  const s = sin(yaw);
  return vec3(v.x.mul(c).add(v.z.mul(s)), v.y, v.z.mul(c).sub(v.x.mul(s)));
}

function playerPush(world: Vec2Node): Vec2Node {
  const away = world.sub(focusPoint.xz);
  return normalize(away.add(vec2(0.001, 0))).mul(float(1).sub(smoothstep(0.2, 1.3, length(away))).mul(0.45));
}

export interface GrassField {
  meshes: InstancedMesh[];
  dispose(): void;
}

export function createGrassField(tier: QualityTier): GrassField {
  const cfg = GRASS_TIERS[tier];
  const meshes: InstancedMesh[] = [];
  const disposables: { dispose(): void }[] = [];
  const { texture: atlasTex, ready } = meadowAtlas();
  const smoothEdges = tier !== 'low';

  {
    const geo = cardGeometry([{ x: 0, z: 0, yaw: 0 }], [0, 1, 0.45]);
    const m = new MeshStandardNodeMaterial();
    m.name = 'grass-field';
    m.side = FrontSide;
    const { world, id, edge } = cellPosition(cfg.side, cfg.patch, 0);
    const cover = groundCover(world);
    const h1 = hash12(id.add(3.1));
    const h2 = hash12(id.add(7.9));
    const h3 = hash12(id.add(12.4));
    const { meadow, density, dry } = cover.fields;
    const k = cover.bare.mul(edge).mul(max(density, cover.bank.mul(0.8)));
    const present = smoothstep(0.08, 0.25, k);
    const height = mix(float(0.2), float(0.46), meadow)
      .mul(h1.mul(0.55).add(0.7))
      .mul(mix(float(0.55), float(1), smoothstep(0.1, 0.6, cover.bare)))
      .add(cover.bank.mul(0.18));
    const scale = height.mul(present);
    const tufty = step(mix(float(0.78), float(0.35), cover.bank), h2);
    const cell = mix(floor(h3.mul(DENSE_CELLS)), floor(h3.mul(TUFT_CELLS)).add(DENSE_CELLS), tufty);
    const flip = step(0.5, hash12(id.add(5.3)));
    const local = uv();
    const atlasUV = grassCellUV(cell, vec2(mix(local.x, float(1).sub(local.x), flip), local.y));

    const g = positionGeometry;
    const card = rotateY(vec3(g.x.mul(2), g.y, 0).mul(scale), hash12(id.add(21.7)).sub(0.5).mul(1.1));
    const phase = time.mul(1.7).add(world.x.mul(0.27)).add(world.y.mul(0.19));
    const gust = sin(phase).mul(0.5).add(sin(phase.mul(2.3).add(1.1)).mul(0.2)).add(0.6);
    const bend = g.y.mul(g.y).mul(scale);
    const push = playerPush(world);
    const sway = vec3(windVector.x, 0, windVector.y).mul(gust.mul(0.2)).add(vec3(push.x, 0, push.y)).mul(bend);
    m.positionNode = vec3(world.x, 0, world.y).add(card).add(sway).sub(vec3(0, bend.mul(length(push)).mul(0.3), 0));

    const sample = texture(atlasTex, atlasUV);
    const lush = float(1).sub(smoothstep(0.25, 0.7, meadow));
    const tint = colorUniform(GRASS_TINT)
      .mul(mix(vec3(1), vec3(0.62, 0.8, 0.72), lush.mul(0.7)))
      .mul(mix(vec3(1), vec3(1.55, 0.95, 0.75), dry.mul(0.7)));
    const value = mix(float(0.78), float(1.15), surfaceNoiseAt(world.mul(0.017).add(0.21), 'g')).mul(h2.mul(0.2).add(0.9));
    const rootShade = mix(float(0.42), float(1), smoothstep(0, 0.55, local.y));
    m.colorNode = sample.rgb.mul(tint).mul(value).mul(rootShade);
    m.opacityNode = sample.a;
    m.alphaTest = 0.45;
    m.alphaToCoverage = smoothEdges;
    m.roughnessNode = float(0.8);
    m.metalnessNode = float(0);
    const mesh = new InstancedMesh(geo, m, cfg.side * cfg.side);
    mesh.name = 'grass-field';
    mesh.frustumCulled = false;
    mesh.receiveShadow = true;
    mesh.visible = false;
    meshes.push(mesh);
    disposables.push(geo, m);
  }

  if (cfg.accents > 0) {
    const geo = cardGeometry(
      [
        { x: 0, z: 0, yaw: 0 },
        { x: 0.55, z: 0.3, yaw: 1.9 },
        { x: -0.45, z: 0.42, yaw: -2.3 },
      ],
      [0, 1, 0.2],
    );
    const m = new MeshStandardNodeMaterial();
    m.name = 'meadow-accents';
    m.side = FrontSide;
    const { world, id, edge } = cellPosition(cfg.accents, cfg.patch, 91);
    const cover = groundCover(world);
    const sub = attribute<'vec4'>('sub', 'vec4');
    const h1 = hash12(id.add(8.7));
    const h2 = hash12(id.add(sub.w.mul(3.7)).add(1.9));
    const { flowers: flowerField, clover: cloverField } = cover.fields;
    const isFlower = step(cloverField, flowerField);
    const k = cover.bare.mul(edge).mul(max(flowerField, cloverField)).mul(float(1).sub(cover.pave));
    const present = smoothstep(0.15, 0.35, k).mul(step(0.25, h2));
    const size = mix(mix(float(0.11), float(0.17), h2), mix(float(0.09), float(0.14), h2), isFlower).mul(present);
    const spread = mix(float(0.28), float(0.16), isFlower);
    const lift = isFlower.mul(mix(float(0.1), float(0.26), h1));
    const tilt = mix(float(1.35), float(0.9), isFlower);
    const g = positionGeometry;
    const yaw = h1.mul(6.283).add(sub.z);
    const tilted = vec3(g.x, g.y.mul(cos(tilt)), g.y.mul(sin(tilt)).negate()).mul(size);
    const leafYaw = mix(yaw, h1.sub(0.5).mul(0.8), isFlower);
    const offset = rotateY(vec3(sub.x, 0, sub.y), yaw).mul(spread);
    const phase = time.mul(1.5).add(world.x.mul(0.3));
    const sway = vec3(windVector.x, 0, windVector.y).mul(sin(phase).mul(0.03).add(0.035)).mul(isFlower).mul(g.y);
    m.positionNode = vec3(world.x, lift, world.y).add(offset).add(rotateY(tilted.add(vec3(0, 0, size.mul(0.5).mul(float(1).sub(isFlower)))), leafYaw)).add(sway);

    const cell = mix(floor(h2.mul(LEAF_CELLS)).add(FLOWER_CELLS), floor(h2.mul(FLOWER_CELLS)), isFlower);
    const sample = texture(atlasTex, accentCellUV(cell, uv()));
    const species = hash12(floor(world.mul(0.085)).add(4.2));
    const petal = mix(
      mix(surfaceColor('flowerWhite'), surfaceColor('flowerYellow'), step(0.35, species)),
      mix(surfaceColor('flowerViolet'), surfaceColor('flowerPink'), step(0.82, species)),
      step(0.62, species),
    );
    const centre = float(1).sub(smoothstep(0.08, 0.16, length(uv().sub(0.5))));
    const lum = dot(sample.rgb, vec3(0.3, 0.59, 0.11));
    const flower = mix(petal.mul(lum.mul(2.1)), sample.rgb, centre.mul(0.85));
    const leaf = sample.rgb.mul(colorUniform(LEAF_TINT)).mul(h1.mul(0.3).add(0.8));
    m.colorNode = mix(leaf, flower, isFlower);
    m.opacityNode = sample.a;
    m.alphaTest = 0.5;
    m.alphaToCoverage = smoothEdges;
    m.roughnessNode = mix(float(0.55), float(0.7), isFlower);
    m.metalnessNode = float(0);
    const mesh = new InstancedMesh(geo, m, cfg.accents * cfg.accents);
    mesh.name = 'meadow-accents';
    mesh.frustumCulled = false;
    mesh.receiveShadow = true;
    mesh.visible = false;
    meshes.push(mesh);
    disposables.push(geo, m);
  }

  let alive = true;
  void ready
    .then(() => {
      if (alive) for (const mesh of meshes) mesh.visible = true;
    })
    .catch((err: unknown) => console.warn('[grass] meadow atlas unavailable', err));

  return {
    meshes,
    dispose: () => {
      alive = false;
      for (const d of disposables) d.dispose();
    },
  };
}
