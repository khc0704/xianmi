import {
  BufferAttribute,
  BufferGeometry,
  DataTexture,
  LinearFilter,
  Mesh,
  MeshStandardNodeMaterial,
  NoColorSpace,
  RGBAFormat,
  UnsignedByteType,
  ClampToEdgeWrapping,
  Color,
  Vector3,
  type Node,
} from 'three/webgpu';
import {
  abs,
  atan,
  attribute,
  clamp,
  cos,
  dot,
  float,
  floor,
  fract,
  length,
  max,
  min,
  mix,
  normalView,
  normalWorld,
  normalize,
  positionWorld,
  pow,
  sin,
  smoothstep,
  sqrt,
  step,
  texture,
  time,
  vec2,
  vec3,
} from 'three/tsl';
import { LAKE, STREAM, STREAM_DIR, STREAM_ORIGIN, rimDistance, rimRadius, waterDistance } from '@xianmi/shared';
import { GROUND_EXTENT } from './layout';
import {
  applySurface,
  bumpNormal,
  createSurfaceMaterial,
  mixSurfaces,
  surfaceColor,
  surfaceNodes,
  groundNormalView,
  groundUV,
  mixLayers,
  pbrLayer,
  pbrTriplanar,
  surfaceNoiseAt,
  waterNodes,
} from './surfaces';
import type { PbrMaps } from './assets';
import { colorUniform } from './materials';
import { pavingTSL } from './courtyard';
import { clamp as clampN, fbm2, rng, smoothstep as smoothN, valueNoise3 } from './random';
import { hash12 } from './tsl-utils';

type FloatNode = Node<'float'>;
type Vec2Node = Node<'vec2'>;

export interface Footprint {
  x: number;
  z: number;
  radius: number;
  ao: number;
  moss: number;
}

function buildGroundData(footprints: Footprint[]): DataTexture {
  const size = 256;
  const ext = GROUND_EXTENT;
  const texel = (2 * ext) / size;
  const ao = new Float32Array(size * size);
  const moss = new Float32Array(size * size);
  const meadow = new Float32Array(size * size);
  for (let j = 0; j < size; j++) {
    const z = -ext + (j + 0.5) * texel;
    for (let i = 0; i < size; i++) {
      const x = -ext + (i + 0.5) * texel;
      const idx = j * size + i;
      const wd = waterDistance(x, z);
      const rd = rimDistance(x, z);
      const patch = fbm2(x * 0.09 + 3.1, z * 0.09 - 7.7, 3);
      const bankMoss = smoothN(3.5, 0.6, wd) * (wd > 0 ? 1 : 0);
      const rimMoss = smoothN(6, 1, rd);
      moss[idx] = clampN(Math.max(bankMoss * 0.75, rimMoss * 0.55) * smoothN(0.3, 0.6, patch), 0, 1);
      meadow[idx] = smoothN(0.45, 0.75, fbm2(x * 0.03 - 11, z * 0.03 + 5, 3));
    }
  }
  for (const f of footprints) {
    const reach = f.radius * 1.8;
    const i0 = Math.max(0, Math.floor((f.x - reach + ext) / texel));
    const i1 = Math.min(size - 1, Math.ceil((f.x + reach + ext) / texel));
    const j0 = Math.max(0, Math.floor((f.z - reach + ext) / texel));
    const j1 = Math.min(size - 1, Math.ceil((f.z + reach + ext) / texel));
    for (let j = j0; j <= j1; j++) {
      const z = -ext + (j + 0.5) * texel;
      for (let i = i0; i <= i1; i++) {
        const x = -ext + (i + 0.5) * texel;
        const r = Math.hypot(x - f.x, z - f.z) / f.radius;
        const idx = j * size + i;
        ao[idx] = Math.max(ao[idx]!, f.ao * smoothN(1.15, 0.2, r));
        moss[idx] = Math.max(moss[idx]!, f.moss * smoothN(1.8, 0.8, r));
      }
    }
  }
  const data = new Uint8Array(size * size * 4);
  for (let k = 0; k < size * size; k++) {
    data[k * 4] = Math.round(clampN(ao[k]!, 0, 1) * 255);
    data[k * 4 + 1] = Math.round(clampN(moss[k]!, 0, 1) * 255);
    data[k * 4 + 2] = Math.round(clampN(meadow[k]!, 0, 1) * 255);
    data[k * 4 + 3] = 255;
  }
  const t = new DataTexture(data, size, size, RGBAFormat, UnsignedByteType);
  t.colorSpace = NoColorSpace;
  t.magFilter = LinearFilter;
  t.minFilter = LinearFilter;
  t.wrapS = ClampToEdgeWrapping;
  t.wrapT = ClampToEdgeWrapping;
  t.needsUpdate = true;
  return t;
}

export function streamTSL(p: Vec2Node) {
  const d = p.sub(vec2(STREAM_ORIGIN.x, STREAM_ORIGIN.z));
  const dir = vec2(STREAM_DIR.x, STREAM_DIR.z);
  const perp = vec2(-STREAM_DIR.z, STREAM_DIR.x);
  const u = dot(d, dir);
  const v = dot(d, perp);
  const a1 = u.mul(STREAM.freqA).add(STREAM.phaseA);
  const a2 = u.mul(STREAM.freqB).add(STREAM.phaseB);
  const c = sin(a1).mul(STREAM.wiggleA).add(sin(a2).mul(STREAM.wiggleB));
  const dc = cos(a1)
    .mul(STREAM.wiggleA * STREAM.freqA)
    .add(cos(a2).mul(STREAM.wiggleB * STREAM.freqB));
  const hw = sin(u.mul(STREAM.widthFreq).add(STREAM.widthPhase)).mul(STREAM.widthVar).add(STREAM.halfWidth);
  const s = v.sub(c);
  let sdf: FloatNode = abs(s).sub(hw).div(sqrt(dc.mul(dc).add(1)));
  sdf = max(sdf, max(float(STREAM.uMin).sub(u), u.sub(STREAM.uMax)));
  return { u, s, hw, sdf };
}

export function lakeTSL(p: Vec2Node): FloatNode {
  const l = p.sub(vec2(LAKE.x, LAKE.z));
  const a = atan(l.y, l.x);
  const r = sin(a.mul(3).add(1.3)).mul(0.12).add(sin(a.mul(5).add(0.2)).mul(0.07)).add(1).mul(LAKE.radius);
  return length(l).sub(r);
}

export function rimTSL(p: Vec2Node): FloatNode {
  const th = atan(p.y, p.x);
  const north = max(float(0), sin(th).negate());
  const base = float(66).sub(north.mul(north.sqrt()).mul(24));
  const wobble = sin(th.mul(3).add(0.7))
    .mul(2.6)
    .add(sin(th.mul(5).add(2.1)).mul(1.7))
    .add(sin(th.mul(9).add(0.3)).mul(0.9));
  return base.add(wobble.mul(float(1).sub(north.mul(0.35)))).sub(length(p));
}

function buildGroundGeometry(): BufferGeometry {
  const seg = 160;
  const rings = 44;
  const pos: number[] = [0, 0, 0];
  for (let k = 1; k <= rings; k++) {
    const t = k / rings;
    for (let s = 0; s < seg; s++) {
      const th = (s / seg) * Math.PI * 2;
      const r = t * rimRadius(th);
      pos.push(Math.cos(th) * r, 0, Math.sin(th) * r);
    }
  }
  const idx: number[] = [];
  for (let s = 0; s < seg; s++) idx.push(0, 1 + ((s + 1) % seg), 1 + s);
  for (let k = 1; k < rings; k++) {
    const a0 = 1 + (k - 1) * seg;
    const b0 = 1 + k * seg;
    for (let s = 0; s < seg; s++) {
      const s1 = (s + 1) % seg;
      idx.push(a0 + s, a0 + s1, b0 + s);
      idx.push(a0 + s1, b0 + s1, b0 + s);
    }
  }
  const g = new BufferGeometry();
  g.setAttribute('position', new BufferAttribute(new Float32Array(pos), 3));
  const nrm = new Float32Array(pos.length);
  for (let i = 1; i < nrm.length; i += 3) nrm[i] = 1;
  g.setAttribute('normal', new BufferAttribute(nrm, 3));
  g.setIndex(idx);
  g.computeBoundingSphere();
  return g;
}

function buildGroundMaterial(data: DataTexture): MeshStandardNodeMaterial {
  const m = new MeshStandardNodeMaterial();
  m.name = 'ground';
  const p = positionWorld.xz;

  const st = streamTSL(p);
  const lake = lakeTSL(p);
  const wd = min(st.sdf, lake);
  const inLake = step(lake, st.sdf);
  const rd = rimTSL(p);
  const gd = texture(data, p.add(GROUND_EXTENT).div(2 * GROUND_EXTENT));
  const contact = gd.r;
  const meadow = gd.b;
  const n2 = surfaceNoiseAt(p.mul(0.07), 'g');
  const n3 = surfaceNoiseAt(p.mul(0.23), 'b');

  const grass = surfaceNodes('grassGround', { projection: 'top' });
  const earth = surfaceNodes('earth', { scale: 1.3, projection: 'top' });
  const rock = surfaceNodes('rock', { scale: 1.4, moss: 0.35, projection: 'top' });
  const bank = smoothstep(2.4, 0.15, wd.add(n2.sub(0.5).mul(1.4))).mul(step(-0.3, wd));
  const worn = smoothstep(0.35, 0.8, contact).mul(0.7);
  const rimRock = smoothstep(2.8, 0.5, rd.add(n3.sub(0.5).mul(1.6)));
  let ground = mixSurfaces(grass, earth, max(bank, worn));
  ground = mixSurfaces(ground, rock, rimRock);
  ground = { ...ground, color: ground.color.mul(mix(float(1), float(0.86), meadow.mul(smoothstep(0.35, 0.75, n2)))) };

  const pave = pavingTSL(p, { distance: wd, side: step(0, st.s) });
  const paved = pave.cover;
  const flag = surfaceNodes('templeStone', { scale: 1.6, moss: 0, projection: 'top' });
  const flagTone = surfaceColor('templeStone').mul(mix(float(0.48), float(0.74), pave.tone));
  const flagMoss = smoothstep(0.55, 0.85, pave.tone.mul(0.5).add(n3.mul(0.5))).mul(0.45);
  const flagstone = { ...flag, color: mix(mix(flagTone, flag.color.mul(0.8), 0.35), surfaceColor('moss'), flagMoss), height: flag.height.mul(0.3).add(pave.stone) };
  const mortar = { ...earth, color: mix(earth.color.mul(0.55), surfaceColor('moss').mul(0.75), n3), height: float(0) };
  ground = mixSurfaces(ground, mortar, paved);
  ground = mixSurfaces(ground, flagstone, pave.stone.mul(paved));

  const water = smoothstep(0.02, -0.22, wd);
  const shore = smoothstep(0.45, 0.0, abs(wd.add(0.12)));
  const stones = smoothstep(0.25, 0.6, contact).mul(step(wd, 0));
  const flow = mix(vec2(STREAM_DIR.x, STREAM_DIR.z).mul(0.9), vec2(0.06, 0.02), inLake);
  const wet = waterNodes({ shallow: smoothstep(-3.5, -0.1, wd), foam: clamp(shore.mul(0.8).add(stones), 0, 1), flow });
  const surface = mixSurfaces(ground, wet, water);

  m.colorNode = surface.color.mul(float(1).sub(contact.mul(0.3)));
  m.roughnessNode = surface.roughness;
  m.metalnessNode = surface.metalness;
  m.normalNode = bumpNormal(surface.height, mix(float(0.03), float(0.02), water));
  return m;
}

export interface GroundMaps {
  grass: PbrMaps;
  leafy: PbrMaps;
  dirt: PbrMaps;
  rock: PbrMaps;
  marble: PbrMaps;
  flag: PbrMaps;
}

const JADE_TINT = new Color(0.78, 1.08, 0.9);

function buildGroundMaterialPbr(data: DataTexture, maps: GroundMaps, normals: boolean): MeshStandardNodeMaterial {
  const m = new MeshStandardNodeMaterial();
  m.name = 'ground-pbr';
  const p = positionWorld.xz;
  const st = streamTSL(p);
  const lake = lakeTSL(p);
  const wd = min(st.sdf, lake);
  const inLake = step(lake, st.sdf);
  const rd = rimTSL(p);
  const gd = texture(data, p.add(GROUND_EXTENT).div(2 * GROUND_EXTENT));
  const contact = gd.r;
  const shade = gd.g;
  const n2 = surfaceNoiseAt(p.mul(0.07), 'g');
  const n3 = surfaceNoiseAt(p.mul(0.23), 'b');
  const macro = surfaceNoiseAt(p.mul(0.021), 'r');
  const opts = { normals };

  const tint = colorUniform(JADE_TINT);
  const grassNear = pbrLayer(maps.grass, groundUV(4.2), { ...opts, tint });
  const grassFar = pbrLayer(maps.grass, groundUV(9.7).add(vec2(0.37, 0.61)), { ...opts, tint });
  let ground = mixLayers(grassNear, grassFar, smoothstep(0.3, 0.7, n2).mul(0.6));
  ground = { ...ground, color: ground.color.mul(mix(float(0.82), float(1.18), macro)) };
  const leafy = pbrLayer(maps.leafy, groundUV(3.6), opts);
  ground = mixLayers(ground, leafy, smoothstep(0.35, 0.8, max(shade.mul(0.8), contact)).mul(0.65));
  const dirt = pbrLayer(maps.dirt, groundUV(4.5), opts);
  const bank = smoothstep(2.2, 0.2, wd.add(n2.sub(0.5).mul(1.4))).mul(step(-0.3, wd));
  ground = mixLayers(ground, dirt, bank);
  const rock = pbrLayer(maps.rock, groundUV(3.2), opts);
  ground = mixLayers(ground, rock, smoothstep(2.8, 0.5, rd.add(n3.sub(0.5).mul(1.6))));

  const pave = pavingTSL(p, { distance: wd, side: step(0, st.s) });
  const dry = smoothstep(0.4, 0.8, wd);
  const stoneId = vec2(pave.tone.mul(7.31), pave.tone.mul(3.17));
  const marble = pbrLayer(maps.marble, groundUV(6.5).add(stoneId), opts);
  const marbleTone = { ...marble, color: marble.color.mul(mix(float(0.88), float(1.05), pave.tone)) };
  const mortar = { ...dirt, color: mix(dirt.color.mul(0.5), surfaceColor('moss').mul(0.7), n3) };
  const plaza = pave.plaza;
  const kerbStone = { ...marbleTone, color: marbleTone.color.mul(0.78) };
  ground = { ...ground, ao: ground.ao.mul(float(1).sub(pave.apron.mul(0.45))) };
  ground = mixLayers(ground, mortar, plaza);
  ground = mixLayers(ground, mixLayers(marbleTone, kerbStone, pave.kerb), pave.stone.mul(plaza));
  const flag = pbrLayer(maps.flag, groundUV(2.6), { ...opts, tint: colorUniform(new Color(0.8, 0.82, 0.86)) });
  const pathEdge = smoothstep(0.0, 0.25, pave.path.mul(n3.mul(0.6).add(0.7)).sub(0.3));
  ground = mixLayers(ground, flag, pathEdge.mul(dry).mul(float(1).sub(pave.plaza)));

  const water = smoothstep(0.02, -0.22, wd);
  const shore = smoothstep(0.45, 0.0, abs(wd.add(0.12)));
  const stones = smoothstep(0.25, 0.6, contact).mul(step(wd, 0));
  const flow = mix(vec2(STREAM_DIR.x, STREAM_DIR.z).mul(0.9), vec2(0.06, 0.02), inLake);
  const wet = waterNodes({ shallow: smoothstep(-3.5, -0.1, wd), foam: clamp(shore.mul(0.8).add(stones), 0, 1), flow });

  const ao = ground.ao.mul(float(1).sub(contact.mul(0.3)));
  m.colorNode = mix(ground.color.mul(ao), wet.color, water);
  m.roughnessNode = mix(ground.roughness, wet.roughness, water);
  m.metalnessNode = mix(ground.metalness, wet.metalness, water);
  const landNormal = normals ? groundNormalView(ground.normal) : normalView;
  m.normalNode = normalize(mix(landNormal, bumpNormal(wet.height, 0.02), water));
  return m;
}

function buildCliffGeometry(): BufferGeometry {
  const seg = 200;
  const ys = [0, -0.8, -2.5, -5, -9, -15, -23, -33, -46, -62, -82, -108, -140];
  const pos: number[] = [];
  const ink: number[] = [];
  for (let k = 0; k < ys.length; k++) {
    const y = ys[k]!;
    const depth = -y;
    for (let s = 0; s <= seg; s++) {
      const th = (s / seg) * Math.PI * 2;
      const rim = rimRadius(th);
      const jag = (valueNoise3(Math.cos(th) * 9, Math.sin(th) * 9, y * 0.07) - 0.5) * 7 * smoothN(0, 8, depth);
      const ledge = k === 0 ? 0 : (valueNoise3(Math.cos(th) * 3 + 5, Math.sin(th) * 3, y * 0.02) - 0.5) * 10;
      const r = rim - depth * 0.3 - depth * depth * 0.002 + jag + ledge * smoothN(2, 20, depth) * 0.6;
      pos.push(Math.cos(th) * r, y, Math.sin(th) * r);
      ink.push(0.62 - 0.12 * smoothN(0, 4, depth), 0.0, 0);
    }
  }
  const idx: number[] = [];
  const row = seg + 1;
  for (let k = 0; k < ys.length - 1; k++) {
    for (let s = 0; s < seg; s++) {
      const a = k * row + s;
      const b = (k + 1) * row + s;
      idx.push(a, b, a + 1, a + 1, b, b + 1);
    }
  }
  const g = new BufferGeometry();
  g.setAttribute('position', new BufferAttribute(new Float32Array(pos), 3));
  g.setAttribute('ink', new BufferAttribute(new Float32Array(ink), 3));
  g.setIndex(idx);
  g.computeVertexNormals();
  const n = g.getAttribute('normal');
  const p0 = new Vector3().fromBufferAttribute(g.getAttribute('position'), row * 3 + 10);
  const n0 = new Vector3().fromBufferAttribute(n, row * 3 + 10);
  if (n0.x * p0.x + n0.z * p0.z < 0) {
    const arr = g.index!.array as Uint16Array | Uint32Array;
    for (let i = 0; i < arr.length; i += 3) {
      const tmp = arr[i + 1]!;
      arr[i + 1] = arr[i + 2]!;
      arr[i + 2] = tmp;
    }
    g.computeVertexNormals();
  }
  g.computeBoundingSphere();
  return g;
}

export const CLOUD_SEA_LEVEL = -22;
const PEAK_BASE = -70;
const PEAK_RINGS = [0, 0.015, 0.04, 0.075, 0.12, 0.18, 0.26, 0.36, 0.5, 0.66, 0.83, 1];

function buildPeaksGeometry(): BufferGeometry {
  const r = rng(0xbeef);
  const pos: number[] = [];
  const ink: number[] = [];
  const idx: number[] = [];
  const seg = 18;
  const peaks: { x: number; z: number; d: number }[] = [];
  const bands = [
    { d0: 26, d1: 48, n: 8 },
    { d0: 40, d1: 90, n: 14 },
    { d0: 80, d1: 170, n: 20 },
    { d0: 170, d1: 320, n: 16 },
  ];
  for (const b of bands) {
    for (let i = 0; i < b.n; i++) {
      const north = r() < 0.72;
      const th = north ? -Math.PI + ((i + r()) / b.n) * Math.PI : ((i + r()) / b.n) * Math.PI;
      const d = rimRadius(th) + 14 + b.d0 + r() * (b.d1 - b.d0);
      peaks.push({ x: Math.cos(th) * d, z: Math.sin(th) * d, d });
    }
  }
  const addPillar = (cx: number, cz: number, summit: number, radius: number, seed: number) => {
    const height = summit - PEAK_BASE;
    const lean = { x: (r() - 0.5) * radius * 0.5, z: (r() - 0.5) * radius * 0.5 };
    const base = pos.length / 3;
    pos.push(cx + lean.x, summit, cz + lean.z);
    ink.push(0, 0, 0);
    for (let k = 1; k < PEAK_RINGS.length; k++) {
      const t = PEAK_RINGS[k]!;
      const y = summit - height * t;
      const dome = Math.sqrt(Math.min(1, t / 0.1));
      const ledge = 1 + (valueNoise3(seed, y * 0.11, 0) - 0.5) * 0.22;
      for (let s = 0; s < seg; s++) {
        const th = (s / seg) * Math.PI * 2;
        const n1 = valueNoise3(Math.cos(th) * 1.8 + seed, Math.sin(th) * 1.8, y * 0.02);
        const n2 = valueNoise3(Math.cos(th) * 4.5 - seed, Math.sin(th) * 4.5, y * 0.05);
        const ridge = (n1 - 0.5) * 0.7 + (Math.abs(n2 - 0.5) * 2 - 0.5) * 0.3;
        const rr = radius * dome * (1 + 0.35 * t) * ledge * (1 + ridge);
        const leanK = 1 - t;
        pos.push(cx + Math.cos(th) * rr + lean.x * leanK, y, cz + Math.sin(th) * rr + lean.z * leanK);
        ink.push(0, 0, t);
      }
    }
    for (let s = 0; s < seg; s++) idx.push(base, base + 1 + ((s + 1) % seg), base + 1 + s);
    for (let k = 1; k < PEAK_RINGS.length - 1; k++) {
      const a0 = base + 1 + (k - 1) * seg;
      const b0 = base + 1 + k * seg;
      for (let s = 0; s < seg; s++) {
        const s1 = (s + 1) % seg;
        idx.push(a0 + s, a0 + s1, b0 + s);
        idx.push(a0 + s1, b0 + s1, b0 + s);
      }
    }
  };
  for (const pk of peaks) {
    const far = Math.min(1, (pk.d - 60) / 300);
    const summit = CLOUD_SEA_LEVEL + 6 + r() * 16 + far * (30 + r() * 55);
    const radius = (5.5 + far * 16) * (0.7 + r() * 0.6);
    addPillar(pk.x, pk.z, summit, radius, r() * 100);
    const shoulders = Math.floor(r() * 3);
    for (let i = 0; i < shoulders; i++) {
      const a = r() * Math.PI * 2;
      const off = radius * (1.1 + r() * 0.8);
      const lower = CLOUD_SEA_LEVEL + (summit - CLOUD_SEA_LEVEL) * (0.3 + r() * 0.5);
      addPillar(pk.x + Math.cos(a) * off, pk.z + Math.sin(a) * off, lower, radius * (0.45 + r() * 0.3), r() * 100);
    }
  }
  const g = new BufferGeometry();
  g.setAttribute('position', new BufferAttribute(new Float32Array(pos), 3));
  g.setAttribute('ink', new BufferAttribute(new Float32Array(ink), 3));
  g.setIndex(idx);
  g.computeVertexNormals();
  g.computeBoundingSphere();
  return g;
}

export interface Terrain {
  meshes: Mesh[];
  useGroundMaps(maps: GroundMaps, normals: boolean): void;
  useRockMaps(face: PbrMaps, moss: PbrMaps, normals: boolean): void;
  dispose(): void;
}

export function buildTerrain(footprints: Footprint[]): Terrain {
  const data = buildGroundData(footprints);
  const ground = new Mesh(buildGroundGeometry(), buildGroundMaterial(data));
  ground.name = 'ground';

  ground.receiveShadow = true;

  const cliffs = new Mesh(buildCliffGeometry(), createSurfaceMaterial('rock', { name: 'cliffs', scale: 0.45, moss: 0.55 }));
  cliffs.name = 'cliffs';
  cliffs.receiveShadow = true;

  const fromSummit = attribute<'vec3'>('ink', 'vec3').z;
  const peakRock = surfaceNodes('rock', { scale: 0.12, moss: 1.0 });
  const crownNoise = surfaceNoiseAt(positionWorld.xz.mul(0.05), 'g');
  const crown = smoothstep(0.16, 0.05, fromSummit.add(crownNoise.sub(0.5).mul(0.08)));
  const canopy = mix(surfaceColor('needle'), surfaceColor('needleLight'), crownNoise).mul(surfaceNoiseAt(positionWorld.xz.mul(0.4), 'b').mul(0.3).add(0.8));
  const peakMat = new MeshStandardNodeMaterial();
  peakMat.name = 'peaks';
  applySurface(peakMat, { ...peakRock, color: mix(peakRock.color, canopy, crown) }, 2.5);
  const peaks = new Mesh(buildPeaksGeometry(), peakMat);
  peaks.name = 'peaks';

  return {
    meshes: [ground, cliffs, peaks],
    useGroundMaps: (maps, normals) => {
      const old = ground.material as MeshStandardNodeMaterial;
      ground.material = buildGroundMaterialPbr(data, maps, normals);
      old.dispose();
    },
    useRockMaps: (face, moss, normals) => {
      const cliffMat = cliffs.material as MeshStandardNodeMaterial;
      const wall = pbrTriplanar(face, 5, { tint: new Color(1.15, 1.18, 1.22), normals });
      const ledge = pbrTriplanar(moss, 3.5, { normals });
      const mossy = smoothstep(0.45, 0.8, normalWorld.y.add(surfaceNoiseAt(positionWorld.xz.mul(0.08), 'r').sub(0.5).mul(0.5)));
      cliffMat.colorNode = mix(wall.color, ledge.color, mossy).mul(mix(wall.ao, ledge.ao, mossy));
      cliffMat.roughnessNode = mix(wall.roughness, ledge.roughness, mossy);
      if (wall.normal && ledge.normal) cliffMat.normalNode = normalize(mix(wall.normal, ledge.normal, mossy));
      cliffMat.needsUpdate = true;

      const pillar = pbrTriplanar(face, 14, { tint: new Color(1.15, 1.18, 1.22), normals });
      const pillarMoss = pbrTriplanar(moss, 9, { normals: false });
      const peakMoss = smoothstep(0.35, 0.75, normalWorld.y);
      peakMat.colorNode = mix(mix(pillar.color, pillarMoss.color, peakMoss).mul(pillar.ao), canopy, crown);
      peakMat.roughnessNode = pillar.roughness;
      if (pillar.normal) peakMat.normalNode = pillar.normal;
      peakMat.needsUpdate = true;
    },
    dispose: () => {
      data.dispose();
      for (const m of [ground, cliffs, peaks]) {
        m.geometry.dispose();
        (m.material as MeshStandardNodeMaterial).dispose();
      }
    },
  };
}

