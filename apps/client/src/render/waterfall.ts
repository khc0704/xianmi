import {
  BufferAttribute,
  BufferGeometry,
  DoubleSide,
  Mesh,
  MeshBasicNodeMaterial,
  MeshStandardNodeMaterial,
  Vector3,
  type Node,
} from 'three/webgpu';
import { attribute, cameraPosition, cross, float, length, max, mix, normalize, positionWorld, smoothstep, step, time, uv, vec2, vec3 } from 'three/tsl';
import { STREAM_DIR, rimRadius } from '@xianmi/shared';
import { blob } from './flora';
import { mergeGeometries, paint } from './geometry';
import { applyTransparentMRT, colorUniform } from './materials';
import { worldColor } from './palette';
import { createSurfaceMaterial, surfaceColor, surfaceNoiseAt } from './surfaces';
import { rng } from './random';

const WATERFALL_THETA = 1.25;
const RIM_RUNNEL = 7;
const TAU_SCALE = 3.6;
const RUNNEL_SCALE = 90;
const POOL_SEGMENTS = 14;
const POOL_RINGS = 3;
const POOL_LENGTH = 1.5;
const POOL_WIDTH = 0.95;
const POOL_DRIFT = 0.45;
const POOL_HEIGHT = 0.035;

export interface FallSpec {
  at: Vector3;
  flow: Vector3;
  halfWidth: number;
  runnel: number;
  launch: number;
  fallTime: number;
  rows: number;
  fade: readonly [number, number];
  plunge: number;
  mist: 'cloud' | 'plunge';
}

export function waterfallLip(): { at: Vector3; flow: Vector3 } {
  const flow = new Vector3(Math.cos(WATERFALL_THETA), 0, Math.sin(WATERFALL_THETA));
  return { at: flow.clone().multiplyScalar(rimRadius(WATERFALL_THETA) + 0.02), flow };
}

function rimFall(): FallSpec {
  const { at, flow } = waterfallLip();
  at.y = 0.05;
  return { at, flow, halfWidth: 1.05, runnel: RIM_RUNNEL, launch: 3.2, fallTime: 3.6, rows: 32, fade: [0.42, 0.6], plunge: 0, mist: 'cloud' };
}

const smooth = (a: number, b: number, x: number) => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};

function sheetGeometry(falls: FallSpec[]): BufferGeometry {
  const cols = 6;
  const runnelRows = 10;
  const pos: number[] = [];
  const uvs: number[] = [];
  const looks: number[] = [];
  const idx: number[] = [];
  const p = new Vector3();
  for (const f of falls) {
    const side = new Vector3(-f.flow.z, 0, f.flow.x);
    const rows = runnelRows + f.rows;
    const base = pos.length / 3;
    for (let i = 0; i <= rows; i++) {
      const fallRow = i - runnelRows;
      const t = Math.max(0, fallRow / f.rows);
      const tau = t * f.fallTime;
      const back = fallRow < 0 ? (fallRow / runnelRows) * f.runnel : 0;
      const narrow = fallRow < 0 ? 0.55 + 0.45 * (1 + fallRow / runnelRows) : 1 + tau * 0.22;
      const meander = fallRow < 0 ? Math.sin(fallRow * 0.9) * 0.35 * (f.runnel / RIM_RUNNEL) : 0;
      const start = fallRow < 0 ? smooth(0, 0.3, 1 + fallRow / runnelRows) : 1;
      const bottom = 1 - smooth(f.fade[0], f.fade[1], t);
      const lip = Math.exp(-((fallRow - 0.5) ** 2) / 3);
      const plunge = f.plunge * smooth(0.55, 1, t);
      for (let j = 0; j <= cols; j++) {
        const a = j / cols - 0.5;
        p.copy(f.at)
          .addScaledVector(f.flow, fallRow < 0 ? back : f.launch * tau + Math.cos(a * Math.PI) * 0.25 * tau)
          .addScaledVector(side, a * f.halfWidth * 2 * narrow + meander);
        p.y = f.at.y - (fallRow < 0 ? 0 : 4.9 * tau * tau);
        pos.push(p.x, p.y, p.z);
        uvs.push(j / cols, fallRow < 0 ? back / RUNNEL_SCALE : tau / TAU_SCALE);
        looks.push(start * bottom, Math.min(1, lip * 0.5 + plunge));
      }
    }
    for (let i = 0; i < rows; i++) {
      for (let j = 0; j < cols; j++) {
        const a = base + i * (cols + 1) + j;
        const b = a + cols + 1;
        idx.push(a, b, a + 1, a + 1, b, b + 1);
      }
    }
  }
  const pools = new Array<number>(pos.length / 3).fill(0);
  const along = new Vector3(STREAM_DIR.x, 0, STREAM_DIR.z);
  const across = new Vector3(-STREAM_DIR.z, 0, STREAM_DIR.x);
  for (const f of falls) {
    if (f.plunge <= 0) continue;
    const reach = f.fallTime * (f.launch + 0.25);
    const centre = f.at.clone().addScaledVector(f.flow, reach).addScaledVector(along, POOL_DRIFT);
    const base = pos.length / 3;
    for (let k = 0; k <= POOL_RINGS; k++) {
      const r = k / POOL_RINGS;
      for (let s = 0; s < POOL_SEGMENTS; s++) {
        const a = (s / POOL_SEGMENTS) * Math.PI * 2;
        const x = Math.cos(a) * r;
        const z = Math.sin(a) * r;
        p.copy(centre)
          .addScaledVector(along, x * POOL_LENGTH * (x > 0 ? 1.4 : 0.7))
          .addScaledVector(across, z * POOL_WIDTH);
        pos.push(p.x, POOL_HEIGHT, p.z);
        uvs.push(x, z);
        looks.push(1, 1);
        pools.push(1);
        if (k === 0) break;
      }
    }
    for (let s = 0; s < POOL_SEGMENTS; s++) idx.push(base, base + 1 + ((s + 1) % POOL_SEGMENTS), base + 1 + s);
    for (let k = 1; k < POOL_RINGS; k++) {
      const a0 = base + 1 + (k - 1) * POOL_SEGMENTS;
      const b0 = base + 1 + k * POOL_SEGMENTS;
      for (let s = 0; s < POOL_SEGMENTS; s++) {
        const s1 = (s + 1) % POOL_SEGMENTS;
        idx.push(a0 + s, a0 + s1, b0 + s, a0 + s1, b0 + s1, b0 + s);
      }
    }
  }
  const g = new BufferGeometry();
  g.setAttribute('position', new BufferAttribute(new Float32Array(pos), 3));
  g.setAttribute('uv', new BufferAttribute(new Float32Array(uvs), 2));
  g.setAttribute('look', new BufferAttribute(new Float32Array(looks), 2));
  g.setAttribute('pool', new BufferAttribute(new Float32Array(pools), 1));
  g.setIndex(idx);
  g.computeVertexNormals();
  g.computeBoundingSphere();
  return g;
}

function sheetMaterial(): MeshStandardNodeMaterial {
  const m = new MeshStandardNodeMaterial();
  m.name = 'waterfall';
  m.transparent = true;
  m.depthWrite = false;
  m.side = DoubleSide;
  const across = uv().x;
  const fall = uv().y;
  const look = attribute<'vec2'>('look', 'vec2');
  const streak = surfaceNoiseAt(vec2(across.mul(2.2), fall.mul(0.45).sub(time.mul(0.32))), 'g');
  const fine = surfaceNoiseAt(vec2(across.mul(5), fall.mul(1.6).sub(time.mul(0.9))), 'b');
  const foam = smoothstep(0.3, 0.7, streak.mul(0.7).add(fine.mul(0.3)));
  const onGround = step(fall, 0);
  const whiten = foam.mul(mix(float(0.6), float(0.22), onGround)).add(fall.mul(0.5)).add(look.y).clamp(0, 1);
  const body = mix(surfaceColor('riverDeep'), surfaceColor('riverShallow'), 0.32);
  const edges = smoothstep(0, 0.2, across).mul(float(1).sub(smoothstep(0.8, 1, across)));
  const sheetOpacity = edges.mul(mix(float(0.55), float(1), max(foam, look.y))).mul(look.x);

  const pool = attribute<'float'>('pool', 'float');
  const drift = vec2(STREAM_DIR.x, STREAM_DIR.z).mul(time.mul(0.55));
  const wp = positionWorld.xz;
  const churn = surfaceNoiseAt(wp.sub(drift).mul(1.1), 'b')
    .mul(0.6)
    .add(surfaceNoiseAt(wp.sub(drift.mul(1.6)).mul(2.7).add(vec2(0.3, 0.8)), 'g').mul(0.4));
  const radius = length(uv());
  const core = float(1).sub(smoothstep(0, 0.45, radius));
  const rim = float(1).sub(smoothstep(0.2, 1, radius));
  const poolOpacity = smoothstep(0.38, 0.68, churn.add(core.mul(0.35))).mul(rim.mul(rim)).mul(0.85);

  m.colorNode = mix(mix(body, surfaceColor('riverFoam'), whiten), surfaceColor('riverFoam'), pool);
  m.roughnessNode = mix(float(0.3), float(0.6), pool);
  m.metalnessNode = float(0);
  m.opacityNode = mix(sheetOpacity, poolOpacity, pool);
  applyTransparentMRT(m);
  return m;
}

function mistGeometry(falls: FallSpec[]): BufferGeometry {
  const r = rng(0x3a7e);
  const centres: number[] = [];
  const corners: number[] = [];
  const sizes: number[] = [];
  const seeds: number[] = [];
  const idx: number[] = [];
  let max = 0;
  let quad = 0;
  for (const f of falls) {
    const puffs: [number, number, number][] = [];
    if (f.mist === 'cloud') {
      for (let i = 0; i < 3; i++) puffs.push([0.12 + r() * 0.15, 1.8 + r() * 0.8, 3]);
      for (let i = 0; i < 9; i++) puffs.push([0.5 + r() * 0.15, 9 + r() * 8, 3]);
    } else {
      for (let i = 0; i < 7; i++) puffs.push([0.92 + r() * 0.1, 0.9 + r() * 1.1, 1.4]);
    }
    for (const [t, size, spread] of puffs) {
      const tau = t * f.fallTime;
      const c = f.at.clone().addScaledVector(f.flow, f.launch * tau + (r() - 0.5) * spread);
      c.x += (r() - 0.5) * spread;
      c.z += (r() - 0.5) * spread;
      c.y = f.mist === 'cloud' ? f.at.y - 4.9 * tau * tau + (r() - 0.5) * 2 : 0.35 + r() * size * 0.5;
      max = Math.max(max, size);
      const seed = r();
      for (const [x, y] of [[-1, -1], [1, -1], [1, 1], [-1, 1]] as const) {
        centres.push(c.x, c.y, c.z);
        corners.push(x, y);
        sizes.push(size);
        seeds.push(seed);
      }
      const b = quad++ * 4;
      idx.push(b, b + 1, b + 2, b, b + 2, b + 3);
    }
  }
  const g = new BufferGeometry();
  g.setAttribute('position', new BufferAttribute(new Float32Array(centres), 3));
  g.setAttribute('corner', new BufferAttribute(new Float32Array(corners), 2));
  g.setAttribute('size', new BufferAttribute(new Float32Array(sizes), 1));
  g.setAttribute('seed', new BufferAttribute(new Float32Array(seeds), 1));
  g.setIndex(idx);
  g.computeBoundingSphere();
  g.boundingSphere!.radius += max;
  return g;
}

function mistMaterial(): MeshBasicNodeMaterial {
  const m = new MeshBasicNodeMaterial();
  m.name = 'waterfall-mist';
  m.transparent = true;
  m.depthWrite = false;
  const centre = attribute<'vec3'>('position', 'vec3');
  const corner = attribute<'vec2'>('corner', 'vec2');
  const size = attribute<'float'>('size', 'float');
  const seed = attribute<'float'>('seed', 'float');
  const toCam = normalize(cameraPosition.sub(centre));
  const right = normalize(cross(vec3(0, 1, 0), toCam));
  const up = cross(toCam, right);
  const drift = vec3(0, time.mul(0.25).add(seed.mul(7)).sin().mul(size.mul(0.06)), 0);
  m.positionNode = centre.add(right.mul(corner.x.mul(size))).add(up.mul(corner.y.mul(size))).add(drift);
  const d = length(corner);
  const falloff = float(1).sub(smoothstep(0.2, 1, d));
  const billow = surfaceNoiseAt(corner.mul(0.35).add(vec2(seed.mul(3.1), time.mul(0.03))), 'r');
  const cloud = mix(colorUniform(worldColor('cloudShade')), colorUniform(worldColor('cloud')), smoothstep(-1, 0.6, corner.y));
  m.colorNode = mix(cloud, surfaceColor('riverFoam'), 0.35);
  m.opacityNode = falloff.mul(falloff).mul(mix(float(0.35), float(1), billow)).mul(0.5);
  applyTransparentMRT(m);
  return m;
}

function lipRocks(falls: FallSpec[]): BufferGeometry {
  const parts: BufferGeometry[] = [];
  for (const f of falls) {
    const side = new Vector3(-f.flow.z, 0, f.flow.x);
    const k = f.halfWidth / 1.05;
    const spots: [number, number, number, number][] = [
      [-1.9, 0.5, 1.0, 3],
      [1.95, 0.45, 0.85, 7],
      [-2.9, 0.4, 0.6, 11],
      [3.0, 0.4, 0.55, 13],
      [-0.9, -f.runnel - 0.3, 0.42, 17],
      [0.7, -f.runnel - 0.1, 0.36, 19],
    ];
    for (const [s, fwd, size, seed] of spots) {
      const g = blob(1, [1.1 * size * k, 0.75 * size * k, 0.95 * size * k], 0.6, seed, 1);
      const c = f.at.clone().addScaledVector(side, s * k).addScaledVector(f.flow, fwd * k - (f.mist === 'plunge' ? 0.45 : 0));
      g.translate(c.x, f.at.y - 0.1 + 0.3 * size * k, c.z);
      parts.push(paint(g, 0.6));
    }
  }
  return mergeGeometries(parts);
}

export function runnelDistanceTSL(p: Node<'vec2'>): Node<'float'> {
  const { at, flow } = waterfallLip();
  const a = vec2(at.x, at.z);
  const d = vec2(flow.x, flow.z);
  const rel = p.sub(a);
  const along = rel.dot(d).clamp(-RIM_RUNNEL, 0);
  return length(rel.sub(d.mul(along)));
}

export interface Waterfall {
  meshes: Mesh[];
  dispose(): void;
}

export function createWaterfall(extra: FallSpec[] = []): Waterfall {
  const falls = [rimFall(), ...extra];
  const sheet = new Mesh(sheetGeometry(falls), sheetMaterial());
  sheet.name = 'waterfall';
  sheet.renderOrder = 2;
  const mist = new Mesh(mistGeometry(falls), mistMaterial());
  mist.name = 'waterfall-mist';
  mist.renderOrder = 3;
  const rocks = new Mesh(lipRocks(falls), createSurfaceMaterial('rock', { name: 'waterfall-rocks', scale: 1.1, moss: 0.7 }));
  rocks.name = 'waterfall-rocks';
  rocks.castShadow = true;
  rocks.receiveShadow = true;
  return {
    meshes: [sheet, mist, rocks],
    dispose: () => {
      for (const m of [sheet, mist, rocks]) {
        m.geometry.dispose();
        (m.material as MeshBasicNodeMaterial).dispose();
      }
    },
  };
}
