import {
  BufferAttribute,
  BufferGeometry,
  DoubleSide,
  DynamicDrawUsage,
  Mesh,
  MeshBasicNodeMaterial,
  Vector3,
} from 'three/webgpu';
import { attribute, clamp, float, max, mix, sin, smoothstep, time, vec2 } from 'three/tsl';
import { renderState } from './context';
import { applyTransparentMRT, colorUniform, noiseAt } from './materials';
import { inkColors, pigmentColor } from './palette';

export interface SwordTrail {
  readonly mesh: Mesh;
  stroke(base: Vector3, tip: Vector3, pivot: Vector3, pressure: number, thunder: boolean): void;
  lift(): void;
  update(dt: number): void;
  clear(): void;
  dispose(): void;
}

interface Sample {
  base: Vector3;
  tip: Vector3;
  age: number;
  pressure: number;
  thunder: number;
  along: number;
  stroke: number;
}

const LIFE = 0.26;
const REACH = 1.08;
const ARC_STEP = (8 * Math.PI) / 180;
const TIER = {
  high: { capacity: 72, substeps: 4 },
  medium: { capacity: 48, substeps: 3 },
  low: { capacity: 28, substeps: 2 },
} as const;

function trailMaterial(): MeshBasicNodeMaterial {
  const m = new MeshBasicNodeMaterial();
  m.name = 'ink-sword-trail';
  m.transparent = true;
  m.depthWrite = false;
  m.side = DoubleSide;
  const d = attribute<'vec4'>('trailData', 'vec4');
  const across = d.x;
  const along = d.y;
  const alpha = d.z;
  const thunder = d.w;
  const streak = noiseAt(vec2(along.mul(0.55), across.mul(0.3)), 'a');
  const grain = noiseAt(vec2(along.mul(2.1), across.mul(1.6)), 'b');
  const threshold = mix(float(0.78), float(0.22), across).add(float(0.6).sub(alpha).mul(0.45));
  const coverage = smoothstep(threshold.sub(0.07), threshold.add(0.07), streak.add(grain.sub(0.5).mul(0.25)));
  const edges = smoothstep(0.0, 0.18, across).mul(smoothstep(1.0, 0.9, across));
  const inkOpacity = coverage.mul(edges).mul(clamp(alpha.mul(1.8), 0, 1)).mul(0.94);
  const ink = mix(colorUniform(inkColors[1]!), colorUniform(inkColors[0]!), grain.mul(0.6));
  const flicker = sin(time.mul(41).add(along.mul(7))).mul(0.2).add(0.8);
  const band = smoothstep(0.82, 0.94, across.add(grain.sub(0.5).mul(0.14))).mul(thunder).mul(flicker);
  m.colorNode = mix(ink, colorUniform(pigmentColor('gamboge')).mul(1.12), clamp(band.mul(1.4), 0, 1));
  m.opacityNode = max(inkOpacity, band.mul(clamp(alpha.mul(2), 0, 1)));
  applyTransparentMRT(m);
  return m;
}

export function createSwordTrail(): SwordTrail {
  const { capacity, substeps } = TIER[renderState.tier];
  const samples: Sample[] = [];
  const pool: Sample[] = Array.from({ length: capacity }, () => ({
    base: new Vector3(),
    tip: new Vector3(),
    age: 0,
    pressure: 0,
    thunder: 0,
    along: 0,
    stroke: 0,
  }));
  let strokeId = 0;
  let drawing = false;
  const lastPivot = new Vector3();

  const maxVerts = (capacity - 1) * 6;
  const positions = new Float32Array(maxVerts * 3);
  const data = new Float32Array(maxVerts * 4);
  const posAttr = new BufferAttribute(positions, 3).setUsage(DynamicDrawUsage);
  const dataAttr = new BufferAttribute(data, 4).setUsage(DynamicDrawUsage);
  const geometry = new BufferGeometry();
  geometry.setAttribute('position', posAttr);
  geometry.setAttribute('trailData', dataAttr);
  geometry.setDrawRange(0, 0);
  const material = trailMaterial();
  const mesh = new Mesh(geometry, material);
  mesh.frustumCulled = false;
  mesh.matrixAutoUpdate = false;
  mesh.renderOrder = 6;

  const take = (): Sample => {
    const s = samples.length < capacity ? pool[samples.length]! : samples.shift()!;
    samples.push(s);
    return s;
  };

  const append = (base: Vector3, tip: Vector3, pressure: number, thunder: number) => {
    const prev = samples[samples.length - 1];
    const continues = drawing && prev !== undefined && prev.stroke === strokeId;
    const along = continues ? prev.along + prev.tip.distanceTo(tip) : 0;
    const s = take();
    s.base.copy(base);
    s.tip.copy(tip);
    s.age = 0;
    s.pressure = pressure;
    s.thunder = thunder;
    s.along = along;
    s.stroke = strokeId;
  };

  const a = new Vector3();
  const b = new Vector3();
  const pivot = new Vector3();
  const ib = new Vector3();
  const it = new Vector3();
  const arcPoint = (out: Vector3, from: Vector3, to: Vector3, p0: Vector3, p1: Vector3, s: number) => {
    pivot.lerpVectors(p0, p1, s);
    a.copy(from).sub(p0);
    b.copy(to).sub(p1);
    const r = a.length() + (b.length() - a.length()) * s;
    return out.copy(a.normalize()).lerp(b.normalize(), s).normalize().multiplyScalar(r).add(pivot);
  };

  const stroke = (base: Vector3, tip: Vector3, pivotNow: Vector3, pressure: number, thunder: boolean) => {
    const prev = samples[samples.length - 1];
    if (!drawing) {
      strokeId++;
      drawing = true;
    } else if (prev && prev.stroke === strokeId) {
      a.copy(prev.tip).sub(lastPivot).normalize();
      b.copy(tip).sub(pivotNow).normalize();
      const angle = Math.acos(Math.min(1, Math.max(-1, a.dot(b))));
      const n = Math.min(substeps, Math.floor(angle / ARC_STEP));
      const prevBase = ib.copy(prev.base);
      const prevTip = it.copy(prev.tip);
      const prevPressure = prev.pressure;
      for (let i = 1; i <= n; i++) {
        const s = i / (n + 1);
        const sb = new Vector3();
        const st = new Vector3();
        arcPoint(sb, prevBase, base, lastPivot, pivotNow, s);
        arcPoint(st, prevTip, tip, lastPivot, pivotNow, s);
        append(sb, st, prevPressure + (pressure - prevPressure) * s, thunder ? 1 : 0);
      }
    }
    append(base, tip, pressure, thunder ? 1 : 0);
    lastPivot.copy(pivotNow);
  };

  const outer = new Vector3();
  const writeVertex = (i: number, p: Vector3, across: number, s: Sample) => {
    positions[i * 3] = p.x;
    positions[i * 3 + 1] = p.y;
    positions[i * 3 + 2] = p.z;
    const fade = 1 - smoothstep01(s.age / LIFE);
    data[i * 4] = across;
    data[i * 4 + 1] = s.along;
    data[i * 4 + 2] = s.pressure * fade;
    data[i * 4 + 3] = s.thunder;
  };
  const outerOf = (s: Sample) => outer.copy(s.tip).sub(s.base).multiplyScalar(REACH).add(s.base);

  const update = (dt: number) => {
    for (const s of samples) s.age += dt;
    while (samples.length > 0 && samples[0]!.age >= LIFE) {
      const old = samples.shift()!;
      samples.push(old);
      samples.pop();
      pool.push(pool.splice(pool.indexOf(old), 1)[0]!);
    }
    let v = 0;
    for (let i = 0; i + 1 < samples.length; i++) {
      const s0 = samples[i]!;
      const s1 = samples[i + 1]!;
      if (s0.stroke !== s1.stroke) continue;
      writeVertex(v++, s0.base, 0, s0);
      writeVertex(v++, outerOf(s0), 1, s0);
      writeVertex(v++, s1.base, 0, s1);
      writeVertex(v++, s1.base, 0, s1);
      writeVertex(v++, outerOf(s0), 1, s0);
      writeVertex(v++, outerOf(s1), 1, s1);
    }
    geometry.setDrawRange(0, v);
    posAttr.needsUpdate = true;
    dataAttr.needsUpdate = true;
  };

  return {
    mesh,
    stroke,
    lift: () => {
      drawing = false;
    },
    update,
    clear: () => {
      samples.length = 0;
      drawing = false;
    },
    dispose: () => {
      geometry.dispose();
      material.dispose();
    },
  };
}

function smoothstep01(x: number): number {
  const t = x < 0 ? 0 : x > 1 ? 1 : x;
  return t * t * (3 - 2 * t);
}
