// Creature materials (PBR): shared body material with per-object hit flash / dissolve / glow, procedural
// surface texture, and the transparent effect mesh (contact shadow + 雷印 rune billboards).
// Owner: technical artist #2 (creatures). Concepts: docs/tech/creatures.md §4.
import {
  BufferAttribute,
  BufferGeometry,
  Color,
  DataTexture,
  FrontSide,
  LinearFilter,
  LinearMipmapLinearFilter,
  MeshBasicNodeMaterial,
  MeshStandardNodeMaterial,
  NoColorSpace,
  RepeatWrapping,
  RGBAFormat,
  Sphere,
  UnsignedByteType,
  Vector3,
  type Node,
  type Side,
} from 'three/webgpu';
import {
  abs,
  attribute,
  cameraProjectionMatrix,
  clamp,
  cos,
  cross,
  dot,
  float,
  length,
  max,
  mix,
  modelViewMatrix,
  normalGeometry,
  normalView,
  positionGeometry,
  positionView,
  pow,
  select,
  sign,
  sin,
  smoothstep,
  step,
  texture,
  time,
  userData,
  vec2,
  vec3,
  vec4,
} from 'three/tsl';

type FloatNode = Node<'float'>;
type Vec2Node = Node<'vec2'>;
type Vec3Node = Node<'vec3'>;
type Vec4Node = Node<'vec4'>;

/** Per-object data keys (object.userData) read by the shared materials. */
export const FX_KEY = 'creatureFx';
export const GLOW_KEY = 'creatureGlow';
export const RUNE_SCALE_KEY = 'creatureRuneScale';
export const RUNE_ANGLE_KEY = 'creatureRuneAngle';

export const objectVec4 = (key: string): Vec4Node => userData(key, 'vec4') as unknown as Vec4Node;

export const THUNDER_GLOW = '#7f9bff';
export const THUNDER_CORE = '#eef2ff';

const vcol = (hex: string): Vec3Node => {
  const c = new Color(hex);
  return vec3(c.r, c.g, c.b);
};

// ---------------------------------------------------------------------------------------------
// Procedural texture: R broad fbm, G medium fbm, B fine grain, A Worley cell-edge distance.
// ---------------------------------------------------------------------------------------------

let noiseTex: DataTexture | null = null;

function lattice(period: number, seed: number): (x: number, y: number) => number {
  const vals = new Float32Array(period * period);
  let s = seed >>> 0;
  for (let i = 0; i < vals.length; i++) {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = Math.imul(s ^ (s >>> 15), s | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    vals[i] = ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }
  return (x, y) => {
    const xi = Math.floor(x);
    const yi = Math.floor(y);
    const f = (q: number) => q * q * (3 - 2 * q);
    const u = f(x - xi);
    const v = f(y - yi);
    const at = (i: number, j: number) => vals[(((j % period) + period) % period) * period + (((i % period) + period) % period)]!;
    const a = at(xi, yi);
    const b = at(xi + 1, yi);
    const c = at(xi, yi + 1);
    const d = at(xi + 1, yi + 1);
    return a + (b - a) * u + (c - a) * v + (a - b - c + d) * u * v;
  };
}

export function creatureNoiseTexture(): DataTexture {
  if (noiseTex) return noiseTex;
  const size = 256;
  const data = new Uint8Array(size * size * 4);
  const fbm = (base: number, octaves: number, seed: number) => {
    const layers = Array.from({ length: octaves }, (_, o) => lattice(base << o, seed + o * 101));
    return (x: number, y: number) => {
      let sum = 0;
      let amp = 0.5;
      let norm = 0;
      layers.forEach((l, o) => {
        const k = (base << o) / size;
        sum += l(x * k, y * k) * amp;
        norm += amp;
        amp *= 0.5;
      });
      return sum / norm;
    };
  };
  const r = fbm(4, 4, 11);
  const g = fbm(12, 3, 23);
  const b = fbm(48, 2, 37);
  const cells = 10;
  const pts = lattice(cells * 4, 59);
  const feature = (i: number, j: number): [number, number] => {
    const ci = ((i % cells) + cells) % cells;
    const cj = ((j % cells) + cells) % cells;
    return [pts(ci * 4 + 0.5, cj * 4 + 0.5), pts(ci * 4 + 2.5, cj * 4 + 1.5)];
  };
  const stretch = (v: number, k: number) => Math.min(1, Math.max(0, (v - 0.5) * k + 0.5));
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const cx = (x / size) * cells;
      const cy = (y / size) * cells;
      const ix = Math.floor(cx);
      const iy = Math.floor(cy);
      let f1 = 9;
      let f2 = 9;
      for (let j = -1; j <= 1; j++) {
        for (let i = -1; i <= 1; i++) {
          const [fx, fy] = feature(ix + i, iy + j);
          const d = Math.hypot(ix + i + fx - cx, iy + j + fy - cy);
          if (d < f1) {
            f2 = f1;
            f1 = d;
          } else if (d < f2) f2 = d;
        }
      }
      const o = (y * size + x) * 4;
      data[o] = Math.round(stretch(r(x, y), 2.0) * 255);
      data[o + 1] = Math.round(stretch(g(x, y), 2.0) * 255);
      data[o + 2] = Math.round(stretch(b(x, y), 1.8) * 255);
      data[o + 3] = Math.round(Math.min(1, (f2 - f1) * 1.6) * 255);
    }
  }
  const t = new DataTexture(data, size, size, RGBAFormat, UnsignedByteType);
  t.colorSpace = NoColorSpace;
  t.wrapS = RepeatWrapping;
  t.wrapT = RepeatWrapping;
  t.magFilter = LinearFilter;
  t.minFilter = LinearMipmapLinearFilter;
  t.generateMipmaps = true;
  t.needsUpdate = true;
  noiseTex = t;
  return t;
}

export const noiseAt = (uv: Vec2Node): Vec4Node => texture(creatureNoiseTexture(), uv) as unknown as Vec4Node;

/** Triplanar sample of the creature texture in bind-pose space (sticks to the skinned body). */
export function triplanar(p: Vec3Node, n: Vec3Node, scale: number, offset: FloatNode | number = 0): Vec4Node {
  const w = pow(abs(n), vec3(4, 4, 4));
  const ws = w.div(w.x.add(w.y).add(w.z).add(1e-4));
  const q = p.mul(scale).add(offset);
  return noiseAt(q.zy)
    .mul(ws.x)
    .add(noiseAt(q.xz).mul(ws.y))
    .add(noiseAt(q.xy).mul(ws.z));
}

/** Derivative bump (Mikkelsen): perturbs the view normal by a scalar height field. */
export function bumpedNormal(height: FloatNode, strength: number): Vec3Node {
  const dpdx = positionView.dFdx();
  const dpdy = positionView.dFdy();
  const dhdx = height.dFdx().mul(strength);
  const dhdy = height.dFdy().mul(strength);
  const n = normalView;
  const r1 = cross(dpdy, n);
  const r2 = cross(n, dpdx);
  const det = dot(dpdx, r1);
  const grad = sign(det).mul(r1.mul(dhdx).add(r2.mul(dhdy)));
  return abs(det).mul(n).sub(grad).normalize();
}

// ---------------------------------------------------------------------------------------------
// Body material
// ---------------------------------------------------------------------------------------------

export interface SurfaceInput {
  /** Bind-pose position / normal (model space, metres). */
  p: Vec3Node;
  n: Vec3Node;
  seed: FloatNode;
  fx: Vec4Node;
  glow: Vec4Node;
  color: Vec3Node;
  surf: Vec4Node;
}

export interface SurfaceOut {
  albedo: Vec3Node;
  roughness: FloatNode;
  metalness: FloatNode;
  emissive: Vec3Node;
  height: FloatNode | null;
}

export interface CreatureMaterialOptions {
  name: string;
  /** Colour of `surf.z` glow (eyes, weak points), HDR gain on top. */
  glowColor: string;
  glowGain: number;
  rimColor: string;
  rimGain: number;
  rimPower?: number;
  /** Glowing rim of the dissolve front. */
  emberColor: string;
  /** Body height (m): dissolve eats top-down over it. */
  height: number;
  /** Dissolve blob frequency (1/m). */
  dissolveScale: number;
  flatShading?: boolean;
  /** Bump strength for `SurfaceOut.height` (0 = off). */
  bump?: number;
  side?: Side;
  surface?: (i: SurfaceInput, base: SurfaceOut) => SurfaceOut;
}

/**
 * Shared PBR body material. Vertex `color` = albedo, `surf` = (roughness, metalness, glow mask, aux).
 * Per object it reads `userData.creatureFx` = (hit flash, dissolve, crack amount, seed) and
 * `userData.creatureGlow` = (glow gain, rim gain, -, -).
 */
export function createCreatureMaterial(o: CreatureMaterialOptions): MeshStandardNodeMaterial {
  const fx = objectVec4(FX_KEY);
  const glow = objectVec4(GLOW_KEY);
  const color = attribute<'vec3'>('color', 'vec3');
  const surf = attribute<'vec4'>('surf', 'vec4');
  const p = positionGeometry;
  const n = normalGeometry;
  const seed = fx.w;

  const base: SurfaceOut = {
    albedo: color,
    roughness: surf.x,
    metalness: surf.y,
    emissive: vcol(o.glowColor).mul(surf.z.mul(o.glowGain)),
    height: null,
  };
  const s = o.surface ? o.surface({ p, n, seed, fx, glow, color, surf }, base) : base;

  const erosionUv = vec2(p.x.add(p.y.mul(0.55)).add(seed.mul(7.3)), p.z.sub(p.y.mul(0.45))).mul(o.dissolveScale);
  const erosion = noiseAt(erosionUv).r.mul(0.7).add(noiseAt(erosionUv.mul(2.3)).g.mul(0.3));
  const fromTop = clamp(p.y.div(o.height), 0, 1);
  const keep = erosion.mul(0.7).add(float(1).sub(fromTop).mul(0.28)).add(0.02);
  const dissolve = fx.y;
  const edge = float(1).sub(smoothstep(0, 0.05, keep.sub(dissolve))).mul(step(0.001, dissolve));

  const flash = fx.x;
  const view = positionView.negate().normalize();
  const rim = pow(float(1).sub(clamp(dot(normalView, view), 0, 1)), float(o.rimPower ?? 3)).mul(glow.y).mul(o.rimGain);

  const m = new MeshStandardNodeMaterial();
  m.name = o.name;
  m.side = o.side ?? FrontSide;
  m.flatShading = o.flatShading ?? false;
  m.colorNode = mix(s.albedo, vec3(1, 0.97, 0.92), flash.mul(0.55));
  m.roughnessNode = s.roughness;
  m.metalnessNode = s.metalness;
  m.emissiveNode = s.emissive
    .mul(glow.x)
    .add(vcol(o.rimColor).mul(rim))
    .add(vec3(1, 0.95, 0.86).mul(flash.mul(1.4)))
    .add(vcol(o.emberColor).mul(edge.mul(2.5)));
  if (s.height && o.bump) m.normalNode = bumpedNormal(s.height, o.bump);
  m.maskNode = keep.greaterThan(dissolve);
  return m;
}

// ---------------------------------------------------------------------------------------------
// Effect mesh: contact shadow + three 雷印 rune billboards in one transparent draw.
// ---------------------------------------------------------------------------------------------

export interface CreatureFxOptions {
  name: string;
  shadowRadius: number;
  shadowAlpha: number;
  runeOrbit: number;
  runeHeight: number;
  /** Rune quad half-size (m). */
  runeSize: number;
}

/**
 * Shadow quad at y ≈ 0 plus three rune quads. Attribute `fxc` = (corner u, corner v, rune slot, isRune);
 * rune quads are expanded in view space by the vertex node.
 */
export function createFxGeometry(o: CreatureFxOptions): BufferGeometry {
  const pos: number[] = [];
  const fxc: number[] = [];
  const idx: number[] = [];
  const corners = [
    [-1, -1],
    [1, -1],
    [1, 1],
    [-1, 1],
  ] as const;
  const quad = (slot: number, isRune: number) => {
    const base = pos.length / 3;
    for (const [u, v] of corners) {
      if (isRune) pos.push(0, 0, 0);
      else pos.push(u * o.shadowRadius, 0.02, -v * o.shadowRadius);
      fxc.push(u, v, slot, isRune);
    }
    idx.push(base, base + 1, base + 2, base, base + 2, base + 3);
  };
  quad(0, 0);
  for (let i = 0; i < 3; i++) quad(i, 1);
  const g = new BufferGeometry();
  g.setAttribute('position', new BufferAttribute(new Float32Array(pos), 3));
  g.setAttribute('fxc', new BufferAttribute(new Float32Array(fxc), 4));
  g.setIndex(idx);
  const r = Math.max(o.shadowRadius, o.runeOrbit + o.runeSize * 1.5);
  g.boundingSphere = new Sphere(new Vector3(0, o.runeHeight * 0.5, 0), Math.hypot(r, o.runeHeight * 0.5 + o.runeSize));
  return g;
}

/**
 * Per object it reads `userData.creatureRuneScale` (x, y, z rune scales, w shadow alpha) and
 * `userData.creatureRuneAngle` (x, y, z orbit angles, w glow pulse).
 */
type EmissiveBasicMaterial = MeshBasicNodeMaterial & { emissiveNode: Node | null };

export function createFxMaterial(o: CreatureFxOptions): MeshBasicNodeMaterial {
  const fxc = attribute<'vec4'>('fxc', 'vec4');
  const scales = objectVec4(RUNE_SCALE_KEY);
  const angles = objectVec4(RUNE_ANGLE_KEY);
  const slot = fxc.z;
  const isRune = fxc.w;
  const pick = (v: Vec4Node): FloatNode => select(slot.lessThan(0.5), v.x, select(slot.lessThan(1.5), v.y, v.z));

  const s = pick(scales);
  const a = pick(angles);
  const bob = sin(time.mul(2.3).add(slot.mul(2.1))).mul(o.runeSize * 0.18);
  const center = vec3(cos(a).mul(o.runeOrbit), bob.add(o.runeHeight), sin(a).mul(o.runeOrbit));
  const local = mix(positionGeometry, center, isRune);
  const corner = fxc.xy.mul(s.mul(isRune).mul(o.runeSize));
  const viewPos = modelViewMatrix.mul(vec4(local, 1)).xyz.add(vec3(corner, 0));

  const m = new MeshBasicNodeMaterial() as EmissiveBasicMaterial;
  m.name = o.name;
  m.transparent = true;
  m.depthWrite = false;
  m.vertexNode = cameraProjectionMatrix.mul(vec4(viewPos, 1));

  const uv = fxc.xy;
  const d = length(uv);
  const shadowA = smoothstep(1.0, 0.25, d.add(noiseAt(uv.mul(0.3)).g.sub(0.5).mul(0.25))).mul(scales.w).mul(o.shadowAlpha);

  const glyph = noiseFreeGlyph(uv);
  const pulse = angles.w;
  const stroke = vcol(THUNDER_CORE).mul(float(1.1).add(pulse.mul(2.2)));
  const halo = vcol(THUNDER_GLOW).mul(glyph.b.mul(float(0.6).add(pulse.mul(1.6))));
  const runeEmissive = mix(halo, vec3(0, 0, 0), glyph.g).add(stroke.mul(glyph.r));
  const runeBase = mix(vcol(THUNDER_GLOW).mul(0.3), vcol('#141a33'), glyph.g);
  const runeA = max(max(glyph.r, glyph.g.mul(0.85)), glyph.b.mul(float(0.55).add(pulse.mul(0.35))));

  m.colorNode = mix(vec3(0.015, 0.016, 0.025), runeBase, isRune);
  m.emissiveNode = runeEmissive.mul(isRune);
  m.opacityNode = mix(shadowA, runeA.mul(smoothstep(0.05, 0.3, s)), isRune);
  return m;
}

const noiseFreeGlyph = (uv: Vec2Node): Vec4Node => texture(runeTexture(), uv.mul(0.5).add(0.5)) as unknown as Vec4Node;

let glyphTexture: DataTexture | null = null;

/**
 * 雷印 glyph: an open circle (圓相) around the thunder trigram ☳ (震: broken, broken, solid).
 * R stroke coverage, G dark outline (stroke dilated), B soft glow halo. Built once on the CPU.
 */
export function runeTexture(): DataTexture {
  if (glyphTexture) return glyphTexture;
  const size = 128;
  const data = new Uint8Array(size * size * 4);
  const px = 2 / size;
  const box = (x: number, y: number, cx: number, cy: number, hx: number, hy: number) => {
    const dx = Math.abs(x - cx) - hx;
    const dy = Math.abs(y - cy) - hy;
    return Math.hypot(Math.max(dx, 0), Math.max(dy, 0)) + Math.min(Math.max(dx, dy), 0) - 0.03;
  };
  for (let j = 0; j < size; j++) {
    for (let i = 0; i < size; i++) {
      const x = ((i + 0.5) / size) * 2 - 1;
      const y = ((j + 0.5) / size) * 2 - 1;
      const ang = Math.atan2(y, x);
      const fromGap = Math.abs(Math.atan2(Math.sin(ang - 0.95), Math.cos(ang - 0.95)));
      const taper = Math.min(1, Math.max(0, (fromGap - 0.32) / 0.9));
      const ringW = (0.035 + 0.05 * (0.5 + 0.5 * Math.sin(ang * 1.3 + 2.2))) * taper;
      let d = taper > 0 ? Math.abs(Math.hypot(x, y) - 0.72) - ringW : 1;
      const hy = 0.07;
      d = Math.min(d, box(x, y, 0, -0.3, 0.4, hy));
      d = Math.min(d, box(x, y, -0.235, 0.0, 0.165, hy), box(x, y, 0.235, 0.0, 0.165, hy));
      d = Math.min(d, box(x, y, -0.235, 0.3, 0.165, hy), box(x, y, 0.235, 0.3, 0.165, hy));
      const cover = (e: number) => Math.min(1, Math.max(0, 0.5 - e / (px * 1.5)));
      const r = Math.hypot(x, y);
      const fade = Math.min(1, Math.max(0, (1 - r) / 0.18));
      const o = (j * size + i) * 4;
      data[o] = Math.round(cover(d) * 255);
      data[o + 1] = Math.round(cover(d - 0.07) * (1 - cover(d)) * 255);
      data[o + 2] = Math.round(Math.exp(-Math.max(0, d) * 5) * fade * 255);
      data[o + 3] = 255;
    }
  }
  const t = new DataTexture(data, size, size, RGBAFormat, UnsignedByteType);
  t.colorSpace = NoColorSpace;
  t.magFilter = LinearFilter;
  t.minFilter = LinearMipmapLinearFilter;
  t.generateMipmaps = true;
  t.needsUpdate = true;
  glyphTexture = t;
  return t;
}
