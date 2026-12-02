// Enemy geometry helpers: skinned parts (rigid or blended bone weights) and merging.
// Owner: technical artist #2 (enemies).
import { BufferAttribute, BufferGeometry, IcosahedronGeometry, Vector3 } from 'three/webgpu';
import { valueNoise3 } from './random';

export type Influences = readonly (readonly [bone: number, weight: number])[];

export function skinBy(geo: BufferGeometry, fn: (p: Vector3) => Influences): BufferGeometry {
  const pos = geo.getAttribute('position');
  // Uint32: the WebGL2 backend binds only 32-bit integer arrays with vertexAttribIPointer (uvec4 input).
  const idx = new Uint32Array(pos.count * 4);
  const wts = new Float32Array(pos.count * 4);
  const p = new Vector3();
  for (let i = 0; i < pos.count; i++) {
    p.fromBufferAttribute(pos, i);
    const inf = fn(p);
    const n = Math.min(4, inf.length);
    let sum = 0;
    for (let k = 0; k < n; k++) sum += inf[k]![1];
    for (let k = 0; k < n; k++) {
      idx[i * 4 + k] = inf[k]![0];
      wts[i * 4 + k] = sum > 0 ? inf[k]![1] / sum : k === 0 ? 1 : 0;
    }
  }
  geo.setAttribute('skinIndex', new BufferAttribute(idx, 4));
  geo.setAttribute('skinWeight', new BufferAttribute(wts, 4));
  return geo;
}

export const skinRigid = (geo: BufferGeometry, bone: number): BufferGeometry => skinBy(geo, () => [[bone, 1]]);

/** Linear blend between two bones along a 1D coordinate (t0 → all `a`, t1 → all `b`). */
export function blend(a: number, b: number, t: number, t0: number, t1: number): Influences {
  const u = Math.min(1, Math.max(0, (t - t0) / (t1 - t0)));
  const s = u * u * (3 - 2 * u);
  return [
    [a, 1 - s],
    [b, s],
  ];
}

const MERGED = [
  ['position', 3, Float32Array],
  ['normal', 3, Float32Array],
  ['ink', 3, Float32Array],
  ['skinIndex', 4, Uint32Array],
  ['skinWeight', 4, Float32Array],
] as const;

/** Merge skinned parts (position, normal, ink, skinIndex, skinWeight) into one indexed geometry. */
export function mergeSkinned(parts: BufferGeometry[]): BufferGeometry {
  let vCount = 0;
  let iCount = 0;
  for (const g of parts) {
    for (const [name] of MERGED) {
      if (!g.getAttribute(name)) throw new Error(`mergeSkinned: missing attribute ${name}`);
    }
    const c = g.getAttribute('position').count;
    vCount += c;
    iCount += g.index ? g.index.count : c;
  }
  const out = new BufferGeometry();
  for (const [name, size, Arr] of MERGED) {
    const arr = new Arr(vCount * size);
    let off = 0;
    for (const g of parts) {
      const src = g.getAttribute(name).array;
      arr.set(src as ArrayLike<number>, off);
      off += src.length;
    }
    out.setAttribute(name, new BufferAttribute(arr, size));
  }
  const index = vCount > 65535 ? new Uint32Array(iCount) : new Uint16Array(iCount);
  let io = 0;
  let vo = 0;
  for (const g of parts) {
    const c = g.getAttribute('position').count;
    if (g.index) for (let i = 0; i < g.index.count; i++) index[io++] = g.index.getX(i) + vo;
    else for (let i = 0; i < c; i++) index[io++] = i + vo;
    vo += c;
  }
  out.setIndex(new BufferAttribute(index, 1));
  out.computeBoundingSphere();
  out.computeBoundingBox();
  for (const g of parts) g.dispose();
  return out;
}

/** Faceted boulder: icosahedron with positional noise (non-indexed, stays watertight). */
export function rock(
  radius: number,
  scale: readonly [number, number, number],
  roughness: number,
  seed: number,
  detail = 1,
): BufferGeometry {
  const geo = new IcosahedronGeometry(radius, detail);
  geo.deleteAttribute('uv');
  const pos = geo.getAttribute('position');
  const p = new Vector3();
  for (let i = 0; i < pos.count; i++) {
    p.fromBufferAttribute(pos, i);
    const d = p.clone().normalize();
    const n =
      valueNoise3(d.x * 1.7 + seed, d.y * 1.7 - seed * 0.3, d.z * 1.7 + seed * 0.7) * 0.7 +
      valueNoise3(d.x * 4.1 - seed, d.y * 4.1 + seed, d.z * 4.1) * 0.3;
    const r = 1 + (n - 0.5) * 2 * roughness;
    pos.setXYZ(i, p.x * r * scale[0], p.y * r * scale[1], p.z * r * scale[2]);
  }
  geo.computeVertexNormals();
  return geo;
}

/** Average normals of coincident vertices (lathe / sphere seams) so smooth bodies show no crease. */
export function weldNormals(geo: BufferGeometry): BufferGeometry {
  const pos = geo.getAttribute('position');
  const nrm = geo.getAttribute('normal');
  const groups = new Map<string, number[]>();
  for (let i = 0; i < pos.count; i++) {
    const key = `${Math.round(pos.getX(i) * 1e4)},${Math.round(pos.getY(i) * 1e4)},${Math.round(pos.getZ(i) * 1e4)}`;
    const g = groups.get(key);
    if (g) g.push(i);
    else groups.set(key, [i]);
  }
  const n = new Vector3();
  for (const ids of groups.values()) {
    if (ids.length < 2) continue;
    n.set(0, 0, 0);
    for (const i of ids) n.add(new Vector3(nrm.getX(i), nrm.getY(i), nrm.getZ(i)));
    n.normalize();
    for (const i of ids) nrm.setXYZ(i, n.x, n.y, n.z);
  }
  nrm.needsUpdate = true;
  return geo;
}
