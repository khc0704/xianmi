// Sword trail (劍光): pooled world-space glow ribbon, white-hot core with a thunder-blue edge.
// Owner: technical artist #2 (creatures). See docs/tech/creatures.md §8.
import {
  BufferAttribute,
  BufferGeometry,
  DoubleSide,
  DynamicDrawUsage,
  Mesh,
  MeshBasicNodeMaterial,
  Vector3,
  type Node,
} from 'three/webgpu';
import { attribute, exp, float, mix, sin, smoothstep, time, vec3 } from 'three/tsl';
import type { QualityTier } from '../platform/quality';
import { THUNDER_CORE, THUNDER_GLOW } from './character-material';

export interface SwordTrail {
  readonly mesh: Mesh;
  /** Add a sample (world space): blade base, blade tip, swing pivot (chest), pressure 0..1. */
  stroke(base: Vector3, tip: Vector3, pivot: Vector3, pressure: number, thunder: boolean): void;
  /** End the current stroke; the next `stroke` starts a new ribbon. */
  lift(): void;
  update(dt: number): void;
  clear(): void;
  dispose(): void;
}

const LIFE = 0.22;
const REACH = 1.06;
const ARC_STEP = (7 * Math.PI) / 180;
const TIER: Record<QualityTier, { capacity: number; substeps: number }> = {
  high: { capacity: 72, substeps: 5 },
  medium: { capacity: 48, substeps: 3 },
  low: { capacity: 28, substeps: 2 },
};

const hexVec3 = (hex: string): Node<'vec3'> => {
  const n = parseInt(hex.slice(1), 16);
  const lin = (c: number) => ((c / 255) <= 0.04045 ? c / 255 / 12.92 : ((c / 255 + 0.055) / 1.055) ** 2.4);
  return vec3(lin((n >> 16) & 255), lin((n >> 8) & 255), lin(n & 255));
};

type GlowMaterial = MeshBasicNodeMaterial & { emissiveNode: Node | null };

function trailMaterial(): MeshBasicNodeMaterial {
  const m = new MeshBasicNodeMaterial() as GlowMaterial;
  m.name = 'creature-sword-trail';
  m.transparent = true;
  m.depthWrite = false;
  m.side = DoubleSide;
  const d = attribute<'vec4'>('trailData', 'vec4');
  const across = d.x;
  const along = d.y;
  const alpha = d.z;
  const thunder = d.w;
  const off = across.sub(0.82).div(0.07);
  const core = exp(off.mul(off).negate());
  const body = smoothstep(0.1, 0.9, across).pow(2).mul(smoothstep(1.0, 0.92, across)).mul(0.5);
  const crackle = sin(time.mul(53).add(along.mul(23))).mul(sin(time.mul(31).sub(along.mul(9)))).mul(0.5).add(0.5);
  const flicker = mix(float(1), crackle.mul(0.7).add(0.55), thunder);
  const gain = mix(float(1.1), float(1.9), thunder).mul(flicker);
  const color = mix(hexVec3(THUNDER_GLOW), hexVec3(THUNDER_CORE), core).mul(gain);
  m.colorNode = vec3(0, 0, 0);
  m.emissiveNode = color;
  m.opacityNode = body.max(core).mul(alpha);
  return m;
}

/** World-space ribbon; add `mesh` anywhere in the scene graph (its world matrix stays identity). */
export function createSwordTrail(tier: QualityTier): SwordTrail {
  const { capacity, substeps } = TIER[tier];
  const base = new Float32Array(capacity * 3);
  const tip = new Float32Array(capacity * 3);
  const age = new Float32Array(capacity);
  const pressure = new Float32Array(capacity);
  const thunderOf = new Float32Array(capacity);
  const along = new Float32Array(capacity);
  const strokeOf = new Int32Array(capacity);
  let head = 0;
  let count = 0;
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
  mesh.name = 'sword-trail';
  mesh.frustumCulled = false;
  mesh.matrixAutoUpdate = false;
  mesh.matrixWorldAutoUpdate = false;
  mesh.renderOrder = 6;

  const slot = (i: number) => (head - count + i + capacity * 2) % capacity;

  const append = (b: Vector3, t: Vector3, p: number, th: number) => {
    const prev = count > 0 ? slot(count - 1) : -1;
    const continues = drawing && prev >= 0 && strokeOf[prev] === strokeId;
    const dist = continues ? Math.hypot(t.x - tip[prev * 3]!, t.y - tip[prev * 3 + 1]!, t.z - tip[prev * 3 + 2]!) : 0;
    const s = head;
    base.set([b.x, b.y, b.z], s * 3);
    tip.set([t.x, t.y, t.z], s * 3);
    age[s] = 0;
    pressure[s] = p;
    thunderOf[s] = th;
    along[s] = continues ? along[prev]! + dist : 0;
    strokeOf[s] = strokeId;
    head = (head + 1) % capacity;
    count = Math.min(capacity, count + 1);
  };

  const a = new Vector3();
  const b = new Vector3();
  const pivot = new Vector3();
  const prevBase = new Vector3();
  const prevTip = new Vector3();
  const sb = new Vector3();
  const st = new Vector3();
  const arcPoint = (out: Vector3, from: Vector3, to: Vector3, p0: Vector3, p1: Vector3, s: number) => {
    pivot.lerpVectors(p0, p1, s);
    a.copy(from).sub(p0);
    b.copy(to).sub(p1);
    const r = a.length() + (b.length() - a.length()) * s;
    return out.copy(a.normalize()).lerp(b.normalize(), s).normalize().multiplyScalar(r).add(pivot);
  };

  const stroke = (bNow: Vector3, tNow: Vector3, pivotNow: Vector3, p: number, thunder: boolean) => {
    const th = thunder ? 1 : 0;
    const prev = count > 0 ? slot(count - 1) : -1;
    if (!drawing) {
      strokeId++;
      drawing = true;
    } else if (prev >= 0 && strokeOf[prev] === strokeId) {
      prevBase.fromArray(base, prev * 3);
      prevTip.fromArray(tip, prev * 3);
      a.copy(prevTip).sub(lastPivot).normalize();
      b.copy(tNow).sub(pivotNow).normalize();
      const angle = Math.acos(Math.min(1, Math.max(-1, a.dot(b))));
      const n = Math.min(substeps, Math.floor(angle / ARC_STEP));
      const p0 = pressure[prev]!;
      for (let i = 1; i <= n; i++) {
        const s = i / (n + 1);
        arcPoint(sb, prevBase, bNow, lastPivot, pivotNow, s);
        arcPoint(st, prevTip, tNow, lastPivot, pivotNow, s);
        append(sb, st, p0 + (p - p0) * s, th);
      }
    }
    append(bNow, tNow, p, th);
    lastPivot.copy(pivotNow);
  };

  const outer = new Vector3();
  const pt = new Vector3();
  let v = 0;
  const vertex = (s: number, outerEdge: boolean) => {
    pt.fromArray(base, s * 3);
    if (outerEdge) pt.lerp(outer.fromArray(tip, s * 3), REACH);
    positions.set([pt.x, pt.y, pt.z], v * 3);
    const life = Math.min(1, age[s]! / LIFE);
    const fade = 1 - life * life * (3 - 2 * life);
    data.set([outerEdge ? 1 : 0, along[s]!, pressure[s]! * fade, thunderOf[s]!], v * 4);
    v++;
  };

  const update = (dt: number) => {
    for (let i = 0; i < count; i++) age[slot(i)]! += dt;
    while (count > 0 && age[slot(0)]! >= LIFE) count--;
    v = 0;
    for (let i = 0; i + 1 < count; i++) {
      const s0 = slot(i);
      const s1 = slot(i + 1);
      if (strokeOf[s0] !== strokeOf[s1]) continue;
      vertex(s0, false);
      vertex(s0, true);
      vertex(s1, false);
      vertex(s1, false);
      vertex(s0, true);
      vertex(s1, true);
    }
    geometry.setDrawRange(0, v);
    mesh.visible = v > 0;
    if (v > 0) {
      posAttr.clearUpdateRanges();
      posAttr.addUpdateRange(0, v * 3);
      posAttr.needsUpdate = true;
      dataAttr.clearUpdateRanges();
      dataAttr.addUpdateRange(0, v * 4);
      dataAttr.needsUpdate = true;
    }
  };

  return {
    mesh,
    stroke,
    lift: () => {
      drawing = false;
    },
    update,
    clear: () => {
      count = 0;
      drawing = false;
      geometry.setDrawRange(0, 0);
      mesh.visible = false;
    },
    dispose: () => {
      geometry.dispose();
      material.dispose();
    },
  };
}
