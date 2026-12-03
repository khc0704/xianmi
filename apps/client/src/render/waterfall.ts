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
import { attribute, cameraPosition, cross, float, length, mix, normalize, smoothstep, step, time, uv, vec2, vec3 } from 'three/tsl';
import { rimRadius } from '@xianmi/shared';
import { blob } from './flora';
import { mergeGeometries, paint } from './geometry';
import { applyTransparentMRT, colorUniform } from './materials';
import { worldColor } from './palette';
import { createSurfaceMaterial, surfaceColor, surfaceNoiseAt } from './surfaces';
import { rng } from './random';

const WATERFALL_THETA = 1.25;
const HALF_WIDTH = 1.05;
const RUNNEL = 7;

export function waterfallLip(): { at: Vector3; flow: Vector3 } {
  const flow = new Vector3(Math.cos(WATERFALL_THETA), 0, Math.sin(WATERFALL_THETA));
  return { at: flow.clone().multiplyScalar(rimRadius(WATERFALL_THETA) - 0.3), flow };
}

const FALL_TIME = 3.6;
const LAUNCH_SPEED = 3.2;

function sheetGeometry(at: Vector3, flow: Vector3, halfWidth: number): BufferGeometry {
  const side = new Vector3(-flow.z, 0, flow.x);
  const runnelRows = 10;
  const rows = runnelRows + 32;
  const cols = 6;
  const pos: number[] = [];
  const uvs: number[] = [];
  const idx: number[] = [];
  const p = new Vector3();
  for (let i = 0; i <= rows; i++) {
    const fallRow = i - runnelRows;
    const t = fallRow / (rows - runnelRows);
    const tau = Math.max(0, t) * FALL_TIME;
    const spread = 1 + tau * 0.22;
    for (let j = 0; j <= cols; j++) {
      const a = j / cols - 0.5;
      p.copy(at)
        .addScaledVector(flow, fallRow < 0 ? (fallRow / runnelRows) * RUNNEL : LAUNCH_SPEED * tau + Math.cos(a * Math.PI) * 0.25 * tau)
        .addScaledVector(side, a * halfWidth * 2 * (fallRow < 0 ? 0.55 + 0.45 * (1 + fallRow / runnelRows) : spread) + (fallRow < 0 ? Math.sin(fallRow * 0.9) * 0.35 : 0));
      p.y = fallRow < 0 ? 0.03 : 0.03 - 4.9 * tau * tau;
      pos.push(p.x, p.y, p.z);
      uvs.push(j / cols, fallRow < 0 ? (fallRow / runnelRows) * 0.08 : t);
    }
  }
  for (let i = 0; i < rows; i++) {
    for (let j = 0; j < cols; j++) {
      const a = i * (cols + 1) + j;
      const b = a + cols + 1;
      idx.push(a, b, a + 1, a + 1, b, b + 1);
    }
  }
  const g = new BufferGeometry();
  g.setAttribute('position', new BufferAttribute(new Float32Array(pos), 3));
  g.setAttribute('uv', new BufferAttribute(new Float32Array(uvs), 2));
  g.setIndex(idx);
  g.computeVertexNormals();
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
  const streak = surfaceNoiseAt(vec2(across.mul(2.2), fall.mul(0.45).sub(time.mul(0.32))), 'g');
  const fine = surfaceNoiseAt(vec2(across.mul(5), fall.mul(1.6).sub(time.mul(0.9))), 'b');
  const foam = smoothstep(0.3, 0.7, streak.mul(0.7).add(fine.mul(0.3)));
  const onGround = step(fall, 0);
  const whiten = foam.mul(mix(float(0.6), float(0.22), onGround)).add(fall.mul(0.5)).clamp(0, 1);
  m.colorNode = mix(surfaceColor('water'), surfaceColor('foam'), whiten);
  m.roughnessNode = float(0.3);
  m.metalnessNode = float(0);
  const edges = smoothstep(0, 0.2, across).mul(float(1).sub(smoothstep(0.8, 1, across)));
  const bottom = float(1).sub(smoothstep(0.42, 0.6, fall));
  m.opacityNode = edges.mul(mix(float(0.55), float(1), foam)).mul(bottom).mul(smoothstep(-0.08, -0.05, fall));
  applyTransparentMRT(m);
  return m;
}

function mistGeometry(at: Vector3, flow: Vector3): BufferGeometry {
  const r = rng(0x3a7e);
  const centres: number[] = [];
  const corners: number[] = [];
  const sizes: number[] = [];
  const seeds: number[] = [];
  const idx: number[] = [];
  const puffs: [number, number][] = [];
  for (let i = 0; i < 3; i++) puffs.push([0.12 + r() * 0.15, 1.8 + r() * 0.8]);
  for (let i = 0; i < 9; i++) puffs.push([0.5 + r() * 0.15, 9 + r() * 8]);
  let max = 0;
  puffs.forEach(([t, size], i) => {
    const tau = t * FALL_TIME;
    const c = at.clone().addScaledVector(flow, LAUNCH_SPEED * tau + (r() - 0.5) * 3);
    c.x += (r() - 0.5) * 3;
    c.z += (r() - 0.5) * 3;
    c.y = 0.03 - 4.9 * tau * tau + (r() - 0.5) * 2;
    max = Math.max(max, size);
    const seed = r();
    for (const [x, y] of [[-1, -1], [1, -1], [1, 1], [-1, 1]] as const) {
      centres.push(c.x, c.y, c.z);
      corners.push(x, y);
      sizes.push(size);
      seeds.push(seed);
    }
    const b = i * 4;
    idx.push(b, b + 1, b + 2, b, b + 2, b + 3);
  });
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
  m.colorNode = mix(colorUniform(worldColor('cloudShade')), colorUniform(worldColor('cloud')), smoothstep(-1, 0.6, corner.y));
  m.opacityNode = falloff.mul(falloff).mul(mix(float(0.35), float(1), billow)).mul(0.5);
  applyTransparentMRT(m);
  return m;
}

function lipRocks(at: Vector3, flow: Vector3): BufferGeometry {
  const side = new Vector3(-flow.z, 0, flow.x);
  const spots: [number, number, number, number][] = [
    [-1.9, 0.15, 1.0, 3],
    [1.95, 0.1, 0.85, 7],
    [-2.8, -0.4, 0.6, 11],
    [2.9, -0.5, 0.55, 13],
    [-0.9, -RUNNEL - 0.3, 0.42, 17],
    [0.7, -RUNNEL - 0.1, 0.36, 19],
  ];
  return mergeGeometries(
    spots.map(([s, f, size, seed]) => {
      const g = blob(1, [1.1 * size, 0.75 * size, 0.95 * size], 0.6, seed, 1);
      const c = at.clone().addScaledVector(side, s).addScaledVector(flow, f);
      g.translate(c.x, 0.3 * size, c.z);
      return paint(g, 0.6);
    }),
  );
}

export function runnelDistanceTSL(p: Node<'vec2'>): Node<'float'> {
  const { at, flow } = waterfallLip();
  const a = vec2(at.x, at.z);
  const d = vec2(flow.x, flow.z);
  const rel = p.sub(a);
  const along = rel.dot(d).clamp(-RUNNEL, 0);
  return length(rel.sub(d.mul(along)));
}

export interface Waterfall {
  meshes: Mesh[];
  dispose(): void;
}

export function createWaterfall(): Waterfall {
  const { at, flow } = waterfallLip();
  const sheet = new Mesh(sheetGeometry(at, flow, HALF_WIDTH), sheetMaterial());
  sheet.name = 'waterfall';
  sheet.renderOrder = 2;
  const mist = new Mesh(mistGeometry(at, flow), mistMaterial());
  mist.name = 'waterfall-mist';
  mist.renderOrder = 3;
  const rocks = new Mesh(lipRocks(at, flow), createSurfaceMaterial('rock', { name: 'waterfall-rocks', scale: 1.1, moss: 0.7 }));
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
