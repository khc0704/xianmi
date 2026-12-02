// Creature geometry: procedural parts with per-vertex PBR surface data and bone weights, merged per kind.
// Owner: technical artist #2 (creatures). Concepts: docs/tech/creatures.md §2.
import {
  BufferAttribute,
  BufferGeometry,
  CatmullRomCurve3,
  Color,
  IcosahedronGeometry,
  LatheGeometry,
  Quaternion,
  SphereGeometry,
  Vector2,
  Vector3,
} from 'three/webgpu';

export type Vec3 = readonly [number, number, number];
export type Influences = readonly (readonly [bone: number, weight: number])[];

export interface Surface {
  color: string | Color;
  rough: number;
  metal?: number;
  /** Emissive mask 0..1 (glow colour comes from the material). */
  glow?: number;
  /** Free per-kind channel (moss allowance, cloth sway weight …). */
  aux?: number;
}

const v3 = (p: Vec3 | Vector3): Vector3 => (p instanceof Vector3 ? p.clone() : new Vector3(p[0], p[1], p[2]));

function hash3(x: number, y: number, z: number): number {
  let h = Math.imul(x | 0, 374761393) ^ Math.imul(y | 0, 668265263) ^ Math.imul(z | 0, 1440662683);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

/** Smooth 3D value noise in [0, 1]. */
export function noise3(x: number, y: number, z: number): number {
  const xi = Math.floor(x);
  const yi = Math.floor(y);
  const zi = Math.floor(z);
  const f = (t: number) => t * t * (3 - 2 * t);
  const u = f(x - xi);
  const v = f(y - yi);
  const w = f(z - zi);
  const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
  const c = (dx: number, dy: number, dz: number) => hash3(xi + dx, yi + dy, zi + dz);
  return lerp(
    lerp(lerp(c(0, 0, 0), c(1, 0, 0), u), lerp(c(0, 1, 0), c(1, 1, 0), u), v),
    lerp(lerp(c(0, 0, 1), c(1, 0, 1), u), lerp(c(0, 1, 1), c(1, 1, 1), u), v),
    w,
  );
}

// ---------------------------------------------------------------------------------------------
// Surface + skin attributes
// ---------------------------------------------------------------------------------------------

export function paintBy(geo: BufferGeometry, fn: (p: Vector3, n: Vector3) => Surface): BufferGeometry {
  const pos = geo.getAttribute('position');
  const nrm = geo.getAttribute('normal');
  const col = new Float32Array(pos.count * 3);
  const surf = new Float32Array(pos.count * 4);
  const p = new Vector3();
  const n = new Vector3();
  const c = new Color();
  for (let i = 0; i < pos.count; i++) {
    p.fromBufferAttribute(pos, i);
    n.fromBufferAttribute(nrm, i);
    const s = fn(p, n);
    c.set(s.color);
    col.set([c.r, c.g, c.b], i * 3);
    surf.set([s.rough, s.metal ?? 0, s.glow ?? 0, s.aux ?? 0], i * 4);
  }
  geo.setAttribute('color', new BufferAttribute(col, 3));
  geo.setAttribute('surf', new BufferAttribute(surf, 4));
  return geo;
}

export const paint = (geo: BufferGeometry, s: Surface): BufferGeometry => paintBy(geo, () => s);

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

/** Smooth blend from bone `a` to bone `b` as `t` goes from `t0` to `t1`. */
export function blend(a: number, b: number, t: number, t0: number, t1: number): Influences {
  const u = Math.min(1, Math.max(0, (t - t0) / (t1 - t0)));
  const s = u * u * (3 - 2 * u);
  return [
    [a, 1 - s],
    [b, s],
  ];
}

/** Blend along the segment from `from` to `to` (projected parameter), bone `a` near `from`, `b` near `to`. */
export function skinAlong(geo: BufferGeometry, from: Vec3, to: Vec3, a: number, b: number, t0 = 0.85, t1 = 1.05) {
  const A = v3(from);
  const d = v3(to).sub(A);
  const len2 = d.lengthSq();
  const tmp = new Vector3();
  return skinBy(geo, (p) => blend(a, b, tmp.copy(p).sub(A).dot(d) / len2, t0, t1));
}

const ATTRS = [
  ['position', 3, Float32Array],
  ['normal', 3, Float32Array],
  ['color', 3, Float32Array],
  ['surf', 4, Float32Array],
  ['skinIndex', 4, Uint32Array],
  ['skinWeight', 4, Float32Array],
] as const;

/** Merge painted + skinned parts into one indexed geometry (one draw call). */
export function mergeParts(parts: BufferGeometry[]): BufferGeometry {
  let vCount = 0;
  let iCount = 0;
  for (const g of parts) {
    for (const [name] of ATTRS) if (!g.getAttribute(name)) throw new Error(`mergeParts: missing ${name}`);
    const c = g.getAttribute('position').count;
    vCount += c;
    iCount += g.index ? g.index.count : c;
  }
  const out = new BufferGeometry();
  for (const [name, size, Arr] of ATTRS) {
    const arr = new Arr(vCount * size);
    let off = 0;
    for (const g of parts) {
      const src = g.getAttribute(name).array as ArrayLike<number>;
      arr.set(src, off);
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

// ---------------------------------------------------------------------------------------------
// Primitives (all return geometry with position + normal, no uv)
// ---------------------------------------------------------------------------------------------

const Y = new Vector3(0, 1, 0);

/** Rotate a +Y-aligned geometry so +Y points from `a` to `b`, then move its origin to `a`. */
function alignY(geo: BufferGeometry, a: Vector3, b: Vector3): BufferGeometry {
  const dir = b.clone().sub(a).normalize();
  geo.applyQuaternion(new Quaternion().setFromUnitVectors(Y, dir));
  geo.translate(a.x, a.y, a.z);
  return geo;
}

export function ellipsoid(radii: Vec3, at: Vec3, rot: Vec3 = [0, 0, 0], w = 16, h = 12): BufferGeometry {
  const g = new SphereGeometry(1, w, h);
  g.deleteAttribute('uv');
  g.scale(radii[0], radii[1], radii[2]);
  g.rotateX(rot[0]);
  g.rotateY(rot[1]);
  g.rotateZ(rot[2]);
  g.translate(at[0], at[1], at[2]);
  return g;
}

/** Closed tapered capsule from `a` (radius r0) to `b` (radius r1). */
export function limb(a: Vec3 | Vector3, b: Vec3 | Vector3, r0: number, r1: number, radial = 10): BufferGeometry {
  const A = v3(a);
  const B = v3(b);
  const len = A.distanceTo(B);
  const prof: Vector2[] = [];
  const cap = 4;
  for (let i = 0; i <= cap; i++) {
    const t = (i / cap) * (Math.PI / 2);
    prof.push(new Vector2(Math.sin(t) * r0, -Math.cos(t) * r0));
  }
  for (let i = 0; i <= cap; i++) {
    const t = (i / cap) * (Math.PI / 2);
    prof.push(new Vector2(Math.cos(t) * r1, len + Math.sin(t) * r1));
  }
  const g = new LatheGeometry(prof, radial);
  g.deleteAttribute('uv');
  g.computeVertexNormals();
  weldNormals(g);
  return alignY(g, A, B);
}

/** Tapered tube along a Catmull-Rom curve, closed with a cap sphere at the start. */
export function tube(points: (Vec3 | Vector3)[], r0: number, r1: number, radial = 7, segs = 10): BufferGeometry {
  const curve = new CatmullRomCurve3(points.map(v3));
  const pos: number[] = [];
  const nrm: number[] = [];
  const n = new Vector3();
  const b = new Vector3();
  const tmp = new Vector3();
  for (let i = 0; i <= segs; i++) {
    const t = i / segs;
    const p = curve.getPointAt(t);
    const tan = curve.getTangentAt(t);
    n.copy(Math.abs(tan.y) > 0.95 ? new Vector3(1, 0, 0) : Y).cross(tan).normalize();
    b.copy(tan).cross(n).normalize();
    const r = i === segs ? 0.0005 : r0 + (r1 - r0) * t;
    for (let k = 0; k <= radial; k++) {
      const a = (k / radial) * Math.PI * 2;
      tmp.copy(n).multiplyScalar(Math.cos(a)).addScaledVector(b, Math.sin(a));
      pos.push(p.x + tmp.x * r, p.y + tmp.y * r, p.z + tmp.z * r);
      nrm.push(tmp.x, tmp.y, tmp.z);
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
  g.setIndex(idx);
  const start = curve.getPointAt(0);
  const capG = new SphereGeometry(r0, radial, 5);
  capG.deleteAttribute('uv');
  capG.translate(start.x, start.y, start.z);
  return joinPlain([g, capG]);
}

/** Merge position + normal only (for building a part from primitives before painting). */
export function joinPlain(geos: BufferGeometry[]): BufferGeometry {
  let v = 0;
  let ic = 0;
  for (const g of geos) {
    v += g.getAttribute('position').count;
    ic += g.index ? g.index.count : g.getAttribute('position').count;
  }
  const pos = new Float32Array(v * 3);
  const nrm = new Float32Array(v * 3);
  const index = new Uint32Array(ic);
  let vo = 0;
  let io = 0;
  for (const g of geos) {
    const c = g.getAttribute('position').count;
    pos.set(g.getAttribute('position').array as ArrayLike<number>, vo * 3);
    nrm.set(g.getAttribute('normal').array as ArrayLike<number>, vo * 3);
    if (g.index) for (let i = 0; i < g.index.count; i++) index[io++] = g.index.getX(i) + vo;
    else for (let i = 0; i < c; i++) index[io++] = i + vo;
    vo += c;
    g.dispose();
  }
  const out = new BufferGeometry();
  out.setAttribute('position', new BufferAttribute(pos, 3));
  out.setAttribute('normal', new BufferAttribute(nrm, 3));
  out.setIndex(new BufferAttribute(index, 1));
  return out;
}

/** Faceted boulder: icosahedron with positional noise (non-indexed, stays watertight). */
export function rock(radius: number, scale: Vec3, roughness: number, seed: number, at: Vec3 = [0, 0, 0], rot: Vec3 = [0, 0, 0], detail = 1) {
  const geo = new IcosahedronGeometry(radius, detail);
  geo.deleteAttribute('uv');
  const pos = geo.getAttribute('position');
  const p = new Vector3();
  for (let i = 0; i < pos.count; i++) {
    p.fromBufferAttribute(pos, i);
    const d = p.clone().normalize();
    const n =
      noise3(d.x * 1.7 + seed, d.y * 1.7 - seed * 0.3, d.z * 1.7 + seed * 0.7) * 0.7 +
      noise3(d.x * 4.1 - seed, d.y * 4.1 + seed, d.z * 4.1) * 0.3;
    const r = 1 + (n - 0.5) * 2 * roughness;
    pos.setXYZ(i, p.x * r * scale[0], p.y * r * scale[1], p.z * r * scale[2]);
  }
  geo.computeVertexNormals();
  geo.rotateX(rot[0]);
  geo.rotateY(rot[1]);
  geo.rotateZ(rot[2]);
  geo.translate(at[0], at[1], at[2]);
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
  const t = new Vector3();
  for (const ids of groups.values()) {
    if (ids.length < 2) continue;
    n.set(0, 0, 0);
    for (const i of ids) n.add(t.fromBufferAttribute(nrm, i));
    n.normalize();
    for (const i of ids) nrm.setXYZ(i, n.x, n.y, n.z);
  }
  nrm.needsUpdate = true;
  return geo;
}

/** Displace vertices along their normals by `fn(p)` metres, then recompute + weld normals. */
export function displace(geo: BufferGeometry, fn: (p: Vector3, n: Vector3) => number): BufferGeometry {
  const pos = geo.getAttribute('position');
  const nrm = geo.getAttribute('normal');
  const p = new Vector3();
  const n = new Vector3();
  for (let i = 0; i < pos.count; i++) {
    p.fromBufferAttribute(pos, i);
    n.fromBufferAttribute(nrm, i);
    const d = fn(p, n);
    pos.setXYZ(i, p.x + n.x * d, p.y + n.y * d, p.z + n.z * d);
  }
  geo.computeVertexNormals();
  return weldNormals(geo);
}
