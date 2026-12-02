import {
  BoxGeometry,
  BufferAttribute,
  BufferGeometry,
  CylinderGeometry,
  DoubleSide,
  Euler,
  InstancedMesh,
  Matrix4,
  MeshStandardNodeMaterial,
  Quaternion,
  SphereGeometry,
  Vector3,
  type Material,
  type Node,
} from 'three/webgpu';
import { abs, atan, float, floor, fract, length, max, min, mix, mod, select, sin, smoothstep, step, vec2 } from 'three/tsl';
import { STREAM_DIR, isLand, rimDistance, streamCoords, waterDistance } from '@xianmi/shared';
import { mergeGeometries, paint, place } from './geometry';
import { colorUniform } from './materials';
import { worldColor } from './palette';
import { createSurfaceMaterial, surfaceNoiseAt } from './surfaces';
import { hash12 } from './tsl-utils';
import { blob } from './flora';
import { rng } from './random';

type FloatNode = Node<'float'>;
type Vec2Node = Node<'vec2'>;

export const PLAZA = { radius: 9.85, kerb: 9.3, ring: 1.55, stone: 1.35 } as const;

const CROSSING_U = -6;
const crossing = (() => {
  const ax = 1 + STREAM_DIR.x * CROSSING_U;
  const az = -10 + STREAM_DIR.z * CROSSING_U;
  const { s } = streamCoords(ax, az);
  const px = -STREAM_DIR.z;
  const pz = STREAM_DIR.x;
  return { x: ax + px * -s, z: az + pz * -s, px, pz };
})();

const PATH_START = { x: crossing.x - crossing.px * 2.2, z: crossing.z - crossing.pz * 2.2 };
const PATH_END_Z = -40;
const PATH_SLOPE = (-1.5 - PATH_START.x) / (PATH_END_Z - PATH_START.z);
const PATH_HALF_WIDTH = 1.2;

export function pathX(z: number): number {
  return PATH_START.x + (z - PATH_START.z) * PATH_SLOPE + Math.sin((z - PATH_START.z) * 0.12) * 0.9;
}

export interface Paving {
  cover: FloatNode;
  stone: FloatNode;
  tone: FloatNode;
  path: FloatNode;
  plaza: FloatNode;
  kerb: FloatNode;
  apron: FloatNode;
}

export interface PavingWater {
  distance: FloatNode;
  side: FloatNode;
}

export function pavingTSL(p: Vec2Node, water: PavingWater): Paving {
  const r = length(p);
  const a = atan(p.y, p.x).div(Math.PI * 2).add(0.5);
  const ringF = r.div(PLAZA.ring);
  const ringI = floor(ringF);
  const ringFr = fract(ringF);
  const count = max(float(1), floor(ringI.add(0.5).mul((Math.PI * 2 * PLAZA.ring) / PLAZA.stone)));
  const cellF = a.mul(count).add(hash12(vec2(ringI, 7.1)));
  const cellI = floor(cellF);
  const cellFr = fract(cellF);
  const dr = min(ringFr, float(1).sub(ringFr)).mul(PLAZA.ring);
  const da = min(cellFr, float(1).sub(cellFr)).mul(r.mul(Math.PI * 2).div(count));
  const centre = step(ringI, float(0.5));
  const engraved = smoothstep(0.015, 0.05, abs(r.sub(1.0))).mul(smoothstep(0.015, 0.05, abs(r.sub(0.55))));
  const kerbCount = Math.round((Math.PI * 2 * PLAZA.kerb) / 0.9);
  const kerbCell = fract(a.mul(kerbCount));
  const daKerb = min(kerbCell, float(1).sub(kerbCell)).mul((Math.PI * 2 * PLAZA.kerb) / kerbCount);
  const ringKerb = step(PLAZA.kerb, r);
  const bankKerb = step(water.distance, 1.15).mul(float(1).sub(ringKerb));
  const kerb = max(ringKerb, bankKerb);
  const kerbEdge = min(
    daKerb,
    mix(min(r.sub(PLAZA.kerb), float(PLAZA.radius).sub(r)), min(water.distance.sub(0.55), float(1.15).sub(water.distance)), bankKerb),
  );
  const edgePlaza = select(kerb.greaterThan(0.5), kerbEdge, select(centre.greaterThan(0.5), float(PLAZA.ring).sub(r), min(dr, da)));
  const plazaHash = hash12(vec2(ringI.mul(1.37), cellI.mul(0.91)));
  const plazaCover = step(r, PLAZA.radius).mul(water.side).mul(step(0.55, water.distance));
  const apron = smoothstep(PLAZA.radius + 0.9, PLAZA.radius, r).mul(float(1).sub(plazaCover)).mul(water.side);

  const z = p.y;
  const cx = float(PATH_START.x)
    .add(z.sub(PATH_START.z).mul(PATH_SLOPE))
    .add(sin(z.sub(PATH_START.z).mul(0.12)).mul(0.9));
  const v = p.x.sub(cx);
  const u = float(PATH_START.z).sub(z);
  const rowI = floor(u.div(0.95));
  const rowFr = fract(u.div(0.95));
  const colF = v.add(PATH_HALF_WIDTH).div(1.2).add(mod(rowI, 2).mul(0.5));
  const colI = floor(colF);
  const colFr = fract(colF);
  const edgePath = min(min(min(rowFr, float(1).sub(rowFr)).mul(0.95), min(colFr, float(1).sub(colFr)).mul(1.2)), float(PATH_HALF_WIDTH).sub(abs(v)));
  const pathHash = hash12(vec2(rowI.mul(2.3), colI.mul(1.7).add(40)));
  const inPath = step(abs(v), PATH_HALF_WIDTH).mul(step(float(-0.5), u)).mul(step(u, PATH_START.z - PATH_END_Z + 1.5));
  const pathCover = inPath.mul(step(0.1, pathHash));

  const usePlaza = step(r, PLAZA.radius + 1.5).mul(step(pathCover, 0.5));
  const cover = max(plazaCover, pathCover);
  const edge = mix(edgePath, edgePlaza, usePlaza);
  const chip = surfaceNoiseAt(p.mul(1.7), 'b').sub(0.5).mul(0.05);
  const stone = smoothstep(0.035, 0.1, edge.add(chip)).mul(cover).mul(mix(float(1), engraved, centre.mul(usePlaza)));
  const tone = mix(pathHash, plazaHash, usePlaza);
  const plaza = usePlaza.mul(plazaCover);
  return { cover, stone, tone, path: inPath, plaza, kerb: kerb.mul(plaza), apron };
}

function roofGeometry(halfW: number, halfD: number, ridgeHalf: number, rise: number, upturn: number): BufferGeometry {
  const perSide = 10;
  const rings = 8;
  const perimeter: [number, number][] = [];
  for (let side = 0; side < 4; side++) {
    for (let i = 0; i < perSide; i++) {
      const t = (i / perSide) * 2 - 1;
      const q: [number, number] = side === 0 ? [t, -1] : side === 1 ? [1, t] : side === 2 ? [-t, 1] : [-1, -t];
      perimeter.push(q);
    }
  }
  const n = perimeter.length;
  const pos: number[] = [];
  for (let k = 0; k <= rings; k++) {
    const s = k / rings;
    for (const [qx, qz] of perimeter) {
      const corner = (Math.abs(qx) * Math.abs(qz)) ** 3;
      const flare = 1 + 0.1 * s ** 3 * corner;
      const x = qx * (ridgeHalf + (halfW - ridgeHalf) * s) * flare;
      const z = qz * halfD * s * flare;
      const y = rise * (1 - s) ** 1.7 + upturn * s ** 4 * corner;
      pos.push(x, y, z);
    }
  }
  const idx: number[] = [];
  for (let k = 0; k < rings; k++) {
    for (let i = 0; i < n; i++) {
      const a = k * n + i;
      const b = k * n + ((i + 1) % n);
      idx.push(a, b, a + n, b, b + n, a + n);
    }
  }
  const g = new BufferGeometry();
  g.setAttribute('position', new BufferAttribute(new Float32Array(pos), 3));
  g.setIndex(idx);
  g.computeVertexNormals();
  return paint(g, 0);
}

const box = (w: number, h: number, d: number, at: [number, number, number], rotY = 0) =>
  paint(place(new BoxGeometry(w, h, d), at, [0, rotY, 0]), 0);
const cyl = (r0: number, r1: number, h: number, at: [number, number, number], seg = 10) =>
  paint(place(new CylinderGeometry(r0, r1, h, seg), at), 0);
const ball = (r: number, at: [number, number, number]) => paint(place(new SphereGeometry(r, 10, 6), at), 0);

interface Kit {
  stone: BufferGeometry[];
  roof: BufferGeometry[];
  lacquer: BufferGeometry[];
  gold: BufferGeometry[];
  glow: BufferGeometry[];
}

const kit = (): Kit => ({ stone: [], roof: [], lacquer: [], gold: [], glow: [] });

function lantern(): Kit {
  const k = kit();
  k.stone.push(cyl(0.36, 0.4, 0.18, [0, 0.09, 0], 8));
  k.stone.push(cyl(0.11, 0.14, 0.7, [0, 0.53, 0], 8));
  k.stone.push(box(0.62, 0.12, 0.62, [0, 0.94, 0]));
  for (const [x, z] of [[-1, -1], [1, -1], [1, 1], [-1, 1]] as const) {
    k.stone.push(box(0.09, 0.36, 0.09, [x * 0.2, 1.18, z * 0.2]));
  }
  k.glow.push(box(0.32, 0.3, 0.32, [0, 1.17, 0]));
  k.stone.push(place(roofGeometry(0.4, 0.4, 0, 0.3, 0.07), [0, 1.36, 0]));
  k.stone.push(ball(0.07, [0, 1.7, 0]));
  return k;
}

function gate(): Kit {
  const k = kit();
  for (const x of [-2.2, 2.2]) {
    k.stone.push(box(0.8, 0.7, 0.8, [x, 0.35, 0]));
    k.stone.push(box(0.42, 4.2, 0.42, [x, 2.1, 0]));
  }
  k.lacquer.push(box(5.3, 0.34, 0.36, [0, 3.85, 0]));
  k.lacquer.push(box(4.4, 0.28, 0.3, [0, 3.05, 0]));
  k.lacquer.push(box(1.3, 0.5, 0.14, [0, 3.45, 0]));
  k.gold.push(box(1.45, 0.62, 0.1, [0, 3.45, 0]));
  k.roof.push(place(roofGeometry(3.3, 0.95, 2.4, 0.75, 0.35), [0, 4.0, 0]));
  k.gold.push(ball(0.12, [-2.5, 4.78, 0]), ball(0.12, [2.5, 4.78, 0]));
  return k;
}

function pavilion(): Kit {
  const k = kit();
  k.stone.push(box(5.2, 0.5, 5.2, [0, 0.25, 0]));
  k.stone.push(box(1.8, 0.25, 0.9, [0, 0.125, 2.95]));
  for (const [x, z] of [[-1, -1], [1, -1], [1, 1], [-1, 1]] as const) {
    k.lacquer.push(cyl(0.14, 0.15, 3.0, [x * 1.95, 2.0, z * 1.95], 10));
    k.stone.push(cyl(0.24, 0.26, 0.18, [x * 1.95, 0.59, z * 1.95], 10));
  }
  for (let i = 0; i < 4; i++) {
    const rot = (i * Math.PI) / 2;
    const dx = Math.sin(rot) * 1.95;
    const dz = Math.cos(rot) * 1.95;
    k.lacquer.push(box(4.2, 0.26, 0.2, [dx, 3.42, dz], rot));
    if (i !== 0) k.lacquer.push(box(3.6, 0.1, 0.08, [dx, 1.25, dz], rot), box(3.6, 0.06, 0.06, [dx, 0.85, dz], rot));
  }
  k.roof.push(place(roofGeometry(3.0, 3.0, 0, 1.9, 0.5), [0, 3.5, 0]));
  k.gold.push(cyl(0.04, 0.14, 0.4, [0, 5.55, 0], 8), ball(0.13, [0, 5.85, 0]));
  return k;
}

interface Placement {
  x: number;
  z: number;
  yaw: number;
  scale?: number;
}

export interface CourtyardLayout {
  lanterns: Placement[];
  gates: Placement[];
  pavilions: Placement[];
  steppingStones: Placement[];
  shrubs: Placement[];
  boulders: Placement[];
}

export function planCourtyard(): CourtyardLayout {
  const lanterns: Placement[] = [];
  for (const z of [-26, -32.5]) {
    const x = pathX(z);
    lanterns.push({ x: x - 2.1, z, yaw: 0 }, { x: x + 2.1, z, yaw: 0 });
  }
  const gz = -29;
  let pz = PATH_END_Z - 1.5;
  while (rimDistance(pathX(pz), pz) < 4.5) pz += 0.5;
  const steppingStones: Placement[] = [];
  for (let i = -2; i <= 2; i++) {
    steppingStones.push({
      x: crossing.x + crossing.px * i * 0.95 + Math.sin(i * 2.1) * 0.12,
      z: crossing.z + crossing.pz * i * 0.95 + Math.cos(i * 1.7) * 0.12,
      yaw: i * 1.3,
    });
  }
  const dry = (x: number, z: number, margin: number) => isLand(x, z, 2) && waterDistance(x, z) > margin;
  for (const [th0, step] of [[-0.35, -0.12], [0.3, 0.12], [Math.PI + 0.35, 0.12], [Math.PI - 0.3, -0.12]] as const) {
    let th = th0;
    for (let k = 0; k < 12 && !dry(Math.cos(th) * 11.6, Math.sin(th) * 11.6, 2.2); k++) th += step;
    lanterns.push({ x: Math.cos(th) * 11.6, z: Math.sin(th) * 11.6, yaw: -th });
  }
  const shrubs: Placement[] = [];
  const boulders: Placement[] = [];
  const r = rng(0xc0a7);
  for (let i = 0; i < 40 && shrubs.length + boulders.length < 16; i++) {
    const th = r() * Math.PI * 2;
    const d = 12.8 + r() * 4.5;
    const x = Math.cos(th) * d;
    const z = Math.sin(th) * d;
    if (!dry(x, z, 1.8) || lanterns.some((l) => Math.hypot(l.x - x, l.z - z) < 2)) continue;
    (r() < 0.6 ? shrubs : boulders).push({ x, z, yaw: r() * 6.28, scale: 0.6 + r() * 0.6 });
  }
  return {
    lanterns,
    shrubs,
    boulders,
    gates: [{ x: pathX(gz), z: gz, yaw: Math.atan(PATH_SLOPE) }],
    pavilions: [{ x: pathX(pz), z: pz, yaw: Math.atan(PATH_SLOPE) }],
    steppingStones,
  };
}

function instancedKit(parts: BufferGeometry[], material: Material, list: Placement[], name: string): InstancedMesh | null {
  if (parts.length === 0 || list.length === 0) return null;
  const mesh = new InstancedMesh(mergeGeometries(parts), material, list.length);
  const m = new Matrix4();
  const q = new Quaternion();
  const one = new Vector3(1, 1, 1);
  const scale = new Vector3();
  list.forEach((pl, i) => {
    q.setFromEuler(new Euler(0, pl.yaw, 0));
    mesh.setMatrixAt(i, m.compose(new Vector3(pl.x, 0, pl.z), q, scale.copy(one).multiplyScalar(pl.scale ?? 1)));
  });
  mesh.instanceMatrix.needsUpdate = true;
  mesh.computeBoundingSphere();
  mesh.name = name;
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  return mesh;
}

export interface Courtyard {
  meshes: InstancedMesh[];
  dispose(): void;
}

export function buildCourtyard(layout: CourtyardLayout): Courtyard {
  const stone = createSurfaceMaterial('templeStone', { name: 'temple-stone', scale: 2, moss: 0.3 });
  const roof = createSurfaceMaterial('roofTile', { name: 'roof-tile', scale: 2, side: DoubleSide });
  const lacquer = createSurfaceMaterial('lacquer', { name: 'lacquer', scale: 2 });
  const gold = new MeshStandardNodeMaterial();
  gold.name = 'gold';
  gold.colorNode = colorUniform(worldColor('gold'));
  gold.metalnessNode = float(0.85);
  gold.roughnessNode = float(0.35);
  const glow = new MeshStandardNodeMaterial();
  glow.name = 'lantern-glow';
  glow.colorNode = colorUniform(worldColor('lanternGlow'));
  glow.emissiveNode = colorUniform(worldColor('lanternGlow')).mul(1.6);
  const rock = createSurfaceMaterial('rock', { name: 'stepping-stones', scale: 2.2, moss: 0.12 });

  const kits: [Kit, Placement[], string][] = [
    [lantern(), layout.lanterns, 'lantern'],
    [gate(), layout.gates, 'gate'],
    [pavilion(), layout.pavilions, 'pavilion'],
  ];
  const meshes: InstancedMesh[] = [];
  for (const [k, list, name] of kits) {
    const add = (parts: BufferGeometry[], mat: Material, suffix: string) => {
      const mesh = instancedKit(parts, mat, list, `${name}-${suffix}`);
      if (mesh) meshes.push(mesh);
    };
    add(k.stone, stone, 'stone');
    add(k.roof, roof, 'roof');
    add(k.lacquer, lacquer, 'lacquer');
    add(k.gold, gold, 'gold');
    add(k.glow, glow, 'glow');
  }
  const slab = blob(1, [0.62, 0.24, 0.5], 0.35, 4.2, 2);
  slab.translate(0, 0.04, 0);
  const stones = instancedKit([paint(slab, 0)], rock, layout.steppingStones, 'stepping-stones');
  if (stones) meshes.push(stones);

  const foliage = createSurfaceMaterial('foliage', { name: 'shrubs', scale: 2.5 });
  const shrubParts: BufferGeometry[] = [];
  const sr = rng(0x5b);
  for (let i = 0; i < 6; i++) {
    const a = (i / 6) * Math.PI * 2 + sr();
    const d = i === 0 ? 0 : 0.35 + sr() * 0.3;
    const b = blob(1, [0.55 + sr() * 0.2, 0.45 + sr() * 0.2, 0.55 + sr() * 0.2], 0.5, i * 3.7, 1);
    b.translate(Math.cos(a) * d, 0.35 + sr() * 0.25, Math.sin(a) * d);
    shrubParts.push(paint(b, 0));
  }
  const shrubs = instancedKit(shrubParts, foliage, layout.shrubs, 'shrubs');
  if (shrubs) meshes.push(shrubs);
  const boulderRock = createSurfaceMaterial('rock', { name: 'boulders', scale: 1.2, moss: 0.6 });
  const boulder = blob(1, [1.1, 0.75, 0.9], 0.8, 7.7, 2);
  boulder.translate(0, 0.35, 0);
  const boulders = instancedKit([paint(boulder, 0)], boulderRock, layout.boulders, 'boulders');
  if (boulders) meshes.push(boulders);

  return {
    meshes,
    dispose: () => {
      for (const m of meshes) m.geometry.dispose();
      for (const mat of [stone, roof, lacquer, gold, glow, rock, foliage, boulderRock]) mat.dispose();
    },
  };
}
