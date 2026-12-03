import {
  BufferAttribute,
  BufferGeometry,
  DoubleSide,
  Mesh,
  MeshBasicNodeMaterial,
  MeshStandardNodeMaterial,
  Vector3,
} from 'three/webgpu';
import { attribute, cameraPosition, cross, float, length, mix, normalize, smoothstep, time, uv, vec2, vec3 } from 'three/tsl';
import { STREAM, STREAM_DIR, STREAM_ORIGIN, rimDistance } from '@xianmi/shared';
import { applyTransparentMRT } from './materials';
import { worldColor } from './palette';
import { colorUniform } from './materials';
import { surfaceColor, surfaceNoiseAt } from './surfaces';
import { rng } from './random';

function streamCentre(u: number): Vector3 {
  const c = STREAM.wiggleA * Math.sin(u * STREAM.freqA + STREAM.phaseA) + STREAM.wiggleB * Math.sin(u * STREAM.freqB + STREAM.phaseB);
  return new Vector3(STREAM_ORIGIN.x + STREAM_DIR.x * u - STREAM_DIR.z * c, 0, STREAM_ORIGIN.z + STREAM_DIR.z * u + STREAM_DIR.x * c);
}

function findLip(): { at: Vector3; flow: Vector3; halfWidth: number } {
  let lo = 0;
  let hi: number = STREAM.uMax;
  for (let u = 0; u <= STREAM.uMax; u += 0.5) {
    const p = streamCentre(u);
    if (rimDistance(p.x, p.z) < 0) {
      hi = u;
      lo = u - 0.5;
      break;
    }
  }
  for (let i = 0; i < 30; i++) {
    const mid = (lo + hi) / 2;
    const p = streamCentre(mid);
    if (rimDistance(p.x, p.z) > 0) lo = mid;
    else hi = mid;
  }
  const u = lo - 0.4;
  const at = streamCentre(u);
  const flow = streamCentre(u + 0.5).sub(streamCentre(u - 0.5)).normalize();
  const halfWidth = STREAM.halfWidth + STREAM.widthVar * Math.sin(u * STREAM.widthFreq + STREAM.widthPhase);
  return { at, flow, halfWidth };
}

const FALL_TIME = 3.6;
const LAUNCH_SPEED = 3.2;

function sheetGeometry(at: Vector3, flow: Vector3, halfWidth: number): BufferGeometry {
  const side = new Vector3(-flow.z, 0, flow.x);
  const rows = 32;
  const cols = 6;
  const pos: number[] = [];
  const uvs: number[] = [];
  const idx: number[] = [];
  const p = new Vector3();
  for (let i = 0; i <= rows; i++) {
    const t = i / rows;
    const tau = t * FALL_TIME;
    const spread = 1 + tau * 0.22;
    for (let j = 0; j <= cols; j++) {
      const a = j / cols - 0.5;
      p.copy(at)
        .addScaledVector(flow, LAUNCH_SPEED * tau + Math.cos(a * Math.PI) * 0.25 * tau)
        .addScaledVector(side, a * halfWidth * 2 * spread);
      p.y = 0.03 - 4.9 * tau * tau;
      pos.push(p.x, p.y, p.z);
      uvs.push(j / cols, t);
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
  const whiten = foam.mul(0.6).add(fall.mul(0.5)).clamp(0, 1);
  m.colorNode = mix(surfaceColor('water'), surfaceColor('foam'), whiten);
  m.roughnessNode = float(0.3);
  m.metalnessNode = float(0);
  const edges = smoothstep(0, 0.2, across).mul(float(1).sub(smoothstep(0.8, 1, across)));
  const bottom = float(1).sub(smoothstep(0.42, 0.6, fall));
  m.opacityNode = edges.mul(mix(float(0.55), float(1), foam)).mul(bottom);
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
  for (let i = 0; i < 3; i++) puffs.push([0.1 + r() * 0.15, 3 + r() * 1.5]);
  for (let i = 0; i < 9; i++) puffs.push([0.5 + r() * 0.15, 9 + r() * 8]);
  for (let i = 0; i < 3; i++) puffs.push([-(0.2 + r() * 0.3), 4 + r() * 2.5]);
  let max = 0;
  puffs.forEach(([t, size], i) => {
    const plume = t < 0;
    const tau = Math.abs(t) * FALL_TIME;
    const c = at.clone().addScaledVector(flow, LAUNCH_SPEED * tau + (r() - 0.5) * 3);
    c.x += (r() - 0.5) * 3;
    c.z += (r() - 0.5) * 3;
    c.y = plume ? 1.5 + r() * 2.5 : 0.03 - 4.9 * tau * tau + (r() - 0.5) * 2;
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

export interface Waterfall {
  meshes: Mesh[];
  dispose(): void;
}

export function createWaterfall(): Waterfall {
  const { at, flow, halfWidth } = findLip();
  const sheet = new Mesh(sheetGeometry(at, flow, halfWidth), sheetMaterial());
  sheet.name = 'waterfall';
  sheet.renderOrder = 2;
  const mist = new Mesh(mistGeometry(at, flow), mistMaterial());
  mist.name = 'waterfall-mist';
  mist.renderOrder = 3;
  return {
    meshes: [sheet, mist],
    dispose: () => {
      for (const m of [sheet, mist]) {
        m.geometry.dispose();
        (m.material as MeshBasicNodeMaterial).dispose();
      }
    },
  };
}
