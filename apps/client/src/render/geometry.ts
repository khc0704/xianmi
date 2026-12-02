// Geometry helpers: per-vertex ink attributes and merging (keeps draw calls low).
// (three/addons' BufferGeometryUtils imports bare `three`, which the project forbids — hence our own.)
// Owner: technical artist (render team).
import { BufferAttribute, BufferGeometry, Euler, Matrix4, Quaternion, Vector3 } from 'three/webgpu';

/**
 * Tag a geometry with a constant `ink` attribute: x = ink tone of the lit side (0 焦 … 1 paper),
 * y = pigment amount (0..1), z = free per-use channel (mist fade, sway weight …).
 */
export function paint(geo: BufferGeometry, tone: number, pigment = 0, extra = 0): BufferGeometry {
  const n = geo.getAttribute('position').count;
  const arr = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) {
    arr[i * 3] = tone;
    arr[i * 3 + 1] = pigment;
    arr[i * 3 + 2] = extra;
  }
  geo.setAttribute('ink', new BufferAttribute(arr, 3));
  return geo;
}

/** Set the `ink` attribute per vertex from a callback receiving the vertex position. */
export function paintBy(
  geo: BufferGeometry,
  fn: (p: Vector3, i: number) => readonly [number, number, number],
): BufferGeometry {
  const pos = geo.getAttribute('position');
  const arr = new Float32Array(pos.count * 3);
  const p = new Vector3();
  for (let i = 0; i < pos.count; i++) {
    p.fromBufferAttribute(pos, i);
    const [a, b, c] = fn(p, i);
    arr[i * 3] = a;
    arr[i * 3 + 1] = b;
    arr[i * 3 + 2] = c;
  }
  geo.setAttribute('ink', new BufferAttribute(arr, 3));
  return geo;
}

const _m = new Matrix4();
const _q = new Quaternion();
const _e = new Euler();
const _s = new Vector3();

/** Apply a TRS transform in place and return the geometry (chainable). */
export function place(
  geo: BufferGeometry,
  pos: readonly [number, number, number] = [0, 0, 0],
  rot: readonly [number, number, number] = [0, 0, 0],
  scale: number | readonly [number, number, number] = 1,
): BufferGeometry {
  _e.set(rot[0], rot[1], rot[2]);
  _q.setFromEuler(_e);
  if (typeof scale === 'number') _s.set(scale, scale, scale);
  else _s.set(scale[0], scale[1], scale[2]);
  _m.compose(new Vector3(pos[0], pos[1], pos[2]), _q, _s);
  geo.applyMatrix4(_m);
  return geo;
}

/**
 * Merge geometries sharing the attributes `position`, `normal` and `ink` (others are dropped).
 * Indexed and non-indexed inputs are both fine; the result is indexed.
 */
export function mergeGeometries(geos: BufferGeometry[]): BufferGeometry {
  const names = ['position', 'normal', 'ink'] as const;
  let vCount = 0;
  let iCount = 0;
  for (const g of geos) {
    for (const n of names) {
      if (!g.getAttribute(n)) throw new Error(`mergeGeometries: missing attribute ${n}`);
    }
    const c = g.getAttribute('position').count;
    vCount += c;
    iCount += g.index ? g.index.count : c;
  }
  const out = new BufferGeometry();
  for (const n of names) {
    const arr = new Float32Array(vCount * 3);
    let off = 0;
    for (const g of geos) {
      const a = g.getAttribute(n);
      for (let i = 0; i < a.count; i++) {
        arr[(off + i) * 3] = a.getX(i);
        arr[(off + i) * 3 + 1] = a.getY(i);
        arr[(off + i) * 3 + 2] = a.getZ(i);
      }
      off += a.count;
    }
    out.setAttribute(n, new BufferAttribute(arr, 3));
  }
  const index = vCount > 65535 ? new Uint32Array(iCount) : new Uint16Array(iCount);
  let io = 0;
  let vo = 0;
  for (const g of geos) {
    const c = g.getAttribute('position').count;
    if (g.index) {
      for (let i = 0; i < g.index.count; i++) index[io++] = g.index.getX(i) + vo;
    } else {
      for (let i = 0; i < c; i++) index[io++] = i + vo;
    }
    vo += c;
  }
  out.setIndex(new BufferAttribute(index, 1));
  out.computeBoundingSphere();
  out.computeBoundingBox();
  for (const g of geos) g.dispose();
  return out;
}

/** Displace vertices along their normals by `fn(p)` metres (call computeVertexNormals after). */
export function displace(geo: BufferGeometry, fn: (p: Vector3) => number): BufferGeometry {
  const pos = geo.getAttribute('position');
  const nrm = geo.getAttribute('normal');
  const p = new Vector3();
  const n = new Vector3();
  for (let i = 0; i < pos.count; i++) {
    p.fromBufferAttribute(pos, i);
    n.fromBufferAttribute(nrm, i);
    const d = fn(p);
    pos.setXYZ(i, p.x + n.x * d, p.y + n.y * d, p.z + n.z * d);
  }
  pos.needsUpdate = true;
  return geo;
}
