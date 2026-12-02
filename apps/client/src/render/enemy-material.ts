// Enemy materials: the shared ink body (hit flash, dissolve, cracks, glowing eyes) and the shared
// transparent effect mesh (contact shadow / ink pool + 雷印 rune billboards).
// Owner: technical artist #2 (enemies). Concepts: docs/tech/enemies.md.
import {
  BufferAttribute,
  BufferGeometry,
  DataTexture,
  LinearFilter,
  LinearMipmapLinearFilter,
  MeshBasicNodeMaterial,
  NoColorSpace,
  RGBAFormat,
  Sphere,
  UnsignedByteType,
  Vector3,
  type Node,
} from 'three/webgpu';
import {
  abs,
  attribute,
  cameraPosition,
  cameraProjectionMatrix,
  clamp,
  cos,
  dot,
  float,
  length,
  max,
  mix,
  modelViewMatrix,
  normalGeometry,
  normalWorld,
  positionGeometry,
  positionWorld,
  pow,
  select,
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
import { applyTransparentMRT, colorUniform, createInkMaterial, noiseAt, type InkMaterial } from './materials';
import { inkColors, paperColor, pigmentColor, type PigmentName } from './palette';
import { towardSun } from './context';

type FloatNode = Node<'float'>;
type Vec2Node = Node<'vec2'>;
type Vec3Node = Node<'vec3'>;
type Vec4Node = Node<'vec4'>;

/** Per-object data keys (object.userData) read by the shared materials. */
export const FX_KEY = 'enemyFx';
export const RUNE_SCALE_KEY = 'enemyRuneScale';
export const RUNE_ANGLE_KEY = 'enemyRuneAngle';

const objectVec4 = (key: string): Vec4Node => userData(key, 'vec4') as unknown as Vec4Node;

export interface EnemyBodyOptions {
  name: string;
  shade: number;
  rim: number;
  outline: number;
  pigment: PigmentName;
  softness?: number;
  wetEdge?: number;
  flatShading?: boolean;
  /** Body height (m) — dissolve runs top-down over it. */
  height: number;
  /** Anchored surface texture in ink-value units, from the bind-pose position and per-instance seed. */
  surface: (p: Vec3Node, seed: FloatNode) => FloatNode;
  /** Wet-ink specular sheen strength (ink-value units). */
  gloss?: number;
  /** Crack lines revealed by `enemyFx.z` (stone). */
  cracks?: boolean;
  dissolveScale: number;
}

/** Ridge lines of the medium noise channel: 1 on the line, 0 away from it. */
function ridge(uv: Vec2Node, width: FloatNode): FloatNode {
  const n = noiseAt(uv, 'g');
  return float(1).sub(smoothstep(float(0), width, abs(n.sub(0.5))));
}

function crackLines(p: Vec3Node, seed: FloatNode, amount: FloatNode): FloatNode {
  const nrm = abs(normalGeometry);
  const side = smoothstep(0.35, 0.65, nrm.x.div(nrm.x.add(nrm.z).add(1e-3)));
  const uvA = vec2(p.z.add(seed.mul(7)), p.y.mul(0.9).add(p.x.mul(0.3)));
  const uvB = vec2(p.x.add(seed.mul(5)), p.y.mul(0.9).add(p.z.mul(0.3)));
  const uv = mix(uvB, uvA, side).mul(0.42);
  const width = float(0.018).add(amount.mul(0.03));
  const lines = max(ridge(uv, width), ridge(uv.mul(1.9).add(3.1), width.mul(0.7)).mul(0.8));
  const region = noiseAt(uv.mul(0.35).add(seed), 'r');
  const reveal = smoothstep(amount.mul(1.25).sub(0.05), amount.mul(1.25).sub(0.22), region);
  return lines.mul(reveal).mul(step(0.001, amount));
}

/**
 * Shared ink body material. Per object it reads `userData.enemyFx` (vec4):
 * x hit flash (0..1 → paper), y dissolve (0..1), z crack amount (0..1), w seed (0..1).
 * Vertex `ink.z` marks glowing paper-white features (eyes, teeth).
 */
export function createEnemyBodyMaterial(o: EnemyBodyOptions): InkMaterial {
  const fx = objectVec4(FX_KEY);
  const ink = attribute<'vec3'>('ink', 'vec3');
  const p = positionGeometry;
  const seed = fx.w;

  let offset: FloatNode = o.surface(p, seed).add(ink.z.mul(0.9));
  if (o.gloss) {
    const view = cameraPosition.sub(positionWorld).normalize();
    const half = view.add(towardSun).normalize();
    const spec = pow(max(dot(normalWorld, half), 0), float(18));
    offset = offset.add(spec.mul(o.gloss));
  }
  if (o.cracks) offset = offset.sub(crackLines(p, seed, fx.z).mul(0.95));

  const dissolve = fx.y;
  const erosionUv = vec2(p.x.add(p.y.mul(0.6)).add(seed.mul(9)), p.z.sub(p.y.mul(0.6))).mul(o.dissolveScale);
  const erosion = noiseAt(erosionUv, 'r').mul(0.75).add(noiseAt(erosionUv.mul(1.7), 'g').mul(0.25));
  const fromTop = clamp(p.y.div(o.height), 0, 1);
  const keep = erosion.mul(0.72).add(float(1).sub(fromTop).mul(0.26)).add(0.02);
  const edge = float(1).sub(smoothstep(0, 0.14, keep.sub(dissolve))).mul(step(0.001, dissolve));

  const material = createInkMaterial({
    name: o.name,
    vertexInk: true,
    shade: o.shade,
    brush: 0,
    rim: o.rim,
    softness: o.softness ?? 0.1,
    wetEdge: o.wetEdge ?? 0.14,
    pigment: o.pigment,
    outline: o.outline,
    flatShading: o.flatShading ?? false,
    toneOffset: offset,
    fadeToPaper: max(fx.x, edge.mul(0.65)),
  });
  material.maskNode = keep.greaterThan(dissolve);
  return material;
}

// ---------------------------------------------------------------------------------------------
// Effect mesh: contact shadow (or ink pool) + three rune billboards in one transparent draw.
// ---------------------------------------------------------------------------------------------

export interface EnemyFxOptions {
  name: string;
  shadowRadius: number;
  /** Ink pool look (hard ragged edge + splatter) instead of a soft wash. */
  pool: boolean;
  runeOrbit: number;
  runeHeight: number;
  runeSize: number;
}

/**
 * Shadow quad at y ≈ 0 plus three rune quads. Attribute `fxc` = (corner u, corner v, rune slot, isRune);
 * rune quads are expanded in view space by the vertex node.
 */
export function createEnemyFxGeometry(o: EnemyFxOptions): BufferGeometry {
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
      else pos.push(u * o.shadowRadius, 0.025, -v * o.shadowRadius);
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
 * Per object it reads `userData.enemyRuneScale` (x, y, z rune scales, w shadow alpha) and
 * `userData.enemyRuneAngle` (x, y, z orbit angles, w glow pulse).
 */
export function createEnemyFxMaterial(o: EnemyFxOptions): MeshBasicNodeMaterial {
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

  const material = new MeshBasicNodeMaterial();
  material.name = o.name;
  material.transparent = true;
  material.depthWrite = false;
  material.vertexNode = cameraProjectionMatrix.mul(vec4(viewPos, 1));

  const uv = fxc.xy;
  const d = length(uv);
  const wash = noiseAt(uv.mul(0.55).add(0.3), 'g').sub(0.5);
  let shadowA: FloatNode;
  if (o.pool) {
    const blot = d.add(noiseAt(uv.mul(0.42).add(0.2), 'r').sub(0.5).mul(0.55)).add(wash.mul(0.18));
    const ring = smoothstep(0.5, 0.62, d).mul(smoothstep(1.0, 0.85, d));
    const drops = smoothstep(0.7, 0.74, noiseAt(uv.mul(0.33).add(1.7), 'g')).mul(ring);
    shadowA = max(smoothstep(0.66, 0.6, blot), drops).mul(0.88);
  } else {
    shadowA = smoothstep(1.0, 0.3, d.add(wash.mul(0.4))).mul(0.6);
  }
  shadowA = shadowA.mul(scales.w);

  const glyph = texture(runeTexture(), uv.mul(0.5).add(0.5));
  const gamboge = colorUniform(pigmentColor('gamboge'));
  const hot = mix(gamboge, colorUniform(paperColor), 0.42);
  const stroke = mix(gamboge, hot, clamp(angles.w.add(0.25), 0, 1));
  let runeCol: Vec3Node = gamboge;
  runeCol = mix(runeCol, colorUniform(inkColors[0]!), glyph.g);
  runeCol = mix(runeCol, stroke, glyph.r);
  const runeA = max(max(glyph.r, glyph.g.mul(0.9)), glyph.b.mul(float(0.38).add(angles.w.mul(0.4))));

  material.colorNode = mix(colorUniform(inkColors[1]!), runeCol, isRune);
  material.opacityNode = mix(shadowA, runeA.mul(smoothstep(0.05, 0.3, s)), isRune);
  applyTransparentMRT(material);
  return material;
}

let glyphTexture: DataTexture | null = null;

/**
 * 雷印 glyph: an open brush circle (圓相) around the thunder trigram ☳ (震: broken, broken, solid).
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
      const gapCentre = 0.95;
      const fromGap = Math.abs(Math.atan2(Math.sin(ang - gapCentre), Math.cos(ang - gapCentre)));
      const taper = Math.min(1, Math.max(0, (fromGap - 0.32) / 0.9));
      const ringW = (0.035 + 0.05 * (0.5 + 0.5 * Math.sin(ang * 1.3 + 2.2))) * taper;
      let d = taper > 0 ? Math.abs(Math.hypot(x, y) - 0.72) - ringW : 1;
      const hy = 0.07;
      d = Math.min(d, box(x, y, 0, -0.3, 0.4, hy));
      d = Math.min(d, box(x, y, -0.235, 0.0, 0.165, hy), box(x, y, 0.235, 0.0, 0.165, hy));
      d = Math.min(d, box(x, y, -0.235, 0.3, 0.165, hy), box(x, y, 0.235, 0.3, 0.165, hy));
      const cover = (e: number) => Math.min(1, Math.max(0, 0.5 - e / (px * 1.5)));
      const o = (j * size + i) * 4;
      data[o] = Math.round(cover(d) * 255);
      data[o + 1] = Math.round(cover(d - 0.085) * 255);
      const r = Math.hypot(x, y);
      const fade = Math.min(1, Math.max(0, (1 - r) / 0.18));
      data[o + 2] = Math.round(Math.exp(-Math.max(0, d) * 5.5) * fade * 255);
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
