import {
  BufferAttribute,
  BufferGeometry,
  DoubleSide,
  InstancedMesh,
  MeshStandardNodeMaterial,
  type Node,
} from 'three/webgpu';
import {
  abs,
  attribute,
  cos,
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
  time,
  vec2,
  vec3,
} from 'three/tsl';
import type { QualityTier } from '../platform/quality';
import { focusPoint, windVector } from './context';
import { pavingTSL } from './courtyard';
import { rng } from './random';
import { surfaceColor, surfaceNoiseAt } from './surfaces';
import { lakeTSL, rimTSL, streamTSL } from './terrain';
import { hash12 } from './tsl-utils';
import { runnelDistanceTSL } from './waterfall';

type FloatNode = Node<'float'>;
type Vec2Node = Node<'vec2'>;

export const GRASS_TIERS: Record<QualityTier, { side: number; patch: number; flowers: number }> = {
  low: { side: 70, patch: 30, flowers: 0 },
  medium: { side: 120, patch: 44, flowers: 26 },
  high: { side: 150, patch: 52, flowers: 34 },
};

function tuftGeometry(blades: number, seed: number): BufferGeometry {
  const r = rng(seed);
  const pos: number[] = [];
  const nrm: number[] = [];
  const blade: number[] = [];
  const idx: number[] = [];
  const rows = 3;
  for (let b = 0; b < blades; b++) {
    const ang = (b / blades) * Math.PI * 2 + r() * 0.8;
    const ox = Math.cos(ang);
    const oz = Math.sin(ang);
    const h = 0.17 + r() * 0.15;
    const lean = 0.15 + r() * 0.3;
    const w = 0.034 + r() * 0.016;
    const off = r() * 0.08;
    const base = pos.length / 3;
    for (let i = 0; i <= rows; i++) {
      const t = i / rows;
      const cx = ox * (off + lean * t * t * h);
      const cz = oz * (off + lean * t * t * h);
      const ww = w * (1 - t * 0.92);
      pos.push(cx - oz * ww, h * t, cz + ox * ww, cx + oz * ww, h * t, cz - ox * ww);
      nrm.push(ox * 0.25, 1, oz * 0.25, ox * 0.25, 1, oz * 0.25);
      blade.push(t, r(), t, r());
      if (i < rows) {
        const a = base + i * 2;
        idx.push(a, a + 2, a + 1, a + 1, a + 2, a + 3);
      }
    }
  }
  const g = new BufferGeometry();
  g.setAttribute('position', new BufferAttribute(new Float32Array(pos), 3));
  g.setAttribute('normal', new BufferAttribute(new Float32Array(nrm), 3));
  g.setAttribute('blade', new BufferAttribute(new Float32Array(blade), 2));
  g.setIndex(idx);
  return g;
}

function flowerGeometry(): BufferGeometry {
  const pos: number[] = [0, 0, 0, 0.012, 0.3, 0, -0.012, 0.3, 0];
  const nrm: number[] = [0, 0, 1, 0, 0, 1, 0, 0, 1];
  const blade: number[] = [0, 0, 1, 0, 1, 0];
  const idx: number[] = [0, 1, 2];
  const petals = 5;
  const c = pos.length / 3;
  pos.push(0, 0.31, 0);
  nrm.push(0, 1, 0);
  blade.push(1, 1);
  for (let i = 0; i < petals * 2; i++) {
    const a = (i / (petals * 2)) * Math.PI * 2;
    const rad = i % 2 === 0 ? 0.075 : 0.03;
    pos.push(Math.cos(a) * rad, 0.315, Math.sin(a) * rad);
    nrm.push(0, 1, 0);
    blade.push(1, 1);
    idx.push(c, c + 1 + ((i + 1) % (petals * 2)), c + 1 + i);
  }
  const g = new BufferGeometry();
  g.setAttribute('position', new BufferAttribute(new Float32Array(pos), 3));
  g.setAttribute('normal', new BufferAttribute(new Float32Array(nrm), 3));
  g.setAttribute('blade', new BufferAttribute(new Float32Array(blade), 2));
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
  const edge = smoothstep(patch / 2, patch / 2 - 6, max(abs(d.x), abs(d.y)));
  return { world, id, edge };
}

function groundDensity(p: Vec2Node): { bare: FloatNode; bank: FloatNode; pave: FloatNode } {
  const st = streamTSL(p);
  const wd = min(st.sdf, lakeTSL(p));
  const rim = smoothstep(0.6, 1.6, rimTSL(p));
  const pave = pavingTSL(p, { distance: wd, side: step(0, st.s) });
  const paveK = mix(float(1), float(1).sub(pave.stone).mul(0.2), pave.cover).mul(float(1).sub(pave.apron.mul(0.6)));
  const water = smoothstep(0.15, 0.7, wd);
  const bank = smoothstep(2.5, 0.6, wd).mul(water);
  const runnel = smoothstep(0.7, 1.5, runnelDistanceTSL(p));
  return { bare: water.mul(rim).mul(paveK).mul(runnel), bank, pave: pave.cover };
}

export interface GrassField {
  meshes: InstancedMesh[];
  dispose(): void;
}

export function createGrassField(tier: QualityTier): GrassField {
  const cfg = GRASS_TIERS[tier];
  const meshes: InstancedMesh[] = [];
  const disposables: { dispose(): void }[] = [];
  const bladeAttr = attribute<'vec2'>('blade', 'vec2');
  const t = bladeAttr.x;

  {
    const geo = tuftGeometry(tier === 'low' ? 3 : 4, 31);
    const m = new MeshStandardNodeMaterial();
    m.name = 'grass-field';
    m.side = DoubleSide;
    const { world, id, edge } = cellPosition(cfg.side, cfg.patch, 0);
    const meadow = surfaceNoiseAt(world.mul(0.031), 'r');
    const clumps = surfaceNoiseAt(world.mul(0.11), 'g');
    const { bare, bank } = groundDensity(world);
    const density = smoothstep(0.18, 0.42, clumps.mul(0.6).add(meadow.mul(0.4)));
    const h = hash12(id.add(3.1));
    const height = mix(float(0.55), float(1.35), meadow).mul(h.mul(0.5).add(0.75)).add(bank.mul(0.9));
    const k = bare.mul(edge).mul(max(density, bank));
    const scale = k.mul(height).mul(smoothstep(0.05, 0.2, k));
    const yaw = h.mul(6.283);
    const pos = positionGeometry;
    const rx = pos.x.mul(cos(yaw)).sub(pos.z.mul(sin(yaw)));
    const rz = pos.x.mul(sin(yaw)).add(pos.z.mul(cos(yaw)));
    const local = vec3(rx, pos.y, rz).mul(scale);
    const phase = time.mul(1.7).add(world.x.mul(0.27)).add(world.y.mul(0.19));
    const gust = sin(phase).mul(0.5).add(sin(phase.mul(2.3).add(1.1)).mul(0.2)).add(0.6);
    const bend = t.mul(t).mul(scale);
    const away = world.sub(focusPoint.xz);
    const push = normalize(away.add(vec2(0.001, 0))).mul(smoothstep(1.3, 0.2, length(away)).mul(0.45));
    const sway = vec3(windVector.x, 0, windVector.y).mul(gust.mul(0.22)).add(vec3(push.x, 0, push.y)).mul(bend);
    m.positionNode = vec3(world.x, 0, world.y).add(local).add(sway).sub(vec3(0, bend.mul(length(push)).mul(0.3), 0));

    const lush = mix(surfaceColor('grassLush'), surfaceColor('grass'), smoothstep(0.3, 0.7, meadow));
    const dry = smoothstep(0.66, 0.9, surfaceNoiseAt(world.mul(0.031), 'g')).mul(0.6);
    const tip = mix(mix(surfaceColor('grassTip'), surfaceColor('grassDry'), dry), lush, 0.35);
    const value = mix(float(0.72), float(1.18), surfaceNoiseAt(world.mul(0.017).add(0.21), 'g'));
    m.colorNode = mix(lush.mul(0.45), tip, t).mul(bladeAttr.y.mul(0.25).add(0.85)).mul(value);
    m.roughnessNode = float(0.75);
    m.metalnessNode = float(0);
    const mesh = new InstancedMesh(geo, m, cfg.side * cfg.side);
    mesh.name = 'grass-field';
    mesh.frustumCulled = false;
    mesh.receiveShadow = true;
    meshes.push(mesh);
    disposables.push(geo, m);
  }

  if (cfg.flowers > 0) {
    const geo = flowerGeometry();
    const m = new MeshStandardNodeMaterial();
    m.name = 'wildflowers';
    m.side = DoubleSide;
    const { world, id, edge } = cellPosition(cfg.flowers, cfg.patch, 91);
    const { bare, pave } = groundDensity(world);
    const meadow = surfaceNoiseAt(world.mul(0.045).add(0.37), 'r');
    const h = hash12(id.add(8.7));
    const k = bare.mul(edge).mul(smoothstep(0.45, 0.62, meadow)).mul(float(1).sub(pave));
    const scale = k.mul(h.mul(0.5).add(0.8)).mul(smoothstep(0.05, 0.2, k));
    const pos = positionGeometry;
    const phase = time.mul(1.5).add(world.x.mul(0.3));
    const sway = vec3(windVector.x, 0, windVector.y).mul(sin(phase).mul(0.04).add(0.05)).mul(t);
    m.positionNode = vec3(world.x, 0, world.y).add(pos.mul(scale)).add(sway);
    const pick = hash12(id.add(1.9));
    const petal = mix(
      mix(surfaceColor('flowerWhite'), surfaceColor('flowerYellow'), smoothstep(0.3, 0.31, pick)),
      mix(surfaceColor('flowerViolet'), surfaceColor('flowerPink'), smoothstep(0.8, 0.81, pick)),
      smoothstep(0.6, 0.61, pick),
    );
    m.colorNode = mix(surfaceColor('grassLush').mul(0.7), petal, bladeAttr.y);
    m.roughnessNode = float(0.6);
    m.metalnessNode = float(0);
    const mesh = new InstancedMesh(geo, m, cfg.flowers * cfg.flowers);
    mesh.name = 'wildflowers';
    mesh.frustumCulled = false;
    meshes.push(mesh);
    disposables.push(geo, m);
  }

  return {
    meshes,
    dispose: () => {
      for (const d of disposables) d.dispose();
    },
  };
}
