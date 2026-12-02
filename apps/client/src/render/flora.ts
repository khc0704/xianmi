import {
  BufferAttribute,
  BufferGeometry,
  CatmullRomCurve3,
  DoubleSide,
  IcosahedronGeometry,
  InstancedMesh,
  Matrix4,
  Mesh,
  Quaternion,
  Vector3,
  Euler,
  FrontSide,
  MeshStandardNodeMaterial,
  type Material,
  type Node,
  type Side,
} from 'three/webgpu';
import { attribute, float, mix, positionLocal, positionWorld, sin, smoothstep, time, vec3 } from 'three/tsl';
import { windVector } from './context';
import {
  applySurface,
  bumpNormal,
  createSurfaceMaterial,
  mixSurfaces,
  surfaceColor,
  surfaceNodes,
  surfaceNoiseAt,
  type SurfaceNodes,
} from './surfaces';
import { mergeGeometries, paintBy, tube } from './geometry';
import { CLEAR_RADIUS, isLand, rimRadius, streamCoords, waterDistance, STREAM_DIR, STREAM_ORIGIN } from '@xianmi/shared';
import { fbm2, rng, valueNoise3 } from './random';
import type { Footprint } from './terrain';

function blob(
  radius: number,
  scale: readonly [number, number, number],
  roughness: number,
  seed: number,
  detail = 1,
): BufferGeometry {
  const g = new IcosahedronGeometry(radius, detail);
  const pos = g.getAttribute('position');
  const p = new Vector3();
  for (let i = 0; i < pos.count; i++) {
    p.fromBufferAttribute(pos, i);
    const d = p.clone().normalize();
    const nz = valueNoise3(d.x * 2.2 + seed, d.y * 2.2, d.z * 2.2 - seed) - 0.5;
    const nz2 = valueNoise3(d.x * 5 - seed, d.y * 5, d.z * 5 + seed) - 0.5;
    const k = 1 + nz * roughness + nz2 * roughness * 0.4;
    pos.setXYZ(i, p.x * k * scale[0], p.y * k * scale[1], p.z * k * scale[2]);
  }
  g.deleteAttribute('uv');
  g.computeVertexNormals();
  return g;
}

const swayBy = (height: number, power = 2) => (p: Vector3) =>
  Math.pow(Math.max(0, p.y) / height, power);

function needlePad(
  at: Vector3,
  ang: number,
  scale: number,
  seed: number,
  sway: (p: Vector3) => number,
): BufferGeometry[] {
  const r = rng(Math.floor(seed * 1000));
  const out: BufferGeometry[] = [];
  const n = 3 + Math.floor(r() * 2);
  for (let i = 0; i < n; i++) {
    const a = ang + (i - (n - 1) / 2) * 0.7 + (r() - 0.5) * 0.3;
    const d = (0.5 + r() * 0.6) * scale;
    const c = new Vector3(at.x + Math.cos(a) * d, at.y + (r() - 0.3) * 0.25 * scale, at.z + Math.sin(a) * d);
    const s = scale * (0.7 + r() * 0.4);
    const pad = blob(1, [1.25 * s, 0.38 * s, 0.95 * s], 0.7, seed + i * 1.7);
    pad.rotateY(-a);
    pad.translate(c.x, c.y, c.z);
    paintBy(pad, (p) => [0.24 + Math.max(-0.2, Math.min(0.06, (p.y - c.y) * 0.25)), 0.1, sway(p)]);
    out.push(pad);
  }
  return out;
}

function pineGeometry(seed: number): BufferGeometry {
  const r = rng(seed);
  const H = 7 + r() * 3;
  const parts: BufferGeometry[] = [];
  const lean = (r() - 0.5) * 1.6;
  const trunkPts: Vector3[] = [];
  for (let i = 0; i <= 5; i++) {
    const t = i / 5;
    trunkPts.push(
      new Vector3(
        Math.sin(t * 2.6 + seed) * 0.6 * t + lean * t * t,
        t * H,
        Math.cos(t * 2.1 + seed * 0.7) * 0.35 * t,
      ),
    );
  }
  const sway = swayBy(H, 2);
  parts.push(tube(trunkPts, 0.38, 0.1, (t) => 0.42 - 0.12 * t, sway, 7, 12));
  const trunk = new CatmullRomCurve3(trunkPts);
  const tiers = 4 + Math.floor(r() * 2);
  for (let i = 0; i < tiers; i++) {
    const t = 0.42 + (i / tiers) * 0.55;
    const base = trunk.getPointAt(t);
    const ang = r() * Math.PI * 2;
    const len = (1 - t) * 4.2 + 1.2 + r() * 1.2;
    const dir = new Vector3(Math.cos(ang), 0.18 + r() * 0.2, Math.sin(ang));
    const end = base.clone().addScaledVector(dir, len);
    const mid = base.clone().lerp(end, 0.5).add(new Vector3(0, -0.25 + r() * 0.3, 0));
    parts.push(tube([base, mid, end], 0.12, 0.04, () => 0.3, sway, 5, 5));
    const padScale = 0.75 + (1 - t) * 0.8;
    parts.push(...needlePad(end, ang, padScale, seed + i * 3.3, sway));
  }
  const top = trunk.getPointAt(1);
  parts.push(...needlePad(top.clone().add(new Vector3(0, 0.1, 0)), r() * 6.28, 1.25, seed + 99, sway));
  return mergeGeometries(parts);
}

function bambooGeometry(seed: number): BufferGeometry {
  const r = rng(seed);
  const parts: BufferGeometry[] = [];
  const culms = 6 + Math.floor(r() * 4);
  for (let c = 0; c < culms; c++) {
    const ox = (r() - 0.5) * 1.4;
    const oz = (r() - 0.5) * 1.4;
    const H = 5.5 + r() * 3.5;
    const bend = new Vector3((r() - 0.5) * 1.2, 0, (r() - 0.5) * 1.2);
    const pts = [0, 0.33, 0.66, 1].map(
      (t) => new Vector3(ox + bend.x * t * t, t * H, oz + bend.z * t * t),
    );
    const sway = swayBy(H, 1.6);
    const nodes = Math.round(H / 0.55);
    parts.push(
      tube(
        pts,
        0.06,
        0.035,
        (t) => {
          const f = (t * nodes) % 1;
          return f < 0.1 ? 0.18 : 0.5 - t * 0.08;
        },
        sway,
        5,
        nodes * 2,
      ),
    );
    const curve = new CatmullRomCurve3(pts);
    const leaves = 26 + Math.floor(r() * 14);
    for (let l = 0; l < leaves; l++) {
      const t = 0.45 + r() * 0.55;
      const at = curve.getPointAt(t);
      const ang = r() * Math.PI * 2;
      const len = 0.32 + r() * 0.2;
      const droop = -0.5 - r() * 0.6;
      const leaf = leafBlade(len, 0.045);
      leaf.rotateZ(droop);
      leaf.rotateY(ang);
      leaf.translate(at.x, at.y, at.z);
      paintBy(leaf, (p) => [0.12 + r() * 0.1, 0.25, sway(p) * 1.3]);
      parts.push(leaf);
    }
  }
  return mergeGeometries(parts);
}

function leafBlade(len: number, w: number): BufferGeometry {
  const pos = new Float32Array([0, 0, 0, len * 0.35, 0.01, w, len * 0.35, 0.01, -w, len, -0.02, 0]);
  const g = new BufferGeometry();
  g.setAttribute('position', new BufferAttribute(pos, 3));
  g.setAttribute('normal', new BufferAttribute(new Float32Array([0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0]), 3));
  g.setIndex([0, 2, 1, 1, 2, 3]);
  return g;
}

function plumGeometry(seed: number): BufferGeometry {
  const r = rng(seed);
  const parts: BufferGeometry[] = [];
  const H = 4.2;
  const sway = swayBy(H + 1, 2);
  const trunkPts = [
    new Vector3(0, 0, 0),
    new Vector3(0.5, 1.2, 0.1),
    new Vector3(-0.2, 2.2, 0.3),
    new Vector3(0.4, 3.3, -0.1),
    new Vector3(1.0, H, 0.2),
  ];
  parts.push(tube(trunkPts, 0.3, 0.08, (t) => 0.3 - 0.1 * t, sway, 7, 12));
  const trunk = new CatmullRomCurve3(trunkPts);
  const blossomAt = (p: Vector3) => {
    const bl = blob(0.09 + r() * 0.05, [1, 0.7, 1], 0.6, r() * 50, 0);
    bl.translate(p.x, p.y, p.z);
    paintBy(bl, (q) => [0.86 + r() * 0.08, 0.75 + r() * 0.25, sway(q)]);
    parts.push(bl);
  };
  const branch = (from: Vector3, dir: Vector3, len: number, depth: number) => {
    const p1 = from.clone().addScaledVector(dir, len * 0.5);
    p1.x += (r() - 0.5) * 0.4;
    p1.y += (r() - 0.5) * 0.3;
    const dir2 = dir.clone().add(new Vector3((r() - 0.5) * 0.9, (r() - 0.3) * 0.5, (r() - 0.5) * 0.9)).normalize();
    const p2 = p1.clone().addScaledVector(dir2, len * 0.5);
    parts.push(tube([from, p1, p2], 0.07 * (depth + 1), 0.025, () => 0.24, sway, 4, 4));
    const nb = 3 + Math.floor(r() * 4);
    for (let i = 0; i < nb; i++) blossomAt(p1.clone().lerp(p2, r()).add(new Vector3((r() - 0.5) * 0.3, r() * 0.15, (r() - 0.5) * 0.3)));
    blossomAt(p2);
    if (depth > 0) {
      for (let i = 0; i < 2; i++) {
        const d = dir2.clone().add(new Vector3((r() - 0.5) * 1.4, r() * 0.4, (r() - 0.5) * 1.4)).normalize();
        branch(p2, d, len * 0.6, depth - 1);
      }
    }
  };
  for (let i = 0; i < 5; i++) {
    const t = 0.35 + i * 0.14;
    const from = trunk.getPointAt(Math.min(1, t));
    const ang = (i / 5) * Math.PI * 2 + r();
    branch(from, new Vector3(Math.cos(ang), 0.45 + r() * 0.3, Math.sin(ang)).normalize(), 1.8 + r() * 0.8, 1);
  }
  return mergeGeometries(parts);
}

function rockGeometry(seed: number, flat: boolean): BufferGeometry {
  const g = flat ? blob(1, [1.3, 0.5, 1.0], 0.6, seed, 1) : blob(1, [0.95, 1.1, 0.8], 0.9, seed, 1);
  g.translate(0, flat ? 0.22 : 0.45, 0);
  return paintBy(g, (p) => [0.66 + p.y * 0.05, 0.12, 0]);
}

function grassTuftGeometry(seed: number): BufferGeometry {
  const r = rng(seed);
  const blades = 5;
  const pos: number[] = [];
  const nrm: number[] = [];
  const ink: number[] = [];
  const idx: number[] = [];
  for (let b = 0; b < blades; b++) {
    const ang = (b / blades) * Math.PI * 2 + r() * 0.6;
    const out = new Vector3(Math.cos(ang), 0, Math.sin(ang));
    const side = new Vector3(-out.z, 0, out.x);
    const h = 0.3 + r() * 0.35;
    const lean = 0.25 + r() * 0.35;
    const w = 0.022 + r() * 0.012;
    const base = pos.length / 3;
    const rows = 3;
    for (let i = 0; i <= rows; i++) {
      const t = i / rows;
      const c = out.clone().multiplyScalar(lean * t * t * h + 0.03).setY(h * t);
      const ww = w * (1 - t);
      pos.push(c.x + side.x * ww, c.y, c.z + side.z * ww, c.x - side.x * ww, c.y, c.z - side.z * ww);
      nrm.push(out.x * 0.4, 0.9, out.z * 0.4, out.x * 0.4, 0.9, out.z * 0.4);
      const tone = 0.18 + r() * 0.12;
      ink.push(tone, 0.2, t * t, tone, 0.2, t * t);
      if (i < rows) {
        const a = base + i * 2;
        idx.push(a, a + 2, a + 1, a + 1, a + 2, a + 3);
      }
    }
  }
  const g = new BufferGeometry();
  g.setAttribute('position', new BufferAttribute(new Float32Array(pos), 3));
  g.setAttribute('normal', new BufferAttribute(new Float32Array(nrm), 3));
  g.setAttribute('ink', new BufferAttribute(new Float32Array(ink), 3));
  g.setIndex(idx);
  return g;
}

interface Placement {
  x: number;
  z: number;
  yaw: number;
  scale: number | readonly [number, number, number];
  tilt?: number;
  tiltDir?: number;
}

export interface PropPlan {
  pinesA: Placement[];
  pinesB: Placement[];
  bamboo: Placement[];
  plum: Placement[];
  rocksTall: Placement[];
  rocksFlat: Placement[];
  grass: Placement[];
  footprints: Footprint[];
}

export function planProps(grassCount: number): PropPlan {
  const r = rng(0x7a11);
  const plan: PropPlan = {
    pinesA: [],
    pinesB: [],
    bamboo: [],
    plum: [],
    rocksTall: [],
    rocksFlat: [],
    grass: [],
    footprints: [],
  };
  const clearOK = (x: number, z: number, extra = 0) => Math.hypot(x, z) > CLEAR_RADIUS + extra;
  const fp = (x: number, z: number, radius: number, ao: number, moss: number) =>
    plan.footprints.push({ x, z, radius, ao, moss });

  const rimPines = [-2.45, -2.05, -1.78, -1.32, -1.02, -0.62];
  rimPines.forEach((th, i) => {
    const d = rimRadius(th) - 2.2 - r() * 1.5;
    const x = Math.cos(th) * d;
    const z = Math.sin(th) * d;
    const p: Placement = { x, z, yaw: r() * 6.28, scale: 0.85 + r() * 0.35, tilt: 0.18 + r() * 0.15, tiltDir: th };
    (i % 2 ? plan.pinesA : plan.pinesB).push(p);
    fp(x, z, 2.6, 0.5, 0.7);
  });
  const pineSpots: [number, number][] = [
    [-31, -8],
    [-54, 6],
    [-27, 34],
    [-12, 45],
    [24, 40],
    [47, 28],
    [-49, -18],
    [12, -36],
  ];
  pineSpots.forEach(([x, z], i) => {
    if (!isLand(x, z, 3) || !clearOK(x, z, 2)) return;
    (i % 2 ? plan.pinesB : plan.pinesA).push({ x, z, yaw: r() * 6.28, scale: 0.8 + r() * 0.4 });
    fp(x, z, 2.8, 0.45, 0.5);
  });

  for (let i = 0; i < 9; i++) {
    const a = r() * Math.PI * 2;
    const d = Math.sqrt(r()) * 10;
    const x = 41 + Math.cos(a) * d;
    const z = 6 + Math.sin(a) * d * 1.3;
    if (!isLand(x, z, 3) || !clearOK(x, z, 3)) continue;
    plan.bamboo.push({ x, z, yaw: r() * 6.28, scale: 0.85 + r() * 0.3 });
    fp(x, z, 2.4, 0.45, 0.4);
  }

  const plumSpots: [number, number][] = [
    [-26, -12],
    [27, -15],
    [-30, 13],
  ];
  plumSpots.forEach(([x, z]) => {
    let px = x;
    let pz = z;
    for (let k = 0; k < 20 && (!isLand(px, pz, 3) || !clearOK(px, pz, 1)); k++) {
      px = x + (r() - 0.5) * 8;
      pz = z + (r() - 0.5) * 8;
    }
    if (!isLand(px, pz, 3)) return;
    plan.plum.push({ x: px, z: pz, yaw: r() * 6.28, scale: 1 + r() * 0.2 });
    fp(px, pz, 2.2, 0.45, 0.6);
  });

  for (let i = 0; i < 26; i++) {
    const th = -Math.PI + r() * Math.PI * 2;
    const d = rimRadius(th) - 1.5 - r() * 4;
    const x = Math.cos(th) * d;
    const z = Math.sin(th) * d;
    if (!clearOK(x, z, 2) || waterDistance(x, z) < 1) continue;
    const s = 0.55 + r() * 0.9;
    (r() < 0.45 ? plan.rocksTall : plan.rocksFlat).push({ x, z, yaw: r() * 6.28, scale: s });
    fp(x, z, s * 1.3, 0.6, 0.85);
  }
  for (let i = 0; i < 9; i++) {
    const a = r() * Math.PI * 2;
    const x = -40 + Math.cos(a) * 13.5;
    const z = 19 + Math.sin(a) * 13.5;
    if (!clearOK(x, z, 1) || !isLand(x, z, 2)) continue;
    const s = 0.6 + r() * 1.0;
    (i % 3 ? plan.rocksFlat : plan.rocksTall).push({ x, z, yaw: r() * 6.28, scale: s });
    fp(x, z, s * 1.3, 0.55, 0.9);
  }
  for (const pine of [...plan.pinesA, ...plan.pinesB, ...plan.plum]) {
    if (r() < 0.4) continue;
    const a = r() * 6.28;
    const x = pine.x + Math.cos(a) * 2.2;
    const z = pine.z + Math.sin(a) * 2.2;
    if (!clearOK(x, z, 1) || !isLand(x, z, 1)) continue;
    const s = 0.5 + r() * 0.6;
    plan.rocksTall.push({ x, z, yaw: r() * 6.28, scale: s });
    fp(x, z, s * 1.2, 0.5, 0.8);
  }

  for (let i = -2; i <= 2; i++) {
    const u = -6;
    const ax = STREAM_ORIGIN.x + STREAM_DIR.x * u;
    const az = STREAM_ORIGIN.z + STREAM_DIR.z * u;
    const { s } = streamCoords(ax, az);
    const off = -s + i * 0.95;
    const x = ax - STREAM_DIR.z * off + (r() - 0.5) * 0.2;
    const z = az + STREAM_DIR.x * off + (r() - 0.5) * 0.2;
    plan.rocksFlat.push({ x, z, yaw: r() * 6.28, scale: [0.42 + r() * 0.1, 0.14, 0.36 + r() * 0.1] });
  }

  let tries = 0;
  while (plan.grass.length < grassCount && tries < grassCount * 12) {
    tries++;
    const a = r() * Math.PI * 2;
    const d = Math.sqrt(r()) * 62;
    const x = Math.cos(a) * d;
    const z = Math.sin(a) * d;
    if (!isLand(x, z, 1.5)) continue;
    const wd = waterDistance(x, z);
    const bank = wd < 3 ? 1 - wd / 3 : 0;
    const meadow = fbm2(x * 0.06 + 2, z * 0.06 - 3, 3);
    const p = Math.max(bank * 0.9, (meadow - 0.45) * 2.2);
    if (r() > p) continue;
    const reed = bank > 0.45 && r() < 0.55;
    const s = reed ? 1.7 + r() * 1.3 : 0.7 + r() * 0.7;
    plan.grass.push({ x, z, yaw: r() * 6.28, scale: reed ? [s * 0.8, s, s * 0.8] : s });
  }
  return plan;
}

function windSway(amplitude: number, freq = 1.3): Node<'vec3'> {
  const w = attribute<'vec3'>('ink', 'vec3').z;
  const p = positionLocal;
  const phase = time.mul(freq).add(p.x.mul(0.15)).add(p.z.mul(0.11));
  const s = sin(phase).mul(0.6).add(sin(phase.mul(2.3).add(1.1)).mul(0.25)).add(0.35);
  return p.add(vec3(windVector.x, 0, windVector.y).mul(s.mul(w).mul(amplitude)));
}

function instanced(geo: BufferGeometry, material: Material, list: Placement[], name: string): InstancedMesh | null {
  if (list.length === 0) {
    geo.dispose();
    return null;
  }
  const mesh = new InstancedMesh(geo, material, list.length);
  const m = new Matrix4();
  const q = new Quaternion();
  const qt = new Quaternion();
  const s = new Vector3();
  list.forEach((pl, i) => {
    q.setFromEuler(new Euler(0, pl.yaw, 0));
    if (pl.tilt && pl.tiltDir !== undefined) {
      const axis = new Vector3(-Math.sin(pl.tiltDir), 0, Math.cos(pl.tiltDir)).normalize();
      qt.setFromAxisAngle(axis, -pl.tilt);
      q.premultiply(qt);
    }
    if (typeof pl.scale === 'number') s.setScalar(pl.scale);
    else s.set(pl.scale[0], pl.scale[1], pl.scale[2]);
    m.compose(new Vector3(pl.x, 0, pl.z), q, s);
    mesh.setMatrixAt(i, m);
  });
  mesh.instanceMatrix.needsUpdate = true;
  mesh.computeBoundingSphere();
  mesh.name = name;
  return mesh;
}

export interface Props {
  meshes: (Mesh | InstancedMesh)[];
  dispose(): void;
}

const inkAttr = () => attribute<'vec3'>('ink', 'vec3');

function twoPartMaterial(
  name: string,
  wood: SurfaceNodes,
  crown: SurfaceNodes,
  crownBump: number,
  positionNode: Node<'vec3'>,
  side: Side = FrontSide,
): MeshStandardNodeMaterial {
  const m = new MeshStandardNodeMaterial();
  m.name = name;
  m.side = side;
  m.positionNode = positionNode;
  const isCrown = smoothstep(0.04, 0.07, inkAttr().y);
  applySurface(m, mixSurfaces(wood, crown, isCrown), 0);
  m.normalNode = bumpNormal(mix(wood.height, crown.height, isCrown), mix(float(0.04), float(crownBump), isCrown));
  return m;
}

function grassMaterial(): MeshStandardNodeMaterial {
  const m = new MeshStandardNodeMaterial();
  m.name = 'grass';
  m.side = DoubleSide;
  m.positionNode = windSway(0.18, 2.0);
  const t = inkAttr().z.sqrt();
  const patch = surfaceNoiseAt(positionWorld.xz.mul(0.05), 'r');
  const base = mix(surfaceColor('grassLush'), surfaceColor('grass'), patch).mul(0.55);
  const tip = mix(surfaceColor('grassTip'), surfaceColor('grassDry'), smoothstep(0.6, 0.9, patch));
  m.colorNode = mix(base, tip, t);
  m.roughnessNode = float(0.7);
  m.metalnessNode = float(0);
  return m;
}

export function buildProps(plan: PropPlan): Props {
  const pineMat = twoPartMaterial(
    'pine',
    surfaceNodes('bark', { scale: 1.6, moss: 0.3 }),
    surfaceNodes('needles', { scale: 1.2 }),
    0.05,
    windSway(0.25, 0.9),
  );
  const bambooMat = twoPartMaterial(
    'bamboo',
    surfaceNodes('bamboo', { scale: 2 }),
    surfaceNodes('foliage', { scale: 2 }),
    0.01,
    windSway(0.45, 1.4),
    DoubleSide,
  );
  const peachMat = twoPartMaterial(
    'peach',
    surfaceNodes('bark', { scale: 2, moss: 0.15 }),
    surfaceNodes('blossom', { scale: 2 }),
    0.01,
    windSway(0.12, 1.1),
  );
  const rockMat = createSurfaceMaterial('rock', { name: 'rocks', scale: 1.1, moss: 0.75 });
  const grassMat = grassMaterial();

  const meshes = [
    instanced(pineGeometry(11), pineMat, plan.pinesA, 'pines-a'),
    instanced(pineGeometry(23), pineMat, plan.pinesB, 'pines-b'),
    instanced(bambooGeometry(5), bambooMat, plan.bamboo, 'bamboo'),
    instanced(plumGeometry(7), peachMat, plan.plum, 'peach'),
    instanced(rockGeometry(3, false), rockMat, plan.rocksTall, 'rocks-tall'),
    instanced(rockGeometry(9, true), rockMat, plan.rocksFlat, 'rocks-flat'),
    instanced(grassTuftGeometry(1), grassMat, plan.grass, 'grass'),
  ].filter((m): m is InstancedMesh => m !== null);
  for (const m of meshes) {
    m.castShadow = m.name !== 'grass';
    m.receiveShadow = true;
  }

  return {
    meshes,
    dispose: () => {
      for (const m of meshes) m.geometry.dispose();
      for (const mat of [pineMat, bambooMat, peachMat, rockMat, grassMat]) mat.dispose();
    },
  };
}

