import { BufferAttribute, BufferGeometry, Color, Mesh, Vector3 } from 'three/webgpu';
import { dot, mix, normalWorld, normalize, positionWorld, smoothstep, vec2, vec3 } from 'three/tsl';
import { PLATEAU_PROPS, TERRACE_LOBES, type PlateauProp } from '@xianmi/shared';
import type { PbrMaps } from './assets';
import { blob } from './flora';
import { mergeGeometries, paint, place } from './geometry';
import { lerp, rng, valueNoise3 } from './random';
import { createSurfaceMaterial, pbrTriplanar, surfaceNoiseAt } from './surfaces';
import type { FallSpec } from './waterfall';

const LOBE_HEIGHTS = [5.6, 4.8, 3.4, 6.6, 7.2];
const FALL_LOBE = 1;
const FALL_DIRECTION = 1.35;
const BASE_INSET = 0.35;
const SEGMENTS = 40;
const SCREE_ARC: readonly [number, number] = [0.15 * Math.PI, 0.85 * Math.PI];
const SCREE_PER_LOBE = 10;
const LEANING_SLABS: readonly (readonly [lobe: number, theta: number])[] = [
  [0, 1.95],
  [2, 1.15],
];

interface Column {
  x: number;
  z: number;
  radius: number;
  height: number;
  seed: number;
  dome: number;
  flatTop: boolean;
  lobe: number;
}

interface Ring {
  y: number;
  scale: number;
  jitter: boolean;
}

const SHOULDERS: readonly [number, number][] = [
  [1.2, 0.42],
  [2.3, 0.34],
  [0.2, 0.3],
];

function columnsOf(p: PlateauProp): Column[] {
  const c = Math.cos(p.yaw);
  const s = Math.sin(p.yaw);
  const cols: Column[] = [];
  TERRACE_LOBES.forEach((l, i) => {
    const x = p.x + (l.x * c + l.z * s) * p.size;
    const z = p.z + (-l.x * s + l.z * c) * p.size;
    const radius = (l.r - BASE_INSET) * p.size;
    const height = (LOBE_HEIGHTS[i] ?? 5) * p.size;
    cols.push({ x, z, radius, height, seed: i * 7.3 + 1.1, dome: i === FALL_LOBE ? 0.03 : 0.3, flatTop: i === FALL_LOBE, lobe: i });
    if (i === FALL_LOBE) return;
    for (const [a, size] of SHOULDERS) {
      const dir = a + p.yaw + i * 0.4;
      const small = radius * size;
      const d = radius - small * 0.55;
      cols.push({
        x: x + Math.cos(dir) * d,
        z: z + Math.sin(dir) * d,
        radius: small,
        height: height * (0.22 + size * 0.5),
        seed: i * 7.3 + a * 3.1 + 40,
        dome: 0.15,
        flatTop: false,
        lobe: -1,
      });
    }
  });
  return cols;
}

function wobble(col: Column, theta: number, y: number): number {
  const cx = Math.cos(theta);
  const sz = Math.sin(theta);
  const broad = valueNoise3(cx * 1.6 + col.seed, sz * 1.6, y * 0.22);
  const mid = valueNoise3(cx * 3.3 - col.seed, sz * 3.3, y * 0.5 + 7);
  const fine = valueNoise3(cx * 7.5 + col.seed * 0.5, sz * 7.5, y * 1.1 + 3);
  return 1 + (broad - 0.5) * 0.36 + (mid - 0.5) * 0.16 + (fine - 0.5) * 0.08;
}

function tilt(col: Column, theta: number, level: number): number {
  return (valueNoise3(Math.cos(theta) * 1.3 + level * 2.7, Math.sin(theta) * 1.3, col.seed) - 0.5) * 0.7;
}

function ringsOf(col: Column): Ring[] {
  const h = col.height;
  const j = (k: number) => ((col.seed * k) % 1) - 0.5;
  const cuts = [0, h * (0.32 + j(13) * 0.1), h * (0.64 + j(7) * 0.1), h];
  const rings: Ring[] = [{ y: -0.6, scale: col.radius * 1.04, jitter: false }];
  let r = col.radius;
  for (let i = 0; i < cuts.length - 1; i++) {
    const y0 = cuts[i]!;
    const y1 = cuts[i + 1]!;
    rings.push(
      { y: y0, scale: r, jitter: i > 0 },
      { y: (y0 + y1) / 2, scale: r * 0.975, jitter: true },
      { y: y1 - 0.14, scale: r * 0.94, jitter: true },
    );
    r = r * 0.94 - (i === cuts.length - 2 ? 0 : 0.12 + (j(3 + i) + 0.5) * 0.22);
  }
  rings.push({ y: h, scale: r * 0.99, jitter: !col.flatTop }, { y: h + 0.07, scale: r * 0.92, jitter: !col.flatTop });
  return rings;
}

function columnGeometry(cols: Column[]): BufferGeometry {
  const pos: number[] = [];
  const idx: number[] = [];
  for (const col of cols) {
    const rings = ringsOf(col);
    const base = pos.length / 3;
    rings.forEach((ring, k) => {
      for (let j = 0; j < SEGMENTS; j++) {
        const theta = (j / SEGMENTS) * Math.PI * 2;
        const r = ring.scale * wobble(col, theta, ring.y);
        const y = ring.y + (ring.jitter ? tilt(col, theta, k) * Math.min(1, col.height / 4) : 0);
        pos.push(col.x + Math.cos(theta) * r, y, col.z + Math.sin(theta) * r);
      }
    });
    for (let k = 0; k < rings.length - 1; k++) {
      for (let j = 0; j < SEGMENTS; j++) {
        const a = base + k * SEGMENTS + j;
        const b = base + k * SEGMENTS + ((j + 1) % SEGMENTS);
        idx.push(a, a + SEGMENTS, b, b, a + SEGMENTS, b + SEGMENTS);
      }
    }
    const top = base + (rings.length - 1) * SEGMENTS;
    const inner = pos.length / 3;
    const lastRing = rings[rings.length - 1]!;
    for (let j = 0; j < SEGMENTS; j++) {
      const theta = (j / SEGMENTS) * Math.PI * 2;
      const r = lastRing.scale * 0.55 * wobble(col, theta, col.height + 1);
      const bump = col.flatTop ? 0 : (valueNoise3(Math.cos(theta) * 2 + col.seed, Math.sin(theta) * 2, 5) - 0.3) * 0.35;
      pos.push(col.x + Math.cos(theta) * r, col.height + 0.07 + col.dome * 0.7 + bump, col.z + Math.sin(theta) * r);
    }
    for (let j = 0; j < SEGMENTS; j++) {
      const a = top + j;
      const b = top + ((j + 1) % SEGMENTS);
      const c = inner + j;
      const d = inner + ((j + 1) % SEGMENTS);
      idx.push(a, c, b, b, c, d);
    }
    const centre = pos.length / 3;
    pos.push(col.x, col.height + 0.07 + col.dome, col.z);
    for (let j = 0; j < SEGMENTS; j++) idx.push(inner + j, centre, inner + ((j + 1) % SEGMENTS));
  }
  const g = new BufferGeometry();
  g.setAttribute('position', new BufferAttribute(new Float32Array(pos), 3));
  g.setIndex(idx);
  g.computeVertexNormals();
  g.computeBoundingSphere();
  return g;
}

function screeOf(cols: Column[]): BufferGeometry[] {
  const pieces: BufferGeometry[] = [];
  for (const col of cols.filter((c) => c.lobe >= 0)) {
    const rand = rng(Math.round(col.seed * 1000));
    for (let n = 0; n < SCREE_PER_LOBE; n++) {
      const theta = lerp(SCREE_ARC[0], SCREE_ARC[1], rand());
      const size = 0.1 + rand() ** 2 * 0.4;
      const out = col.radius * wobble(col, theta, 0) + size * (0.1 + rand() * 0.9) - 0.04;
      const spin: [number, number, number] = [(rand() - 0.5) * 0.6, rand() * Math.PI * 2, (rand() - 0.5) * 0.5];
      if (col.flatTop && Math.abs(theta - FALL_DIRECTION) < 0.5) continue;
      const rock = blob(size, [1.25, 0.55 + rand() * 0.35, 1], 0.55, col.seed + n * 3.7, 1);
      pieces.push(place(rock, [col.x + Math.cos(theta) * out, size * 0.15, col.z + Math.sin(theta) * out], spin));
    }
  }
  for (const [lobe, theta] of LEANING_SLABS) {
    const col = cols.find((c) => c.lobe === lobe);
    if (!col) continue;
    const out = col.radius * wobble(col, theta, 0.6) + 0.28;
    const slab = blob(1, [0.78, 0.13, 0.52], 0.3, col.seed * 2.1, 1);
    pieces.push(place(slab, [col.x + Math.cos(theta) * out, 0.6, col.z + Math.sin(theta) * out], [0, Math.PI - theta, 1.13]));
  }
  return pieces;
}

function fallOf(col: Column): FallSpec {
  const rings = ringsOf(col);
  const edge = rings[rings.length - 2]!;
  const r = edge.scale * wobble(col, FALL_DIRECTION, col.height) - 0.06;
  const flow = new Vector3(Math.cos(FALL_DIRECTION), 0, Math.sin(FALL_DIRECTION));
  const top = col.height + 0.1;
  return {
    at: new Vector3(col.x + flow.x * r, top, col.z + flow.z * r),
    flow,
    halfWidth: 0.55,
    runnel: Math.min(1.8, r * 0.8),
    launch: 1.9,
    fallTime: Math.sqrt(top / 4.9),
    rows: 18,
    fade: [0.93, 1.02],
    plunge: 0.55,
    mist: 'plunge',
  };
}

export interface TerraceSummit {
  x: number;
  y: number;
  z: number;
}

export interface Terrace {
  mesh: Mesh | null;
  falls: FallSpec[];
  summits: TerraceSummit[];
  footprints: { x: number; z: number; radius: number }[];
  useRockMaps(face: PbrMaps, moss: PbrMaps, normals: boolean): void;
  dispose(): void;
}

export function buildTerraces(): Terrace {
  const cols = PLATEAU_PROPS.filter((p) => p.kind === 'terrace').flatMap(columnsOf);
  const footprints = cols.map((c) => ({ x: c.x, z: c.z, radius: c.radius + BASE_INSET }));
  if (cols.length === 0) {
    return { mesh: null, falls: [], summits: [], footprints, useRockMaps: () => {}, dispose: () => {} };
  }
  const material = createSurfaceMaterial('rock', { name: 'terrace', scale: 0.6, moss: 0.7 });
  const mesh = new Mesh(mergeGeometries([columnGeometry(cols), ...screeOf(cols)].map((g) => paint(g, 0))), material);
  mesh.name = 'terrace';
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  const falls = cols.filter((c) => c.flatTop).map(fallOf);
  const summits = cols
    .filter((c) => c.height > 6 && c.radius > 1.5)
    .map((c) => ({ x: c.x - c.radius * 0.25, y: c.height + 0.06 + c.dome * 0.6, z: c.z - c.radius * 0.3 }));
  return {
    mesh,
    falls,
    summits,
    footprints,
    useRockMaps: (face, moss, normals) => {
      const raw = pbrTriplanar(face, 4, { tint: new Color(1.12, 1.15, 1.18), normals });
      const luma = dot(raw.color, vec3(0.3, 0.59, 0.11));
      const streaks = smoothstep(0.35, 0.8, surfaceNoiseAt(vec2(positionWorld.x.add(positionWorld.z).mul(1.7), positionWorld.y.mul(0.12)), 'g'));
      const wall = { ...raw, color: mix(raw.color, vec3(luma).mul(vec3(0.96, 1.0, 1.05)), 0.7).mul(mix(1.12, 0.78, streaks)) };
      const ledge = pbrTriplanar(moss, 2.5, { normals });
      const mossy = smoothstep(0.42, 0.75, normalWorld.y.add(surfaceNoiseAt(positionWorld.xz.mul(0.3), 'r').sub(0.5).mul(0.5)));
      const damp = smoothstep(1.2, 0.0, positionWorld.y).mul(0.25);
      material.colorNode = mix(wall.color, ledge.color, mossy).mul(mix(wall.ao, ledge.ao, mossy)).mul(mix(1, 0.8, damp));
      material.roughnessNode = mix(wall.roughness, ledge.roughness, mossy);
      if (wall.normal && ledge.normal) material.normalNode = normalize(mix(wall.normal, ledge.normal, mossy));
      material.needsUpdate = true;
    },
    dispose: () => {
      mesh.geometry.dispose();
      material.dispose();
    },
  };
}
