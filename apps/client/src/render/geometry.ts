// Geometry helpers: per-vertex ink attributes and merging (keeps draw calls low).
// (three/addons' BufferGeometryUtils imports bare `three`, which the project forbids — hence our own.)
// Owner: technical artist (render team).
import {
  BufferAttribute,
  BufferGeometry,
  CatmullRomCurve3,
  Euler,
  Matrix4,
  Quaternion,
  Vector3,
} from 'three/webgpu';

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

/** Tapered tube along a Catmull-Rom curve; `ink` filled by `tone(t)` (t = 0 base … 1 tip). */
export function tube(
  points: Vector3[],
  r0: number,
  r1: number,
  tone: (t: number) => number,
  sway: (p: Vector3) => number,
  radial = 6,
  segs = 10,
  pigment = 0,
): BufferGeometry {
  const curve = new CatmullRomCurve3(points);
  const pos: number[] = [];
  const nrm: number[] = [];
  const ink: number[] = [];
  const up = new Vector3(0, 1, 0);
  const n = new Vector3();
  const b = new Vector3();
  const tmp = new Vector3();
  for (let i = 0; i <= segs; i++) {
    const t = i / segs;
    const p = curve.getPointAt(t);
    const tan = curve.getTangentAt(t);
    n.copy(Math.abs(tan.y) > 0.95 ? new Vector3(1, 0, 0) : up).cross(tan).normalize();
    b.copy(tan).cross(n).normalize();
    const r = r0 + (r1 - r0) * t;
    for (let k = 0; k <= radial; k++) {
      const a = (k / radial) * Math.PI * 2;
      tmp.copy(n).multiplyScalar(Math.cos(a)).addScaledVector(b, Math.sin(a));
      pos.push(p.x + tmp.x * r, p.y + tmp.y * r, p.z + tmp.z * r);
      nrm.push(tmp.x, tmp.y, tmp.z);
      ink.push(tone(t), pigment, sway(p));
    }
  }
  const idx: number[] = [];
  const row = radial + 1;
  for (let i = 0; i < segs; i++) {
    for (let k = 0; k < radial; k++) {
      const a = i * row + k;
      const c = (i + 1) * row + k;
      idx.push(a, c, a + 1, a + 1, c, c + 1);
    }
  }
  const g = new BufferGeometry();
  g.setAttribute('position', new BufferAttribute(new Float32Array(pos), 3));
  g.setAttribute('normal', new BufferAttribute(new Float32Array(nrm), 3));
  g.setAttribute('ink', new BufferAttribute(new Float32Array(ink), 3));
  g.setIndex(idx);
  return g;
}

