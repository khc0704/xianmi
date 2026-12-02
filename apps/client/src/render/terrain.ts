// Terrain: the plateau ground (ink-wash shader with stream, lake, moss dots), its cliffs, and the
// sea of distant peaks (遠山) below. Owner: technical artist (render team).
import {
  BufferAttribute,
  BufferGeometry,
  DataTexture,
  LinearFilter,
  Mesh,
  MeshBasicNodeMaterial,
  NoColorSpace,
  RGBAFormat,
  UnsignedByteType,
  ClampToEdgeWrapping,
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
import {
  CLEAR_RADIUS,
  GROUND_EXTENT,
  LAKE,
  STREAM,
  STREAM_DIR,
  STREAM_ORIGIN,
  rimDistance,
  rimRadius,
  waterDistance,
} from './layout';
import {
  applyOutlineMRT,
  colorUniform,
  createInkMaterial,
  inkRamp,
  noiseAt,
  paperAt,
  quantizeInk,
} from './materials';
import { PIGMENT_HEX } from './palette';
import { renderState } from './context';
import { clamp as clampN, fbm2, rng, smoothstep as smoothN, valueNoise3 } from './random';
import { hash12 } from './tsl-utils';
import { paint, paintBy } from './geometry';

type FloatNode = Node<'float'>;
type Vec2Node = Node<'vec2'>;

/** Soft ink stamped onto the ground under props (contact wash) and moss density around them. */
export interface Footprint {
  x: number;
  z: number;
  radius: number;
  /** Darkening 0..1 at the centre. */
  ao: number;
  /** Moss-dot density 0..1 within ~1.6 × radius. */
  moss: number;
}

// ---------------------------------------------------------------------------------------------
// Ground data texture (R = contact wash, G = moss density, B = meadow darkness)
// ---------------------------------------------------------------------------------------------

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

// ---------------------------------------------------------------------------------------------
// TSL mirrors of layout.ts
// ---------------------------------------------------------------------------------------------

function streamTSL(p: Vec2Node) {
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
  const hw = sin(u.mul(STREAM.widthFreq).add(0.4)).mul(STREAM.widthVar).add(STREAM.halfWidth);
  const s = v.sub(c);
  let sdf: FloatNode = abs(s).sub(hw).div(sqrt(dc.mul(dc).add(1)));
  sdf = max(sdf, max(float(STREAM.uMin).sub(u), u.sub(STREAM.uMax)));
  return { u, s, hw, sdf };
}

function lakeTSL(p: Vec2Node): FloatNode {
  const l = p.sub(vec2(LAKE.x, LAKE.z));
  const a = atan(l.y, l.x);
  const r = sin(a.mul(3).add(1.3)).mul(0.12).add(sin(a.mul(5).add(0.2)).mul(0.07)).add(1).mul(LAKE.radius);
  return length(l).sub(r);
}

function rimTSL(p: Vec2Node): FloatNode {
  const th = atan(p.y, p.x);
  const north = max(float(0), sin(th).negate());
  const base = float(66).sub(pow(north, float(1.4)).mul(24));
  const wobble = sin(th.mul(3).add(0.7))
    .mul(2.6)
    .add(sin(th.mul(5).add(2.1)).mul(1.7))
    .add(sin(th.mul(9).add(0.3)).mul(0.9));
  return base.add(wobble.mul(float(1).sub(north.mul(0.35)))).sub(length(p));
}

// ---------------------------------------------------------------------------------------------
// Ground
// ---------------------------------------------------------------------------------------------

function buildGroundGeometry(): BufferGeometry {
  const seg = 200;
  const rings = 56;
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

function buildGroundMaterial(data: DataTexture): MeshBasicNodeMaterial {
  const m = new MeshBasicNodeMaterial();
  m.name = 'ink-ground';
  const p = positionWorld.xz;
  const t = time;

  const st = streamTSL(p);
  const lake = lakeTSL(p);
  const wd = min(st.sdf, lake);
  const inLake = step(lake, st.sdf);
  const rd = rimTSL(p);
  const gd = texture(data, p.add(GROUND_EXTENT).div(2 * GROUND_EXTENT));
  const ao = gd.r;
  const moss = gd.g;
  const meadow = gd.b;

  const n1 = noiseAt(p.mul(0.011), 'r');
  const n2 = noiseAt(p.mul(0.045), 'g');
  const n3 = noiseAt(p.mul(0.23), 'b');
  const n4 = noiseAt(p.mul(0.07).add(vec2(0.31, 0.77)), 'r');

  // Broad paper / 清墨 washes with dry-brush texture inside.
  let v: FloatNode = float(1.02)
    .sub(smoothstep(0.5, 0.8, n1).mul(0.2))
    .sub(smoothstep(0.55, 0.85, n2).mul(0.08))
    .sub(meadow.mul(smoothstep(0.35, 0.7, n4)).mul(0.14))
    .add(n3.sub(0.5).mul(0.06));
  // Contact wash under props.
  v = v.sub(ao.mul(n3.mul(0.5).add(0.65)).mul(0.42));
  // Banks: darker wet ground.
  const bank = smoothstep(3.0, 0.0, wd).mul(step(0, wd));
  v = v.sub(bank.mul(n2.mul(0.25).add(0.14)));
  // Rim: ink gathers toward the cliff edge.
  v = v.sub(smoothstep(6, 0, rd).mul(n2.mul(0.3).add(0.2)));

  // Moss dots (點苔): one jittered dot per cell, present with probability = moss density.
  const cp = p.mul(1.7);
  const cell = floor(cp);
  const h1 = hash12(cell);
  const h2 = hash12(cell.add(17.17));
  const h3 = hash12(cell.add(41.73));
  const centre = cell.add(vec2(h2, h3).mul(0.4).add(0.3));
  const rad = h1.mul(0.14).add(0.07);
  const dotMask = smoothstep(rad, rad.mul(0.5), length(cp.sub(centre))).mul(step(h1, moss.mul(1.15)));
  v = mix(v, h2.mul(0.2).add(0.02), dotMask);

  // Water: left as paper (留白) with drawn ripple lines; slight 石青 wash.
  const water = smoothstep(0.05, -0.2, wd);
  const lane = st.s.div(st.hw);
  const ripS = fract(lane.mul(1.4).add(sin(st.u.mul(0.55).sub(t.mul(1.3))).mul(0.18)).add(n2.mul(0.5)));
  const dashS = smoothstep(0.42, 0.62, noiseAt(vec2(st.u.mul(0.05).sub(t.mul(0.05)), lane.mul(0.21)), 'g'));
  const lineS = smoothstep(0.075, 0.015, abs(ripS.sub(0.5))).mul(dashS);
  const ripL = fract(p.y.mul(0.5).add(sin(p.x.mul(0.28).add(t.mul(0.3))).mul(0.3)).add(n2.mul(0.7)));
  const dashL = smoothstep(0.45, 0.64, noiseAt(vec2(p.x.mul(0.035).add(t.mul(0.004)), p.y.mul(0.12)), 'g'));
  const lineL = smoothstep(0.06, 0.012, abs(ripL.sub(0.5))).mul(dashL);
  const lines = mix(lineS, lineL, inLake);
  const deep = smoothstep(0, -4, wd);
  const waterV = float(0.97).sub(deep.mul(0.08)).sub(lines.mul(0.38));
  v = mix(v, waterV, water);

  // Drawn bank contour: dark line of varying width hugging the water.
  const cw = n3.mul(0.2).add(0.06).mul(smoothstep(0.25, 0.6, n4).mul(0.8).add(0.4));
  const contour = smoothstep(cw, cw.mul(0.25), abs(wd.sub(0.04)));
  v = mix(v, n2.mul(0.15).add(0.12), contour.mul(0.9));
  // Rim contour.
  const rimLine = smoothstep(0.55, 0.12, rd);
  v = mix(v, float(0.06), rimLine);

  // Low tier: world-space paper grain so the ground still reads as painted paper without post.
  if (!renderState.mrt) {
    const pp = paperAt(p.mul(0.35));
    v = v.add(pp.r.sub(0.5).mul(0.06)).add(pp.g.sub(0.5).mul(0.08));
  }

  const { q } = quantizeInk(v, 0.14);
  let col = inkRamp(q);
  const shadeK = mix(float(0.5), float(1.05), q);
  const azurite = colorUniform(PIGMENT_HEX.azurite);
  const malachite = colorUniform(PIGMENT_HEX.malachite);
  const ochre = colorUniform(PIGMENT_HEX.ochre);
  col = mix(col, azurite.mul(shadeK), water.mul(0.16).add(contour.mul(0.06)));
  col = mix(col, malachite.mul(shadeK), clamp(bank.mul(0.12).add(dotMask.mul(0.18)), 0, 1));
  col = mix(col, ochre.mul(shadeK), smoothstep(8, 1, rd).mul(0.12));

  m.colorNode = col;
  applyOutlineMRT(m, 0.75);
  return m;
}

// ---------------------------------------------------------------------------------------------
// Cliffs
// ---------------------------------------------------------------------------------------------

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
      const jag = k === 0 ? 0 : (valueNoise3(Math.cos(th) * 9, Math.sin(th) * 9, y * 0.07) - 0.5) * 7;
      const ledge = k === 0 ? 0 : (valueNoise3(Math.cos(th) * 3 + 5, Math.sin(th) * 3, y * 0.02) - 0.5) * 10;
      const r = rim + depth * 0.42 + jag + ledge * smoothN(2, 20, depth);
      pos.push(Math.cos(th) * r, y, Math.sin(th) * r);
      ink.push(0.55 - 0.15 * smoothN(0, 6, depth), 0.12, 0);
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
  // Make sure faces point outward (away from the plateau axis).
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

// ---------------------------------------------------------------------------------------------
// Sea of peaks (遠山)
// ---------------------------------------------------------------------------------------------

function buildPeaksGeometry(): BufferGeometry {
  const r = rng(0xbeef);
  const pos: number[] = [];
  const ink: number[] = [];
  const idx: number[] = [];
  const rings = 16;
  const seg = 22;
  const peaks: { x: number; z: number; d: number }[] = [];
  // Rings of peaks; nearer ones higher (we look down on them from the plateau), farther lower.
  const bands = [
    { d0: 0, d1: 20, n: 16 },
    { d0: 20, d1: 55, n: 22 },
    { d0: 55, d1: 110, n: 24 },
    { d0: 110, d1: 200, n: 22 },
  ];
  for (const b of bands) {
    for (let i = 0; i < b.n; i++) {
      const th = ((i + r() * 0.8) / b.n) * Math.PI * 2;
      const rim = rimRadius(th);
      const d = rim + 26 + b.d0 + r() * (b.d1 - b.d0);
      peaks.push({ x: Math.cos(th) * d, z: Math.sin(th) * d, d });
    }
  }
  for (const pk of peaks) {
    const summit = 16 - 0.55 * pk.d + (r() - 0.5) * 18;
    const height = 90 + pk.d * 0.5;
    const radius = (14 + pk.d * 0.16) * (0.7 + r() * 0.6);
    const sharp = 0.55 + r() * 0.25;
    const lean = { x: (r() - 0.5) * radius * 0.3, z: (r() - 0.5) * radius * 0.3 };
    const seed = r() * 100;
    const base = pos.length / 3;
    // Summit vertex.
    pos.push(pk.x + lean.x, summit, pk.z + lean.z);
    ink.push(0.28, 0.3, 0);
    for (let k = 1; k <= rings; k++) {
      const t = k / rings;
      const y = summit - height * Math.pow(t, 1.25);
      for (let s = 0; s < seg; s++) {
        const th = (s / seg) * Math.PI * 2;
        const ridge = valueNoise3(Math.cos(th) * 1.8 + seed, Math.sin(th) * 1.8, t * 3.5) - 0.5;
        const rr = radius * Math.pow(t, sharp) * (1 + ridge * 0.75);
        const leanK = 1 - t;
        pos.push(
          pk.x + Math.cos(th) * rr + lean.x * leanK,
          y,
          pk.z + Math.sin(th) * rr + lean.z * leanK,
        );
        const tone = 0.26 + 0.38 * Math.pow(t, 0.6) + ridge * 0.25;
        ink.push(tone, 0.32 * (1 - t), t);
      }
    }
    for (let s = 0; s < seg; s++) idx.push(base, base + 1 + ((s + 1) % seg), base + 1 + s);
    for (let k = 1; k < rings; k++) {
      const a0 = base + 1 + (k - 1) * seg;
      const b0 = base + 1 + k * seg;
      for (let s = 0; s < seg; s++) {
        const s1 = (s + 1) % seg;
        idx.push(a0 + s, a0 + s1, b0 + s);
        idx.push(a0 + s1, b0 + s1, b0 + s);
      }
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

// ---------------------------------------------------------------------------------------------

export interface Terrain {
  meshes: Mesh[];
  dispose(): void;
}

export function buildTerrain(footprints: Footprint[]): Terrain {
  const data = buildGroundData(footprints);
  const ground = new Mesh(buildGroundGeometry(), buildGroundMaterial(data));
  ground.name = 'ground';

  const inkAttr = attribute<'vec3'>('ink', 'vec3');
  const cliffFade = smoothstep(-4, -70, positionWorld.y);
  const cliffs = new Mesh(
    buildCliffGeometry(),
    createInkMaterial({
      name: 'ink-cliff',
      vertexInk: true,
      shade: 0.45,
      brush: 0.22,
      brushScale: 0.11,
      streak: true,
      rim: 0.2,
      pigment: 'ochre',
      fadeToPaper: cliffFade,
      outline: 0.8,
    }),
  );
  cliffs.name = 'cliffs';

  // Mist line: lower parts of each peak dissolve into paper along a wavy, noisy boundary.
  const mistNoise = noiseAt(positionWorld.xz.mul(0.004).add(positionWorld.y.mul(0.002)), 'r');
  const peakFade = smoothstep(0.18, 0.62, inkAttr.z.add(mistNoise.sub(0.5).mul(0.45)));
  const peaks = new Mesh(
    buildPeaksGeometry(),
    createInkMaterial({
      name: 'ink-peaks',
      vertexInk: true,
      shade: 0.35,
      brush: 0.2,
      brushScale: 0.035,
      streak: true,
      rim: 0.3,
      pigment: 'indigo',
      fadeToPaper: peakFade,
      outline: 0.6,
    }),
  );
  peaks.name = 'peaks';

  return {
    meshes: [ground, cliffs, peaks],
    dispose: () => {
      data.dispose();
      for (const m of [ground, cliffs, peaks]) {
        m.geometry.dispose();
        (m.material as MeshBasicNodeMaterial).dispose();
      }
    },
  };
}

export { CLEAR_RADIUS, paint, paintBy, vec3 };
