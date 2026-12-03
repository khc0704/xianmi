import {
  BoxGeometry,
  BufferAttribute,
  BufferGeometry,
  Color,
  CylinderGeometry,
  DoubleSide,
  Euler,
  LatheGeometry,
  Matrix4,
  Mesh,
  MeshBasicNodeMaterial,
  MeshPhysicalNodeMaterial,
  MeshStandardNodeMaterial,
  Quaternion,
  SphereGeometry,
  TorusGeometry,
  Vector2,
  Vector3,
  type Material,
  type Node,
} from 'three/webgpu';
import {
  abs,
  atan,
  attribute,
  cameraPosition,
  cross,
  dot,
  exp2,
  float,
  floor,
  fract,
  length,
  max,
  min,
  mix,
  mod,
  normalView,
  normalize,
  positionLocal,
  positionWorld,
  select,
  sin,
  smoothstep,
  step,
  time,
  uv,
  vec2,
  vec3,
} from 'three/tsl';
import {
  GATE_PILLAR_OFFSET,
  PLATEAU_PROPS,
  STREAM_DIR,
  isLand,
  streamCoords,
  waterDistance,
  type PlateauPropKind,
} from '@xianmi/shared';
import { mergeGeometries, paint, paintBy, place } from './geometry';
import { applyTransparentMRT, colorUniform } from './materials';
import { towardSun, windVector } from './context';
import { worldColor } from './palette';
import type { PbrMaps } from './assets';
import { createSurfaceMaterial, groundUV, mixLayers, pbrLayer, pbrTriplanar, surfaceColor, surfaceNoiseAt, type PbrLayer } from './surfaces';
import { hash12 } from './tsl-utils';
import { blob } from './flora';
import { rng } from './random';

type FloatNode = Node<'float'>;
type Vec2Node = Node<'vec2'>;

export const PLAZA = { radius: 9.85, kerb: 9.3, ring: 1.55, stone: 1.35 } as const;

const COLORS = {
  gold: worldColor('gold'),
  glow: worldColor('lanternGlow'),
  blossom: worldColor('blossom'),
  blossomDeep: worldColor('blossomDeep'),
  leafDry: worldColor('flowerYellow').multiplyScalar(0.8),
  leafBrown: worldColor('earth'),
  bronze: new Color('#8c6a3c'),
  verdigris: new Color('#5e9a86'),
  crimson: new Color('#a8302a'),
  azure: new Color('#2c5f8a'),
  lacquer: new Color('#a3261d'),
  undercoat: new Color('#2b1a14'),
  incense: new Color('#e4e8ee'),
  granite: new Color(0.36, 0.315, 0.225),
  bluestone: new Color(0.09, 0.1, 0.105),
};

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
  hue: FloatNode;
  edge: FloatNode;
  radius: FloatNode;
  path: FloatNode;
  plaza: FloatNode;
  kerb: FloatNode;
  apron: FloatNode;
  inlay: FloatNode;
  inlayCore: FloatNode;
  inlayRim: FloatNode;
  yin: FloatNode;
}

export interface PavingWater {
  distance: FloatNode;
  side: FloatNode;
}

const TRIGRAM_LINES = [2, 4, 0, 1, 5, 3, 7, 6].reduce((acc, lines, k) => acc + lines * 8 ** k, 0);
const TAIJI_RADIUS = 0.95;

function taiji(p: Vec2Node, r: FloatNode): FloatNode {
  const q = vec2(p.x, p.y.negate());
  const half = TAIJI_RADIUS / 2;
  const eye = TAIJI_RADIUS / 7;
  const aa = 0.012;
  const inside = (d: FloatNode, radius: number) => smoothstep(radius + aa, radius - aa, d);
  const d1 = length(q.sub(vec2(0, half)));
  const d2 = length(q.add(vec2(0, half)));
  let yang: FloatNode = smoothstep(-aa, aa, q.x);
  yang = mix(yang, float(1), inside(d1, half));
  yang = mix(yang, float(0), inside(d2, half));
  yang = mix(yang, float(0), inside(d1, eye));
  yang = mix(yang, float(1), inside(d2, eye));
  return inside(r, TAIJI_RADIUS).mul(float(1).sub(yang));
}

function emblemRing(r: FloatNode, grow: number): FloatNode {
  return smoothstep(0.045 + grow, 0.03 + grow, abs(r.sub(TAIJI_RADIUS + 0.07)));
}

function trigrams(r: FloatNode, sector: FloatNode, across: FloatNode, grow: number): FloatNode {
  const lines = mod(floor(float(TRIGRAM_LINES).div(exp2(sector.mul(3)))), 8);
  const along = smoothstep(0.42 + grow, 0.4 + grow, abs(across));
  let bars: FloatNode = float(0);
  for (let j = 0; j < 3; j++) {
    const yang = mod(floor(lines.div(2 ** j)), 2);
    const band = smoothstep(0.062 + grow, 0.048 + grow, abs(r.sub(1.98 + j * 0.33)));
    const gap = mix(smoothstep(0.07 - grow, 0.09 - grow, abs(across)), float(1), yang);
    bars = bars.add(band.mul(along).mul(gap));
  }
  return bars.clamp(0, 1);
}

export interface PlazaGroundInputs {
  pave: Paving;
  marble: PbrMaps;
  dirt: PbrLayer;
  waterDistance: FloatNode;
  normals: boolean;
}

export function plazaGround(ground: PbrLayer, { pave, marble: maps, dirt, waterDistance: wd, normals }: PlazaGroundInputs): PbrLayer {
  const p = positionWorld.xz;
  const n2 = surfaceNoiseAt(p.mul(0.07), 'g');
  const n3 = surfaceNoiseAt(p.mul(0.23), 'b');
  const stoneId = vec2(pave.tone.mul(7.31), pave.tone.mul(3.17));
  const marble = pbrLayer(maps, groundUV(6.5).add(stoneId), { normals });
  const fringe = max(
    smoothstep(5.5, 9.4, pave.radius.add(n3.sub(0.5).mul(2.6))),
    smoothstep(2.6, 0.9, wd.add(n2.sub(0.5).mul(1.2))),
  );
  const hue = mix(vec3(1.05, 0.99, 0.9), vec3(0.91, 0.97, 1.05), pave.hue);
  const grime = smoothstep(0.42, 0.85, surfaceNoiseAt(p.mul(0.13), 'r')).mul(0.24);
  const edgeShade = mix(float(0.76), float(1), smoothstep(0.02, 0.24, pave.edge));
  const stoneTone = marble.color.mul(mix(float(0.61), float(0.9), pave.tone)).mul(hue).mul(float(1).sub(grime)).mul(edgeShade);
  const mossPatch = smoothstep(0.55, 0.85, surfaceNoiseAt(p.mul(0.37), 'g').mul(0.5).add(fringe.mul(0.5)).add(float(1).sub(edgeShade).mul(1.1))).mul(fringe);
  const mossColor = surfaceColor('moss').mul(surfaceNoiseAt(p.mul(1.9), 'b').mul(0.5).add(0.75));
  const paved = {
    ...marble,
    color: mix(stoneTone, mossColor, mossPatch.mul(0.9)),
    roughness: mix(marble.roughness, float(0.93), max(mossPatch, grime)),
  };
  const groutMoss = smoothstep(0.5, 0.8, n3).mul(fringe.mul(0.75).add(0.2));
  const mortar = { ...dirt, color: mix(dirt.color.mul(0.34), surfaceColor('moss').mul(0.5), groutMoss) };
  const kerbStone = { ...paved, color: paved.color.mul(0.78) };
  const yinStone = { ...paved, color: marble.color.mul(vec3(0.18, 0.2, 0.22)), roughness: float(0.35) };
  const brass = colorUniform(COLORS.gold).mul(mix(float(0.38), float(0.74), pave.inlayCore));
  const goldInlay = { color: brass, roughness: mix(float(0.5), float(0.28), pave.inlayCore), metalness: float(0.9), ao: float(1), normal: vec3(0, 0, 1) };
  let g: PbrLayer = { ...ground, ao: ground.ao.mul(float(1).sub(pave.apron.mul(0.45))) };
  g = mixLayers(g, mortar, pave.plaza);
  g = mixLayers(g, mixLayers(paved, kerbStone, pave.kerb), pave.stone.mul(pave.plaza));
  g = mixLayers(g, yinStone, pave.yin.mul(pave.stone));
  g = { ...g, color: g.color.mul(float(1).sub(pave.inlayRim.mul(0.55))) };
  return mixLayers(g, goldInlay, pave.inlay);
}

export function pavingTSL(p: Vec2Node, water: PavingWater): Paving {
  const r = length(p);
  const a = atan(p.y, p.x).div(Math.PI * 2).add(0.5);
  const ringF = r.div(PLAZA.ring);
  const ringI = floor(ringF);
  const ringFr = fract(ringF);
  const ring1 = step(0.5, ringI).mul(step(ringI, 1.5));
  const count = mix(max(float(1), floor(ringI.add(0.5).mul((Math.PI * 2 * PLAZA.ring) / PLAZA.stone))), float(8), ring1);
  const cellF = a.mul(count).add(mix(hash12(vec2(ringI, 7.1)), float(0.5), ring1));
  const cellI = floor(cellF);
  const cellFr = fract(cellF);
  const dr = min(ringFr, float(1).sub(ringFr)).mul(PLAZA.ring);
  const da = min(cellFr, float(1).sub(cellFr)).mul(r.mul(Math.PI * 2).div(count));
  const centre = step(ringI, float(0.5));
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
  const plazaHue = hash12(vec2(ringI.mul(3.1).add(11), cellI.mul(1.3)));
  const plazaCover = step(r, PLAZA.radius).mul(water.side).mul(step(0.55, water.distance));
  const apron = smoothstep(PLAZA.radius + 0.9, PLAZA.radius, r).mul(float(1).sub(plazaCover)).mul(water.side);
  const sector = mod(cellI, 8);
  const across = cellFr.sub(0.5).mul(r.mul(Math.PI / 4));
  const inlayAt = (grow: number) => max(emblemRing(r, grow), trigrams(r, sector, across, grow).mul(ring1));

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
  const worn = smoothstep(5.5, 9.6, r.add(surfaceNoiseAt(p.mul(0.21), 'g').sub(0.5).mul(2.4))).mul(usePlaza);
  const chip = surfaceNoiseAt(p.mul(1.7), 'b').sub(0.5).mul(mix(float(0.05), float(0.14), worn)).sub(worn.mul(0.03));
  const stone = smoothstep(0.025, 0.075, edge.add(chip)).mul(cover);
  const tone = mix(pathHash, plazaHash, usePlaza);
  const plaza = usePlaza.mul(plazaCover);
  const inCentre = plaza.mul(step(r, 3.2));
  return {
    cover,
    stone,
    tone,
    hue: mix(pathHash.mul(3.7).fract(), plazaHue, usePlaza),
    edge: edge.add(chip),
    radius: r,
    path: inPath,
    plaza,
    kerb: kerb.mul(plaza),
    apron,
    inlay: inlayAt(0).mul(inCentre),
    inlayCore: inlayAt(-0.022).mul(inCentre),
    inlayRim: inlayAt(0.03).sub(inlayAt(0)).clamp(0, 1).mul(inCentre),
    yin: taiji(p, r).mul(inCentre),
  };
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
const bronze = (g: BufferGeometry) => paint(g, 0, 1);
const GRANITE = 0.5;
const BLUESTONE = 1;
const dressed = (tone: number, ...parts: BufferGeometry[]) => parts.map((g) => paint(g, tone));
const grounded = (tone: number, ...parts: BufferGeometry[]) =>
  parts.map((g) => {
    g.computeBoundingBox();
    const base = g.boundingBox!.min.y;
    return paintBy(g, (p) => [tone, 0, 1 + p.y - base]);
  });

function chamferedBox(w: number, h: number, d: number, c: number): BufferGeometry {
  const half = [w / 2, h / 2, d / 2];
  const pos: number[] = [];
  const nrm: number[] = [];
  const corner = (s: readonly number[], axis: number) => s.map((v, i) => v * (i === axis ? half[i]! : half[i]! - c));
  const signed = (axis: number, s: number, b: number, sb: number, e: number, se: number) => {
    const v = [0, 0, 0];
    v[axis] = s;
    v[b] = sb;
    v[e] = se;
    return v;
  };
  const u = new Vector3();
  const v = new Vector3();
  const n = new Vector3();
  const mid = new Vector3();
  const face = (pts: number[][]) => {
    const [a, b, e] = pts as [number[], number[], number[]];
    u.set(b[0]! - a[0]!, b[1]! - a[1]!, b[2]! - a[2]!);
    v.set(e[0]! - a[0]!, e[1]! - a[1]!, e[2]! - a[2]!);
    n.crossVectors(u, v).normalize();
    mid.set(0, 0, 0);
    for (const p of pts) mid.add(u.set(p[0]!, p[1]!, p[2]!));
    if (n.dot(mid) < 0) {
      pts.reverse();
      n.negate();
    }
    for (let i = 1; i < pts.length - 1; i++) {
      for (const p of [pts[0]!, pts[i]!, pts[i + 1]!]) {
        pos.push(p[0]!, p[1]!, p[2]!);
        nrm.push(n.x, n.y, n.z);
      }
    }
  };
  for (let axis = 0; axis < 3; axis++) {
    const b = (axis + 1) % 3;
    const e = (axis + 2) % 3;
    for (const s of [-1, 1]) {
      face([[1, 1], [1, -1], [-1, -1], [-1, 1]].map(([sb, se]) => corner(signed(axis, s, b, sb!, e, se!), axis)));
      for (const sb of [-1, 1]) {
        const at = (se: number, onto: number) => corner(signed(axis, s, b, sb, e, se), onto);
        face([at(1, axis), at(-1, axis), at(-1, b), at(1, b)]);
      }
    }
  }
  for (const sx of [-1, 1]) for (const sy of [-1, 1]) for (const sz of [-1, 1]) face([0, 1, 2].map((axis) => corner([sx, sy, sz], axis)));
  const g = new BufferGeometry();
  g.setAttribute('position', new BufferAttribute(new Float32Array(pos), 3));
  g.setAttribute('normal', new BufferAttribute(new Float32Array(nrm), 3));
  return g;
}

const block = (w: number, h: number, d: number, at: [number, number, number], c = 0.04) =>
  paint(place(chamferedBox(w, h, d, c), at), 0);

function plinthTier(radius: number, height: number, c: number, y: number): BufferGeometry {
  const r = radius / Math.cos(Math.PI / 8);
  const profile = [
    [0.001, 0],
    [r, 0],
    [r * 0.985, height - c],
    [r * 0.985 - c, height],
    [0.001, height],
  ].map(([x, h]) => new Vector2(x!, h!));
  const g = new LatheGeometry(profile, 8, Math.PI / 8).toNonIndexed();
  g.deleteAttribute('uv');
  g.computeVertexNormals();
  return paint(place(g, [0, y, 0]), 0);
}

function capGeometry(sides: number, radius: number, rise: number, upturn: number, thickness: number): BufferGeometry {
  const perSide = 8;
  const rings = 7;
  const rim: [number, number, number][] = [];
  for (let side = 0; side < sides; side++) {
    const a0 = (side / sides) * Math.PI * 2;
    const a1 = ((side + 1) / sides) * Math.PI * 2;
    for (let i = 0; i < perSide; i++) {
      const t = i / perSide;
      const x = Math.sin(a0) * (1 - t) + Math.sin(a1) * t;
      const z = Math.cos(a0) * (1 - t) + Math.cos(a1) * t;
      rim.push([x, z, Math.abs(t * 2 - 1) ** 3]);
    }
  }
  const n = rim.length;
  const pos: number[] = [];
  const idx: number[] = [];
  const surface = (lift: (s: number, corner: number) => number, flip: boolean) => {
    const base = pos.length / 3;
    for (let k = 0; k <= rings; k++) {
      const s = k / rings;
      for (const [x, z, corner] of rim) {
        const flare = radius * s * (1 + 0.12 * s ** 3 * corner);
        pos.push(x * flare, lift(s, corner), z * flare);
      }
    }
    for (let k = 0; k < rings; k++) {
      for (let i = 0; i < n; i++) {
        const a = base + k * n + i;
        const b = base + k * n + ((i + 1) % n);
        if (flip) idx.push(a, a + n, b, b, a + n, b + n);
        else idx.push(a, b, a + n, b, b + n, a + n);
      }
    }
    return base + rings * n;
  };
  const curl = (s: number, corner: number) => upturn * s ** 4 * corner;
  const top = surface((s, c) => rise * (1 - s) ** 1.7 + curl(s, c), false);
  const under = surface((s, c) => curl(s, c) - thickness * (1 - s * 0.6), true);
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n;
    idx.push(top + i, top + j, under + i, top + j, under + j, under + i);
  }
  const g = new BufferGeometry();
  g.setAttribute('position', new BufferAttribute(new Float32Array(pos), 3));
  g.setIndex(idx);
  g.computeVertexNormals();
  return paint(g, 0);
}

function bannerGeometry(width: number, length: number, top: [number, number, number], tone: number): BufferGeometry {
  const cols = 3;
  const rows = 16;
  const pos: number[] = [];
  const uvs: number[] = [];
  const ink: number[] = [];
  const idx: number[] = [];
  for (let i = 0; i <= rows; i++) {
    const t = i / rows;
    for (let j = 0; j <= cols; j++) {
      const u = j / cols;
      pos.push(top[0] + (u - 0.5) * width, top[1] - t * length, top[2]);
      uvs.push(u, 1 - t);
      ink.push(tone, 0, t * t);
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
  g.setAttribute('ink', new BufferAttribute(new Float32Array(ink), 3));
  return g;
}

const SLOTS = ['stone', 'roof', 'lacquer', 'wood', 'metal', 'glow', 'cloth'] as const;
type Slot = (typeof SLOTS)[number];
type Kit = Record<Slot, BufferGeometry[]>;

const kit = (): Kit => ({ stone: [], roof: [], lacquer: [], wood: [], metal: [], glow: [], cloth: [] });

function lantern(): Kit {
  const k = kit();
  k.stone.push(cyl(0.1, 0.13, 0.5, [0, 0.53, 0], 6), cyl(0.3, 0.12, 0.16, [0, 0.86, 0], 6));
  k.stone.push(cyl(0.31, 0.31, 0.07, [0, 0.975, 0], 6));
  for (let i = 0; i < 6; i++) {
    const a = (i / 6) * Math.PI * 2;
    k.stone.push(cyl(0.032, 0.032, 0.34, [Math.sin(a) * 0.21, 1.18, Math.cos(a) * 0.21], 4));
  }
  k.glow.push(cyl(0.16, 0.16, 0.3, [0, 1.17, 0], 6));
  k.stone.push(cyl(0.25, 0.25, 0.05, [0, 1.37, 0], 6));
  k.stone.push(place(capGeometry(6, 0.48, 0.24, 0.1, 0.05), [0, 1.43, 0]));
  k.stone.push(cyl(0.025, 0.07, 0.12, [0, 1.72, 0], 6), ball(0.06, [0, 1.82, 0]));
  k.stone = [...dressed(GRANITE, ...k.stone), ...grounded(GRANITE, cyl(0.4, 0.46, 0.16, [0, 0.08, 0], 6), cyl(0.25, 0.33, 0.12, [0, 0.22, 0], 6))];
  return k;
}

function gate(): Kit {
  const k = kit();
  for (const x of [-GATE_PILLAR_OFFSET, GATE_PILLAR_OFFSET]) {
    k.stone.push(...grounded(0, block(0.8, 0.7, 0.8, [x, 0.35, 0], 0.05)));
    k.stone.push(...dressed(GRANITE, cyl(0.32, 0.37, 0.14, [x, 0.77, 0], 16)));
    k.lacquer.push(cyl(0.2, 0.215, 3.46, [x, 2.57, 0], 16));
    k.metal.push(bronze(cyl(0.235, 0.24, 0.26, [x, 0.97, 0], 16)), bronze(cyl(0.225, 0.225, 0.07, [x, 1.13, 0], 16)));
    k.metal.push(bronze(cyl(0.225, 0.225, 0.09, [x, 2.82, 0], 16)), bronze(cyl(0.225, 0.225, 0.09, [x, 3.6, 0], 16)));
    for (const [y, w, h, d] of [[3.85, 5.3, 0.34, 0.36], [3.05, 4.4, 0.28, 0.3]] as const) {
      const end = Math.sign(x) * (w / 2 + 0.02);
      k.metal.push(box(0.05, h + 0.03, d + 0.03, [end, y, 0]));
    }
  }
  k.wood.push(box(5.3, 0.34, 0.36, [0, 3.85, 0]));
  k.wood.push(box(4.4, 0.28, 0.3, [0, 3.05, 0]));
  k.lacquer.push(box(1.3, 0.5, 0.14, [0, 3.45, 0]));
  k.metal.push(box(1.45, 0.62, 0.1, [0, 3.45, 0]));
  k.roof.push(place(roofGeometry(3.3, 0.95, 2.4, 0.75, 0.35), [0, 4.0, 0]));
  k.metal.push(ball(0.12, [-2.5, 4.78, 0]), ball(0.12, [2.5, 4.78, 0]));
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
    k.wood.push(box(4.2, 0.26, 0.2, [dx, 3.42, dz], rot));
    if (i !== 0) k.wood.push(box(3.6, 0.1, 0.08, [dx, 1.25, dz], rot), box(3.6, 0.06, 0.06, [dx, 0.85, dz], rot));
  }
  k.roof.push(place(roofGeometry(3.0, 3.0, 0, 1.9, 0.5), [0, 3.5, 0]));
  k.metal.push(cyl(0.04, 0.14, 0.4, [0, 5.55, 0], 8), ball(0.13, [0, 5.85, 0]));
  return k;
}

function stele(): Kit {
  const k = kit();
  k.stone.push(...grounded(GRANITE, block(1.34, 0.3, 0.82, [0, 0.15, 0], 0.05), block(1.12, 0.22, 0.64, [0, 0.41, 0])));
  const tablet = new BoxGeometry(0.9, 2.0, 0.24);
  paintBy(tablet, (_, i) => [BLUESTONE, i >= 16 ? 1 : 0, 0]);
  k.stone.push(place(tablet, [0, 1.52, 0]));
  const head = new CylinderGeometry(0.5, 0.5, 0.3, 14, 1, false, -Math.PI / 2, Math.PI);
  k.stone.push(...dressed(BLUESTONE, place(head, [0, 2.5, 0], [-Math.PI / 2, 0, 0]), ball(0.08, [0, 3.02, 0])));
  return k;
}

function flagpole(tone: number): Kit {
  const k = kit();
  k.stone.push(...grounded(0, block(0.92, 0.22, 0.92, [0, 0.11, 0], 0.05), block(0.64, 0.2, 0.64, [0, 0.32, 0])));
  k.stone.push(...grounded(GRANITE, block(0.15, 1.25, 0.56, [-0.16, 1.045, 0], 0.03), block(0.15, 1.25, 0.56, [0.16, 1.045, 0], 0.03)));
  k.lacquer.push(cyl(0.06, 0.085, 7.3, [0, 3.65, 0], 10));
  k.metal.push(cyl(0.1, 0.1, 0.12, [0, 6.32, 0], 10), cyl(0.09, 0.09, 0.08, [0, 1.75, 0], 10));
  k.wood.push(box(1.32, 0.085, 0.085, [0.62, 6.3, 0]));
  k.metal.push(ball(0.12, [0, 7.36, 0]), cyl(0, 0.055, 0.42, [0, 7.66, 0], 6), ball(0.055, [1.3, 6.3, 0]));
  k.cloth.push(bannerGeometry(0.74, 3.7, [0.74, 6.24, 0], tone));
  return k;
}

function ding(): Kit {
  const k = kit();
  k.stone.push(...grounded(GRANITE, plinthTier(1.16, 0.14, 0.045, 0), plinthTier(0.98, 0.12, 0.04, 0.14), plinthTier(0.8, 0.12, 0.035, 0.26)));
  const legTop = 0.82;
  for (let i = 0; i < 3; i++) {
    const a = (i / 3) * Math.PI * 2 + Math.PI / 6;
    k.metal.push(bronze(place(new CylinderGeometry(0.085, 0.115, legTop - 0.38, 8), [Math.sin(a) * 0.4, (legTop + 0.38) / 2, Math.cos(a) * 0.4])));
    k.metal.push(bronze(place(new SphereGeometry(0.12, 8, 5), [Math.sin(a) * 0.4, 0.43, Math.cos(a) * 0.4], [0, 0, 0], [1, 0.6, 1])));
  }
  const profile = [
    [0.001, 0],
    [0.32, 0],
    [0.52, 0.09],
    [0.62, 0.24],
    [0.66, 0.36],
    [0.69, 0.38],
    [0.69, 0.49],
    [0.66, 0.51],
    [0.64, 0.58],
    [0.72, 0.63],
    [0.72, 0.67],
    [0.62, 0.67],
    [0.58, 0.6],
    [0.001, 0.52],
  ].map(([x, y]) => new Vector2(x!, y!));
  const body = new LatheGeometry(profile, 22);
  k.metal.push(bronze(place(body, [0, legTop - 0.08, 0])));
  const rimY = legTop - 0.08 + 0.67;
  for (const x of [-0.6, 0.6]) {
    k.metal.push(bronze(place(new TorusGeometry(0.15, 0.04, 6, 12, Math.PI), [x, rimY, 0])));
  }
  k.stone.push(...dressed(GRANITE, cyl(0.56, 0.56, 0.03, [0, legTop - 0.08 + 0.57, 0], 16)));
  for (const [x, z, h] of [[-0.08, 0.04, 0.42], [0.03, -0.07, 0.36], [0.1, 0.06, 0.46]] as const) {
    k.lacquer.push(cyl(0.012, 0.012, h, [x, rimY - 0.1 + h / 2, z], 4));
    k.glow.push(ball(0.022, [x, rimY - 0.1 + h, z]));
  }
  return k;
}

export interface Placement {
  x: number;
  z: number;
  yaw: number;
  scale?: number;
}

export interface CourtyardLayout {
  lanterns: Placement[];
  gates: Placement[];
  pavilions: Placement[];
  steles: Placement[];
  flagpoles: Placement[];
  dings: Placement[];
  steppingStones: Placement[];
  shrubs: Placement[];
  boulders: Placement[];
  kerb: Placement[];
}

function placedProps(kind: PlateauPropKind): Placement[] {
  return PLATEAU_PROPS.filter((p) => p.kind === kind).map((p) => ({ x: p.x, z: p.z, yaw: p.yaw, scale: p.size }));
}

export function planCourtyard(): CourtyardLayout {
  const steppingStones: Placement[] = [];
  for (let i = -2; i <= 2; i++) {
    steppingStones.push({
      x: crossing.x + crossing.px * i * 0.95 + Math.sin(i * 2.1) * 0.12,
      z: crossing.z + crossing.pz * i * 0.95 + Math.cos(i * 1.7) * 0.12,
      yaw: i * 1.3,
    });
  }
  const dry = (x: number, z: number, margin: number) => isLand(x, z, 2) && waterDistance(x, z) > margin;
  const accent = (list: [number, number, number][]): Placement[] =>
    list.filter(([x, z]) => dry(x, z, 1.6)).map(([x, z, size], i) => ({ x, z, yaw: i * 2.4 + 0.7, scale: size }));
  const shrubs = accent([
    [-13.2, 6.8, 1.8],
    [13.6, 6.2, 1.6],
    [4.6, -12.8, 1.5],
    [-7.2, -12.6, 1.4],
    [-12.4, -5.6, 1.3],
    [11.2, -7.4, 1.4],
  ]);
  const kerb: Placement[] = [];
  const kerbRadius = (PLAZA.kerb + PLAZA.radius) / 2;
  const kerbCount = Math.round((Math.PI * 2 * kerbRadius) / 0.88);
  for (let i = 0; i < kerbCount; i++) {
    const th = (i / kerbCount) * Math.PI * 2;
    const x = Math.cos(th) * kerbRadius;
    const z = Math.sin(th) * kerbRadius;
    if (waterDistance(x, z) < 0.9 || streamCoords(x, z).s < 0) continue;
    kerb.push({ x, z, yaw: -th - Math.PI / 2 });
  }
  return {
    lanterns: placedProps('lantern'),
    shrubs,
    boulders: placedProps('boulder'),
    kerb,
    gates: placedProps('gate'),
    pavilions: placedProps('pavilion'),
    steles: placedProps('stele'),
    flagpoles: placedProps('flagpole'),
    dings: placedProps('ding'),
    steppingStones,
  };
}

const _m = new Matrix4();
const _q = new Quaternion();
const _s = new Vector3();
const _p = new Vector3();
const _e = new Euler();

function bake(target: Kit, make: (i: number) => Kit, list: Placement[]): void {
  list.forEach((pl, i) => {
    const k = make(i);
    _m.compose(_p.set(pl.x, 0, pl.z), _q.setFromEuler(_e.set(0, pl.yaw, 0)), _s.setScalar(pl.scale ?? 1));
    for (const slot of SLOTS) {
      for (const g of k[slot]) target[slot].push(g.applyMatrix4(_m));
    }
  });
}

function engraving(): FloatNode {
  const face = step(0.5, attribute<'vec3'>('ink', 'vec3').y);
  const t = uv();
  const block = step(0.14, t.x).mul(step(t.x, 0.86)).mul(step(0.1, t.y)).mul(step(t.y, 0.8));
  const grid = t.sub(vec2(0.14, 0.1)).mul(vec2(5 / 0.72, 11 / 0.7));
  const cell = floor(grid);
  const f = fract(grid);
  const h = hash12(cell.add(vec2(3.7, 1.3)));
  const h2 = hash12(cell.add(vec2(9.1, 4.2)));
  const inner = step(0.16, f.x).mul(step(f.x, 0.84)).mul(step(0.12, f.y)).mul(step(f.y, 0.88));
  const rows = max(step(abs(f.y.sub(0.3)), 0.05).mul(step(0.35, h)), max(step(abs(f.y.sub(0.55)), 0.05), step(abs(f.y.sub(0.8)), 0.05).mul(step(h, 0.6))));
  const cols = max(step(abs(f.x.sub(0.38)), 0.05).mul(step(0.4, h2)), step(abs(f.x.sub(0.66)), 0.05).mul(step(h2, 0.7)));
  const title = step(abs(t.y.sub(0.88)), 0.035).mul(step(abs(t.x.sub(0.5)), 0.2));
  return face.mul(max(block.mul(inner).mul(max(rows, cols)).mul(step(0.12, hash12(cell))), title));
}

function bannerMaterial(): MeshStandardNodeMaterial {
  const m = new MeshStandardNodeMaterial();
  m.name = 'banner';
  m.side = DoubleSide;
  const ink = attribute<'vec3'>('ink', 'vec3');
  const sway = ink.z;
  const p = positionLocal;
  const phase = time.mul(2.1).add(p.y.mul(1.4)).add(p.x.mul(0.6));
  const flutter = sin(phase).mul(0.14).add(sin(phase.mul(1.7).add(0.8)).mul(0.06));
  m.positionNode = p.add(vec3(windVector.x.mul(0.22).add(flutter.mul(0.3)), 0, windVector.y.mul(0.22).add(flutter)).mul(sway));
  const t = uv();
  const q = vec2(t.x.sub(0.5).mul(0.74), t.y.sub(0.78).mul(3.7));
  const border = max(step(abs(t.x.sub(0.5)), 0.5).mul(step(0.4, abs(t.x.sub(0.5)))), step(abs(t.y.sub(0.97)), 0.018));
  const ring = step(abs(length(q).sub(0.23)), 0.025);
  const heaven = step(abs(q.x), 0.14).mul(max(max(step(abs(q.y.sub(0.09)), 0.028), step(abs(q.y), 0.028)), step(abs(q.y.add(0.09)), 0.028)));
  const glyphs = step(abs(t.x.sub(0.5)), 0.12).mul(step(0.22, t.y)).mul(step(t.y, 0.58)).mul(step(0.45, hash12(floor(t.mul(vec2(9, 30))))));
  const trim = max(max(border, ring), max(heaven, glyphs));
  const crimson = colorUniform(COLORS.crimson);
  const azure = colorUniform(COLORS.azure);
  const cloth = mix(crimson, azure, ink.x).mul(surfaceNoiseAt(t.mul(vec2(2, 8)), 'g').mul(0.16).add(0.92));
  const toSun = max(dot(normalize(positionWorld.sub(cameraPosition)), towardSun), 0);
  m.colorNode = mix(cloth, colorUniform(COLORS.gold), trim).mul(toSun.mul(toSun).mul(0.6).add(1));
  m.roughnessNode = mix(float(0.85), float(0.45), trim);
  m.metalnessNode = trim.mul(0.6);
  const tails = t.y.greaterThan(0.1).or(abs(fract(t.x.mul(3)).sub(0.5)).lessThan(float(0.32).sub(float(0.1).sub(t.y).mul(1.6))));
  m.maskNode = tails;
  m.maskShadowNode = tails;
  return m;
}

function lacquerMaterial(): MeshPhysicalNodeMaterial {
  const m = new MeshPhysicalNodeMaterial();
  m.name = 'lacquer';
  const p = positionWorld;
  const around = p.x.add(p.z);
  const grain = surfaceNoiseAt(vec2(around.mul(7), p.y.mul(0.5)), 'g');
  const blotch = surfaceNoiseAt(vec2(around.mul(1.6), p.y.mul(0.8)), 'r');
  const scuff = smoothstep(1.3, 0.2, p.y).mul(0.3);
  const wear = smoothstep(0.66, 0.84, blotch.mul(0.65).add(grain.mul(0.35)).add(scuff));
  const grime = mix(float(0.72), float(1), smoothstep(0.6, 1.8, p.y));
  const paint = colorUniform(COLORS.lacquer).mul(grain.mul(0.18).add(0.88)).mul(grime);
  m.colorNode = mix(paint, colorUniform(COLORS.undercoat), wear.mul(0.85));
  m.roughnessNode = mix(mix(float(0.22), float(0.36), grain), float(0.65), wear);
  m.metalnessNode = float(0);
  m.clearcoatNode = float(1).sub(wear).mul(0.7);
  m.clearcoatRoughnessNode = float(0.14);
  return m;
}

function metalMaterial(): MeshStandardNodeMaterial {
  const m = new MeshStandardNodeMaterial();
  m.name = 'metal';
  const bronzeAmount = attribute<'vec3'>('ink', 'vec3').y;
  const patina = smoothstep(0.55, 0.78, surfaceNoiseAt(positionWorld.xz.add(positionWorld.y).mul(2.4), 'g')).mul(bronzeAmount).mul(0.55);
  const metal = mix(colorUniform(COLORS.gold), colorUniform(COLORS.bronze), bronzeAmount);
  m.colorNode = mix(metal, colorUniform(COLORS.verdigris), patina);
  m.metalnessNode = mix(float(0.85), float(0.15), patina);
  m.roughnessNode = mix(mix(float(0.35), float(0.42), bronzeAmount), float(0.75), patina);
  return m;
}

export interface IncenseSmoke {
  mesh: Mesh;
  dispose(): void;
}

export function createIncenseSmoke(dings: Placement[]): IncenseSmoke {
  const puffs = 16;
  const pos: number[] = [];
  const corner: number[] = [];
  const seed: number[] = [];
  const idx: number[] = [];
  dings.forEach((d) => {
    const top = 1.45 * (d.scale ?? 1);
    for (let i = 0; i < puffs; i++) {
      const b = pos.length / 3;
      for (const [x, y] of [[-1, -1], [1, -1], [1, 1], [-1, 1]] as const) {
        pos.push(d.x, top, d.z);
        corner.push(x, y);
        seed.push(i / puffs);
      }
      idx.push(b, b + 1, b + 2, b, b + 2, b + 3);
    }
  });
  const g = new BufferGeometry();
  g.setAttribute('position', new BufferAttribute(new Float32Array(pos), 3));
  g.setAttribute('corner', new BufferAttribute(new Float32Array(corner), 2));
  g.setAttribute('seed', new BufferAttribute(new Float32Array(seed), 1));
  g.setIndex(idx);
  g.computeBoundingSphere();
  g.boundingSphere!.radius += 5;

  const m = new MeshBasicNodeMaterial();
  m.name = 'incense-smoke';
  m.transparent = true;
  m.depthWrite = false;
  const base = attribute<'vec3'>('position', 'vec3');
  const c = attribute<'vec2'>('corner', 'vec2');
  const s = attribute<'float'>('seed', 'float');
  const life = fract(time.mul(0.075).add(s));
  const wobble = sin(time.mul(0.8).add(s.mul(23)).add(life.mul(7))).mul(life).mul(0.28);
  const drift = windVector.mul(life.mul(life).mul(1.1));
  const centre = base.add(vec3(wobble.add(drift.x), life.mul(3.6), drift.y.add(wobble.mul(0.4))));
  const size = life.mul(0.95).add(0.14);
  const toCam = normalize(cameraPosition.sub(centre));
  const right = normalize(cross(vec3(0, 1, 0), toCam));
  const up = cross(toCam, right);
  m.positionNode = centre.add(right.mul(c.x.mul(size))).add(up.mul(c.y.mul(size).mul(1.5)));
  const fall = float(1).sub(smoothstep(0.15, 1, length(c)));
  const wisp = surfaceNoiseAt(c.mul(0.3).add(vec2(s.mul(5.3), life.mul(0.6))), 'r');
  const fade = smoothstep(0, 0.1, life).mul(float(1).sub(smoothstep(0.45, 1, life)));
  m.colorNode = colorUniform(COLORS.incense);
  m.opacityNode = fall.mul(fall).mul(smoothstep(0.25, 0.75, wisp)).mul(fade).mul(0.32);
  applyTransparentMRT(m);
  const mesh = new Mesh(g, m);
  mesh.name = 'incense-smoke';
  mesh.renderOrder = 3;
  return {
    mesh,
    dispose: () => {
      g.dispose();
      m.dispose();
    },
  };
}

export interface GroundLitter {
  mesh: Mesh;
  dispose(): void;
}

export function createGroundLitter(count: number, peaches: readonly { x: number; z: number }[]): GroundLitter {
  const r = rng(0x9e7a1);
  const pos: number[] = [];
  const nrm: number[] = [];
  const uvs: number[] = [];
  const ink: number[] = [];
  const idx: number[] = [];
  const add = (x: number, z: number, kind: number) => {
    if (!isLand(x, z, 0.5) || waterDistance(x, z) < 0.6) return;
    const size = kind === 0 ? 0.08 + r() * 0.06 : 0.13 + r() * 0.09;
    const a = r() * Math.PI * 2;
    const c = Math.cos(a) * size;
    const sn = Math.sin(a) * size;
    const b = pos.length / 3;
    const shade = r();
    for (const [u, v] of [[0, 0], [1, 0], [1, 1], [0, 1]] as const) {
      const lx = u - 0.5;
      const lz = v - 0.5;
      pos.push(x + lx * c - lz * sn, 0.012 + r() * 0.004, z + lx * sn + lz * c);
      nrm.push(0, 1, 0);
      uvs.push(u, v);
      ink.push(kind, shade, 0);
    }
    idx.push(b, b + 2, b + 1, b, b + 3, b + 2);
  };
  const kindAt = () => {
    const k = r();
    return k < 0.62 ? 0 : k < 0.85 ? 0.5 : 1;
  };
  const drifts = Math.round(count / 5);
  for (let i = 0; i < drifts; i++) {
    const th = r() * Math.PI * 2;
    const rad = PLAZA.radius * Math.sqrt(0.08 + 0.92 * r() ** 0.6);
    const cx = Math.cos(th) * rad;
    const cz = Math.sin(th) * rad;
    const kind = kindAt();
    const n = 2 + Math.floor(r() * 6);
    for (let j = 0; j < n; j++) add(cx + (r() - 0.5) * 0.9, cz + (r() - 0.5) * 0.9, j % 3 === 2 ? kindAt() : kind);
  }
  for (const pch of peaches) {
    for (let j = 0; j < count / 6; j++) {
      const a = r() * Math.PI * 2;
      const d = Math.sqrt(r()) * 3.2;
      add(pch.x + Math.cos(a) * d, pch.z + Math.sin(a) * d, 0);
    }
  }
  const g = new BufferGeometry();
  g.setAttribute('position', new BufferAttribute(new Float32Array(pos), 3));
  g.setAttribute('normal', new BufferAttribute(new Float32Array(nrm), 3));
  g.setAttribute('uv', new BufferAttribute(new Float32Array(uvs), 2));
  g.setAttribute('ink', new BufferAttribute(new Float32Array(ink), 3));
  g.setIndex(idx);
  g.computeBoundingSphere();

  const m = new MeshStandardNodeMaterial();
  m.name = 'ground-litter';
  const info = attribute<'vec3'>('ink', 'vec3');
  const petal = step(info.x, 0.25);
  const q = uv().sub(0.5).mul(2);
  const petalShape = length(q.mul(vec2(1, 1.35))).lessThan(float(0.95).sub(smoothstep(0.75, 1, q.y).mul(abs(q.x).lessThan(0.18).select(float(0.5), float(0)))));
  const leafShape = abs(q.x).lessThan(float(0.62).mul(float(1).sub(q.y.mul(q.y))));
  m.maskNode = petal.greaterThan(0.5).select(petalShape, leafShape);
  const pink = mix(colorUniform(COLORS.blossom), colorUniform(COLORS.blossomDeep), info.y.mul(0.7));
  const leafy = mix(colorUniform(COLORS.leafDry), colorUniform(COLORS.leafBrown), smoothstep(0.6, 0.9, info.x));
  const vein = smoothstep(0.06, 0.0, abs(q.x)).mul(float(1).sub(petal)).mul(0.25);
  m.colorNode = mix(leafy.mul(info.y.mul(0.3).add(0.75)), pink, petal).mul(float(1).sub(vein));
  m.roughnessNode = float(0.7);
  m.metalnessNode = float(0);
  const mesh = new Mesh(g, m);
  mesh.name = 'ground-litter';
  mesh.receiveShadow = true;
  return {
    mesh,
    dispose: () => {
      g.dispose();
      m.dispose();
    },
  };
}

export interface Courtyard {
  meshes: Mesh[];
  useTextures(maps: { roof: PbrMaps; wood: PbrMaps; stone: PbrMaps; rock: PbrMaps }, normals: boolean): void;
  dispose(): void;
}

export function buildCourtyard(layout: CourtyardLayout): Courtyard {
  const stone = createSurfaceMaterial('templeStone', { name: 'temple-stone', scale: 2, moss: 0.3 });
  const ink = attribute<'vec3'>('ink', 'vec3');
  const monolith = smoothstep(0.25, 0.3, ink.x);
  const bluestone = smoothstep(0.75, 0.8, ink.x);
  const contact = mix(float(1), smoothstep(0, 0.16, ink.z.sub(1)).mul(0.42).add(0.58), step(0.5, ink.z));
  const letters = engraving();
  const inscribed = colorUniform(COLORS.gold).mul(0.8);
  const finish = (masonry: Node<'vec3'>, smooth: Node<'vec3'>) => mix(mix(masonry, smooth, monolith).mul(contact), inscribed, letters);
  const procedural = stone.colorNode as Node<'vec3'>;
  stone.colorNode = finish(procedural, procedural.mul(mix(vec3(0.86, 0.88, 0.9), vec3(0.27, 0.31, 0.34), bluestone)));
  stone.metalnessNode = letters.mul(0.8);
  const roof = createSurfaceMaterial('roofTile', { name: 'roof-tile', scale: 2, side: DoubleSide });
  const lacquer = lacquerMaterial();
  const wood = createSurfaceMaterial('bark', { name: 'wood', scale: 2 });
  const metal = metalMaterial();
  const glow = new MeshStandardNodeMaterial();
  glow.name = 'lantern-glow';
  glow.colorNode = colorUniform(COLORS.glow);
  glow.emissiveNode = colorUniform(COLORS.glow).mul(1.6);
  const cloth = bannerMaterial();
  const rock = createSurfaceMaterial('rock', { name: 'stepping-stones', scale: 2.2, moss: 0.12 });
  const materials: Record<Slot, Material> = { stone, roof, lacquer, wood, metal, glow, cloth };

  const parts = kit();
  bake(parts, lantern, layout.lanterns);
  bake(parts, gate, layout.gates);
  bake(parts, pavilion, layout.pavilions);
  bake(parts, stele, layout.steles);
  bake(parts, (i) => flagpole(i % 2), layout.flagpoles);
  bake(parts, ding, layout.dings);
  bake(parts, () => ({ ...kit(), stone: grounded(0, block(0.84, 0.2, 0.52, [0, 0.06, 0], 0.035)) }), layout.kerb);

  const meshes: Mesh[] = [];
  for (const slot of SLOTS) {
    if (parts[slot].length === 0) continue;
    const mesh = new Mesh(mergeGeometries(parts[slot]), materials[slot]);
    mesh.name = `courtyard-${slot}`;
    mesh.castShadow = slot !== 'glow';
    mesh.receiveShadow = true;
    meshes.push(mesh);
  }
  const slab = blob(1, [0.62, 0.24, 0.5], 0.35, 4.2, 2);
  slab.translate(0, 0.04, 0);
  const stoneParts: BufferGeometry[] = layout.steppingStones.map((pl) => {
    _m.compose(_p.set(pl.x, 0, pl.z), _q.setFromEuler(_e.set(0, pl.yaw, 0)), _s.setScalar(pl.scale ?? 1));
    return paint(slab.clone().applyMatrix4(_m), 0);
  });
  slab.dispose();
  const stones = new Mesh(mergeGeometries(stoneParts), rock);
  stones.name = 'stepping-stones';
  stones.castShadow = true;
  stones.receiveShadow = true;
  meshes.push(stones);

  return {
    meshes,
    useTextures: (maps, normals) => {
      const masonry = pbrTriplanar(maps.stone, 1.4, { tint: new Color(0.95, 0.97, 0.95), normals });
      const hewn = pbrTriplanar(maps.rock, 0.9, { normals, normalScale: 0.65 });
      const grain = mix(float(1), dot(hewn.color, vec3(0.3, 0.59, 0.11)).div(0.165), mix(float(0.55), float(0.3), bluestone));
      const dressedStone = mix(colorUniform(COLORS.granite), colorUniform(COLORS.bluestone), bluestone).mul(grain).mul(hewn.ao);
      stone.colorNode = finish(masonry.color.mul(masonry.ao), dressedStone);
      stone.roughnessNode = mix(mix(masonry.roughness, mix(hewn.roughness.mul(0.9), float(0.42), bluestone), monolith), float(0.35), letters);
      if (masonry.normal && hewn.normal) stone.normalNode = normalize(mix(masonry.normal, mix(hewn.normal, normalView, bluestone.mul(0.6)), monolith));
      stone.needsUpdate = true;
      const tiles = pbrTriplanar(maps.roof, 2.2, { normals });
      roof.colorNode = tiles.color.mul(tiles.ao);
      roof.roughnessNode = tiles.roughness;
      if (tiles.normal) roof.normalNode = tiles.normal;
      roof.needsUpdate = true;
      const planks = pbrTriplanar(maps.wood, 1.6, { normals });
      wood.colorNode = planks.color.mul(planks.ao);
      wood.roughnessNode = planks.roughness;
      if (planks.normal) wood.normalNode = planks.normal;
      wood.needsUpdate = true;
    },
    dispose: () => {
      for (const m of meshes) m.geometry.dispose();
      for (const mat of [stone, roof, lacquer, wood, metal, glow, cloth, rock]) mat.dispose();
    },
  };
}
