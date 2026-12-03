// Toon (二次元) character materials: cel diffuse with tinted shadows, face light, rim, hair ring, stylized metal,
// inverted-hull outline and ACES pre-compensation. Owner: technical artist #5 (toon). Concepts: docs/tech/toon.md.
import {
  ACESFilmicToneMapping,
  BackSide,
  Color,
  DoubleSide,
  LightingModel,
  NodeMaterial,
  Vector4,
  type DirectionalLight,
  type LightingModelDirectInput,
  type LightingModelReflectedLight,
  type Node,
  type NodeBuilder,
  type Object3D,
  type Texture,
} from 'three/webgpu';
import {
  abs,
  acos,
  atan,
  attribute,
  cameraPosition,
  cameraProjectionMatrix,
  cameraViewMatrix,
  clamp,
  dot,
  emissive,
  faceDirection,
  float,
  fwidth,
  length,
  mat3,
  max,
  mix,
  modelViewMatrix,
  mrt,
  normalLocal,
  normalWorldGeometry,
  normalize,
  positionGeometry,
  positionLocal,
  positionWorld,
  screenSize,
  smoothstep,
  sqrt,
  step,
  texture,
  toneMappingExposure,
  uniform,
  uniformArray,
  uv,
  varying,
  vec2,
  vec3,
  vec4,
} from 'three/tsl';
import { FX_KEY, GLOW_KEY, THUNDER_GLOW, noiseAt, objectVec4 } from './character-material';
import { renderState, towardSun } from './context';
import { ACES_IN_INV, ACES_OUT_INV, ACES_SCALE, LUMA, RRT_MAX } from './toon-tone';

type FloatNode = Node<'float'>;
type Vec3Node = Node<'vec3'>;
type Vec4Node = Node<'vec4'>;

export const TOON_GROUP = {
  weapon: 0,
  skin: 1,
  face: 2,
  eye: 3,
  brow: 4,
  hair: 5,
  cloth: 6,
  leather: 7,
  metal: 8,
  jade: 9,
} as const;
export type ToonGroup = keyof typeof TOON_GROUP;

export interface GroupLook {
  /** N·L where the shadow begins, and half the width of the soft terminator. */
  edge: number;
  soft: number;
  rim: number;
  /** 0 = full cel shading, 1 = ignores the light direction (eyes, brows). */
  unlit: number;
  ring: number;
  metal: number;
  gloss: number;
  /** Saturated shade hue painted into the soft terminator (warm blush on skin). */
  bleed: number;
  /** Outline width scale when the asset has no COLOR_0. */
  outline: number;
  /** Shadow-side multiplier (sRGB hex) when the material has no `extras.shade`. */
  shade: string;
}

export const TOON_LOOK: Record<ToonGroup, GroupLook> = {
  weapon: { edge: 0.05, soft: 0.06, rim: 0.7, unlit: 0, ring: 0, metal: 0, gloss: 0.2, bleed: 0.2, outline: 0.8, shade: '#a6aac8' },
  skin: { edge: -0.02, soft: 0.07, rim: 0.75, unlit: 0, ring: 0, metal: 0, gloss: 0, bleed: 0.6, outline: 1, shade: '#efc6c0' },
  face: { edge: -0.12, soft: 0.11, rim: 0.35, unlit: 0.1, ring: 0, metal: 0, gloss: 0, bleed: 0.8, outline: 0.8, shade: '#f3d0ca' },
  eye: { edge: 0, soft: 0.2, rim: 0, unlit: 0.88, ring: 0, metal: 0, gloss: 0, bleed: 0, outline: 0, shade: '#e6e0ee' },
  brow: { edge: 0, soft: 0.2, rim: 0, unlit: 0.85, ring: 0, metal: 0, gloss: 0, bleed: 0, outline: 0, shade: '#d8d0e0' },
  hair: { edge: 0.02, soft: 0.06, rim: 1, unlit: 0, ring: 1, metal: 0, gloss: 0, bleed: 0.5, outline: 0.9, shade: '#9a9cc4' },
  cloth: { edge: 0.02, soft: 0.06, rim: 0.85, unlit: 0, ring: 0, metal: 0, gloss: 0, bleed: 0.3, outline: 1, shade: '#bebee0' },
  leather: { edge: 0.02, soft: 0.06, rim: 0.75, unlit: 0, ring: 0, metal: 0, gloss: 0.35, bleed: 0.3, outline: 1, shade: '#a7a2be' },
  metal: { edge: 0.08, soft: 0.05, rim: 1, unlit: 0, ring: 0, metal: 1, gloss: 0, bleed: 0, outline: 0.8, shade: '#9494b4' },
  jade: { edge: -0.15, soft: 0.16, rim: 0.6, unlit: 0.1, ring: 0, metal: 0, gloss: 1, bleed: 0.4, outline: 0.7, shade: '#bcd6dc' },
};

const groups = Object.keys(TOON_GROUP) as ToonGroup[];
const lookA = uniformArray(groups.map((g) => new Vector4(TOON_LOOK[g].edge, TOON_LOOK[g].soft, TOON_LOOK[g].rim, TOON_LOOK[g].unlit)), 'vec4');
const lookB = uniformArray(groups.map((g) => new Vector4(TOON_LOOK[g].ring, TOON_LOOK[g].metal, TOON_LOOK[g].gloss, TOON_LOOK[g].bleed)), 'vec4');

/** Live-tunable from the lookdev page; defaults and meaning in docs/tech/toon.md §7. */
export const TOON_KNOBS = {
  sunGain: uniform(0.9),
  ambientGain: uniform(1.15),
  ambientFlatten: uniform(0.75),
  keyToCamera: uniform(0.55),
  faceToCamera: uniform(1.25),
  shadowFloor: uniform(0.45),
  selfShadowDepth: uniform(0.6),
  rim: uniform(0.55),
  rimPixels: uniform(3),
  hairRing: uniform(0.35),
  ringHeight: uniform(0.42),
  terminatorTint: uniform(0.6),
  faceSdfSoft: uniform(0.015),
  faceSdfToCamera: uniform(2.5),
  toneKeep: uniform(1),
  toneLimit: uniform(0.78),
  outlinePixels: uniform(1.5),
  outlineMin: uniform(0.0011),
  outlineMax: uniform(0.012),
  outlineFadeFar: uniform(30),
  outlineDarken: uniform(0.42),
};

export function setGroupLook(group: ToonGroup, look: Partial<GroupLook>): void {
  Object.assign(TOON_LOOK[group], look);
  const l = TOON_LOOK[group];
  const i = TOON_GROUP[group];
  (lookA.array[i] as Vector4).set(l.edge, l.soft, l.rim, l.unlit);
  (lookB.array[i] as Vector4).set(l.ring, l.metal, l.gloss, l.bleed);
}

export const shadeTint = (group: ToonGroup, hint?: unknown): Color =>
  new Color(typeof hint === 'string' && /^#[0-9a-f]{6}$/i.test(hint) ? hint : TOON_LOOK[group].shade);

/**
 * Vertex attributes read by the toon materials:
 * `toon` = (group, texture slot or −1, alpha cutout 0/1, outline width scale), `shade` = shadow multiplier,
 * `color` = base tint, `glow` = (glow mask, 1 if gated by the sword glow).
 */
export const TOON_ATTRIBUTES = { toon: 4, shade: 3, color: 3, glow: 2 } as const;

export const MAX_TOON_TEXTURES = 6;

/** Per-object `userData` Vector4: head forward and head left in world space, (fwd.x, fwd.z, left.x, left.z). */
export const HEAD_KEY = 'toonHead';

/** Face shadow threshold map (asset contract: docs/tech/toon.md §3); `axisU` = the face's symmetry axis in UV. */
export interface FaceSdf {
  map: Texture;
  axisU: number;
}

const LIGHT_SCALE = 1 / Math.PI;

const toon = attribute<'vec4'>('toon', 'vec4');
const group = toon.x;
const groupIs = (g: number): FloatNode => float(1).sub(step(0.5, abs(group.sub(g))));
const toWorld = (v: Vec3Node): Vec3Node => vec4(v, 0).mul(cameraViewMatrix).xyz;

function baseColor(maps: readonly Texture[]): { rgb: Vec3Node; alpha: FloatNode } {
  const slot = toon.y;
  let rgb: Vec3Node = vec3(1, 1, 1);
  let alpha: FloatNode = float(1);
  maps.forEach((map, i) => {
    const s = texture(map, uv());
    const k = float(1).sub(step(0.5, abs(slot.sub(i))));
    rgb = mix(rgb, s.rgb, k);
    alpha = mix(alpha, s.a, k);
  });
  return { rgb: rgb.mul(attribute<'vec3'>('color', 'vec3')), alpha };
}

function dissolve(): { visible: Node<'bool'>; ember: FloatNode } {
  const fx = objectVec4(FX_KEY);
  const p = positionGeometry;
  const erosionUv = vec2(p.x.add(p.y.mul(0.55)).add(fx.w.mul(7.3)), p.z.sub(p.y.mul(0.45))).mul(2);
  const erosion = noiseAt(erosionUv).r.mul(0.7).add(noiseAt(erosionUv.mul(2.3)).g.mul(0.3));
  const keep = erosion.mul(0.7).add(float(1).sub(clamp(p.y.div(1.85), 0, 1)).mul(0.28)).add(0.02);
  const ember = float(1).sub(smoothstep(0, 0.05, keep.sub(fx.y))).mul(step(0.001, fx.y));
  return { visible: keep.greaterThan(fx.y), ember };
}

const rrt = (v: Vec3Node | FloatNode) => v.mul(v.add(0.0245786)).sub(0.000090537).div(v.mul(v.mul(0.983729).add(0.432951)).add(0.238081));

function rrtInverse(y: Vec3Node): Vec3Node {
  const t = clamp(y, vec3(0), vec3(RRT_MAX));
  const a = t.mul(0.983729).sub(1);
  const b = t.mul(0.432951).sub(0.0245786);
  const c = t.mul(0.238081).add(0.000090537);
  return b.negate().sub(sqrt(b.mul(b).sub(a.mul(c).mul(4)))).div(a.mul(2));
}

/** Scene-linear radiance whose ACES output equals the hue-keeping target; see toon-tone.ts. */
function acesCompensate(radiance: Vec3Node): Vec3Node {
  const exposure = (toneMappingExposure as unknown as FloatNode).mul(ACES_SCALE);
  const y = dot(radiance, vec3(...LUMA)).max(1e-4);
  const yd = rrt(y.mul(exposure));
  const d = radiance.mul(yd.div(y));
  const peak = max(d.x, max(d.y, d.z));
  const keep = clamp(TOON_KNOBS.toneLimit.sub(yd).div(peak.sub(yd).max(1e-4)), 0, 1);
  const target = mix(vec3(yd), d, keep);
  const v = rrtInverse(mat3(...ACES_OUT_INV).mul(target));
  const encoded = mat3(...ACES_IN_INV).mul(v).max(vec3(0)).div(exposure);
  return mix(radiance, encoded, TOON_KNOBS.toneKeep);
}

export interface SunSample {
  color: Vec3Node;
  dir: Vec3Node;
  vis: FloatNode;
}

interface LightNodeInternals {
  light: DirectionalLight;
  baseColorNode: Vec3Node | null;
  shadowNode: FloatNode | null;
}

export type Shading = (sun: SunSample | null, irradiance: Vec3Node) => Vec3Node;

export class ToonLightingModel extends LightingModel {
  private sun: SunSample | null = null;

  constructor(
    private readonly shading: Shading,
    private readonly albedo: Vec3Node,
  ) {
    super();
  }

  override direct(input: LightingModelDirectInput, builder: NodeBuilder): void {
    const node = input.lightNode as unknown as LightNodeInternals;
    const dir = input.lightDirection as Vec3Node;
    const color = input.lightColor as Vec3Node;
    if (node.light.isDirectionalLight && !this.sun) {
      const object = (builder as unknown as { object: Object3D }).object;
      const shadowsOn = (builder as unknown as { renderer: { shadowMap: { enabled: boolean } } }).renderer.shadowMap.enabled;
      const receives = shadowsOn && object.receiveShadow && node.light.castShadow && node.shadowNode;
      this.sun = { color: node.baseColorNode ?? color, dir, vis: receives ? node.shadowNode! : float(1) };
      return;
    }
    const n = normalWorldGeometry.mul(faceDirection);
    const lambert = dot(n, toWorld(dir)).mul(0.5).add(0.5).clamp(0, 1);
    (input.reflectedLight.directDiffuse as Vec3Node).addAssign(this.albedo.mul(color).mul(lambert.mul(LIGHT_SCALE)));
  }

  override indirect(builder: NodeBuilder): void {
    const ctx = builder.context as { irradiance: Vec3Node; reflectedLight: LightingModelReflectedLight };
    (ctx.reflectedLight.indirectDiffuse as Vec3Node).addAssign(this.shading(this.sun, ctx.irradiance));
  }
}

const towardCameraFlat = (): Vec3Node => {
  const d = cameraPosition.sub(positionWorld);
  const h = vec3(d.x, 0, d.z);
  return h.div(length(h).max(1e-3));
};

export const flatAmbientNormal = (): Vec3Node => {
  const up = cameraViewMatrix.mul(vec4(0, 1, 0, 0)).xyz;
  const n = normalWorldGeometry.mul(faceDirection);
  return normalize(mix(cameraViewMatrix.mul(vec4(n, 0)).xyz, up, TOON_KNOBS.ambientFlatten));
};

/** Shadow lookup offset toward the sun: environment shadows land on the character, its own limbs do not. */
export const toonShadowPosition = (): Vec3Node => positionWorld.add(towardSun.mul(TOON_KNOBS.selfShadowDepth));

/**
 * Per-surface look fed to `surfaceShading`. `a` = (edge, soft, rim, unlit), `b` = (ring, metal, gloss, bleed),
 * `shade` = shadow-side multiplier (linear), `keyToCamera` = how far the key light bends toward the camera.
 * `cel` optionally replaces the N·L terminator (lit amount 0–1 before cast shadows), e.g. the face SDF.
 */
export interface ToonLook {
  a: Vec4Node;
  b: Vec4Node;
  shade: Vec3Node;
  keyToCamera: FloatNode;
  cel?: (key: Vec3Node, ndl: FloatNode) => FloatNode;
}

/**
 * Lit amount of the face from its SDF threshold map: φ = horizontal angle of the key light from head forward,
 * lit where φ/π ≤ map value; light from the right samples the mirrored texel.
 */
function faceSdfCel(sdf: FaceSdf, key: Vec3Node): FloatNode {
  const head = objectVec4(HEAD_KEY);
  const flat = vec2(key.x, key.z);
  const reach = length(flat);
  const dir = flat.div(reach.max(1e-4));
  const phi = acos(dot(dir, head.xy).clamp(-1, 1)).div(Math.PI);
  const fromRight = step(dot(dir, head.zw), 0);
  const mirrored = vec2(float(2 * sdf.axisU).sub(uv().x), uv().y);
  const threshold = texture(sdf.map, mix(uv(), mirrored, fromRight)).r;
  const lit = smoothstep(phi.sub(TOON_KNOBS.faceSdfSoft), phi.add(TOON_KNOBS.faceSdfSoft), threshold);
  return mix(float(1), lit, smoothstep(0.05, 0.2, reach));
}

/** Look of the hero's per-vertex groups (`toon` / `shade` attributes, `TOON_LOOK` uniforms). */
export function groupLook(faceSdf?: FaceSdf): ToonLook {
  const gi = group.add(0.5).toInt();
  const isFace = groupIs(TOON_GROUP.face);
  const a = lookA.element(gi) as unknown as Vec4Node;
  return {
    a,
    b: lookB.element(gi) as unknown as Vec4Node,
    shade: attribute<'vec3'>('shade', 'vec3'),
    keyToCamera: mix(TOON_KNOBS.keyToCamera, faceSdf ? TOON_KNOBS.faceSdfToCamera : TOON_KNOBS.faceToCamera, isFace),
    cel: faceSdf
      ? (key, ndl) => mix(smoothstep(a.x.sub(a.y), a.x.add(a.y), ndl), faceSdfCel(faceSdf, key), isFace)
      : undefined,
  };
}

/**
 * Post MRT entry for toon surfaces: `emissive.a = 0` opts the pixel out of GTAO (post.ts). Only with post on:
 * without the post MRT a material MRT replaces the whole fragment output and nothing is drawn.
 */
export const toonMRT = (glow: Vec3Node): ReturnType<typeof mrt> | null => (renderState.postMRT ? mrt({ emissive: vec4(glow, 0) }) : null);

export abstract class ToonNodeMaterial extends NodeMaterial {
  declare emissiveNode: Node | null;

  protected abstract shading(): { model: LightingModel };

  constructor() {
    super();
    this.lights = true;
    this.colorNode = vec3(1, 1, 1);
    this.mrtNode = toonMRT(emissive);
  }

  override setupLightingModel(): LightingModel {
    return this.shading().model;
  }

  override setupLighting(builder: NodeBuilder): Node {
    const glow = this.emissiveNode;
    this.emissiveNode = null;
    const lit = super.setupLighting(builder) as Vec3Node;
    this.emissiveNode = glow;
    const aces = (builder as unknown as { renderer: { toneMapping: number } }).renderer.toneMapping === ACESFilmicToneMapping;
    let out = aces ? acesCompensate(lit) : lit;
    if (glow) {
      emissive.assign(glow);
      out = out.add(emissive);
    }
    return out;
  }
}

class ToonSurfaceMaterial extends ToonNodeMaterial {
  private readonly base: { rgb: Vec3Node; alpha: FloatNode };

  constructor(
    maps: readonly Texture[],
    private readonly faceSdf?: FaceSdf,
  ) {
    super();
    this.name = 'toon-character';
    this.side = DoubleSide;
    const base = baseColor(maps);
    this.base = base;
    const fade = dissolve();
    const fx = objectVec4(FX_KEY);
    const glow = objectVec4(GLOW_KEY);
    const glowAttr = attribute<'vec2'>('glow', 'vec2');
    this.normalNode = flatAmbientNormal();
    this.receivedShadowPositionNode = toonShadowPosition();
    this.maskNode = fade.visible.and(toon.z.lessThan(0.5).or(base.alpha.greaterThan(0.5)));
    const swordGlow = glowAttr.x.mul(mix(float(1), glow.z, glowAttr.y)).mul(1.6).mul(glow.x);
    this.emissiveNode = vec3(...new Color(THUNDER_GLOW).toArray())
      .mul(swordGlow)
      .add(vec3(1, 0.95, 0.86).mul(fx.x.mul(1.4)))
      .add(vec3(...new Color(THUNDER_GLOW).toArray()).mul(fade.ember.mul(2.5)));
  }

  protected override shading(): { model: LightingModel } {
    const base = this.base.rgb;
    const look = groupLook(this.faceSdf);
    return { model: new ToonLightingModel((sun, irradiance) => surfaceShading(base, sun, irradiance, look), base) };
  }
}

export function surfaceShading(base: Vec3Node, sun: SunSample | null, irradiance: Vec3Node, look: ToonLook = groupLook()): Vec3Node {
  const fx = objectVec4(FX_KEY);
  const rimGain = objectVec4(GLOW_KEY).y;
  const { a, b, shade } = look;
  const ambientE = irradiance.mul(TOON_KNOBS.ambientGain).mul(LIGHT_SCALE);
  if (!sun) return base.mul(ambientE);

  const n = normalWorldGeometry.mul(faceDirection);
  const v = normalize(cameraPosition.sub(positionWorld));
  const sunE = sun.color.mul(TOON_KNOBS.sunGain).mul(LIGHT_SCALE);
  const l = toWorld(sun.dir);
  const h = towardCameraFlat();
  const key = normalize(l.add(h.mul(look.keyToCamera)));
  const ndl = dot(n, key);
  const cel = look.cel ? look.cel(key, ndl) : smoothstep(a.x.sub(a.y), a.x.add(a.y), ndl);
  const lit = cel.mul(smoothstep(0.2, 0.8, sun.vis));
  const level = sunE.mul(mix(TOON_KNOBS.shadowFloor, float(1), sun.vis)).add(ambientE);
  const shadeHue = shade.div(max(shade.x, max(shade.y, shade.z)).max(1e-3));
  const terminator = lit.mul(float(1).sub(lit)).mul(4).mul(b.w).mul(TOON_KNOBS.terminatorTint);
  const tone = mix(mix(shade, vec3(1), lit).mul(mix(vec3(1), shadeHue, terminator)), vec3(1), a.w);

  const nv = cameraViewMatrix.mul(vec4(n, 0)).xyz;
  const sheen = smoothstep(-0.45, 0.55, nv.y).mul(0.75).add(0.35).add(smoothstep(0.3, 0.42, nv.y).sub(smoothstep(0.5, 0.62, nv.y)).mul(0.55));
  const metalTone = mix(float(1), sheen, b.y);

  const half = normalize(key.add(v));
  const ndh = dot(n, half);
  const hot = smoothstep(0.93, 0.955, ndh).mul(b.y.mul(1.4).add(b.z.mul(0.5)));
  const soft = smoothstep(0.7, 0.95, ndh).mul(b.z.mul(0.12));
  const p = positionGeometry;
  const teeth = noiseAt(vec2(atan(p.x, p.z).mul(2.4), p.y.mul(0.05))).g.sub(0.5).mul(0.1);
  const ringY = nv.y.sub(TOON_KNOBS.ringHeight);
  const ring = smoothstep(-0.075, -0.055, ringY.add(teeth))
    .mul(float(1).sub(smoothstep(0.03, 0.05, ringY)))
    .mul(smoothstep(0.1, 0.45, nv.z))
    .mul(b.x)
    .mul(TOON_KNOBS.hairRing);
  const shine = mix(base, vec3(1), 0.45)
    .mul(hot.add(soft))
    .add(mix(base, vec3(0.42, 0.58, 1), 0.62).mul(ring))
    .mul(sunE)
    .mul(lit.mul(0.7).add(0.3));

  const ndv = dot(n, v).clamp(0, 1);
  const toSilhouette = ndv.div(fwidth(ndv).max(1e-4));
  const rimWidth = TOON_KNOBS.rimPixels.mul(screenSize.y).div(1080);
  const rimSide = dot(n, key).mul(0.5).add(0.5).mul(0.7).add(n.y.clamp(0, 1).mul(0.3));
  const rimMask = float(1).sub(smoothstep(rimWidth.mul(0.5), rimWidth, toSilhouette)).mul(rimSide).mul(a.z).mul(rimGain);
  const rimHue = base.div(max(base.x, max(base.y, base.z)).max(0.06));
  const rim = mix(rimHue, vec3(1), 0.3).mul(sunE.mul(0.75).add(ambientE.mul(1.5))).mul(rimMask.mul(TOON_KNOBS.rim));

  const color = base.mul(tone).mul(level).mul(metalTone).add(shine).add(rim);
  return mix(color, vec3(1, 0.97, 0.92).mul(level), fx.x.mul(0.55));
}

/**
 * Inverted-hull extrusion along `normalLocal` (after skinning): about `outlinePixels` 1080p pixels wide, clamped
 * to [outlineMin, outlineMax] metres, faded out toward `outlineFadeFar`. `scale` = per-vertex width (0 = none);
 * `shown` is the faded width as a varying, for discarding hidden fragments.
 */
export function outlineExtrusion(scale: FloatNode): { position: Vec3Node; shown: FloatNode } {
  const viewZ = modelViewMatrix.mul(vec4(positionLocal, 1)).z.negate().max(0.05);
  const focal = (cameraProjectionMatrix as unknown as { element(i: number): Vec4Node }).element(1).y;
  const pixel = viewZ.mul(2).div(focal.mul(1080));
  const fadeFar = float(1).sub(smoothstep(TOON_KNOBS.outlineFadeFar.mul(0.8), TOON_KNOBS.outlineFadeFar, viewZ));
  const faded = scale.mul(fadeFar);
  const width = clamp(pixel.mul(TOON_KNOBS.outlinePixels), TOON_KNOBS.outlineMin, TOON_KNOBS.outlineMax).mul(faded);
  return { position: positionLocal.add(normalLocal.mul(width)), shown: varying(faded, 'vToonOutline') };
}

/** Outline colour `line` lit flat by the sun and sky (no terminator). */
export function outlineShading(line: Vec3Node): Shading {
  return (sun, irradiance) => {
    const ambientE = irradiance.mul(TOON_KNOBS.ambientGain).mul(LIGHT_SCALE);
    return line.mul(sun ? sun.color.mul(TOON_KNOBS.sunGain).mul(LIGHT_SCALE).add(ambientE) : ambientE);
  };
}

/** Outline colour from a base colour: darkened and slightly saturated, never black. */
export const outlineColor = (base: Vec3Node): Vec3Node => max(base.mul(base).mul(TOON_KNOBS.outlineDarken), base.mul(0.06));

class ToonOutlineMaterial extends ToonNodeMaterial {
  private readonly line: Vec3Node;

  constructor(maps: readonly Texture[]) {
    super();
    this.name = 'toon-outline';
    this.side = BackSide;
    this.mrtNode = toonMRT(vec3(0, 0, 0));
    const extrusion = outlineExtrusion(toon.w);
    this.positionNode = extrusion.position;
    const shown = extrusion.shown;
    const base = baseColor(maps);
    this.line = outlineColor(base.rgb);
    this.normalNode = cameraViewMatrix.mul(vec4(0, 1, 0, 0)).xyz;
    this.maskNode = dissolve().visible.and(shown.greaterThan(0.02)).and(toon.z.lessThan(0.5).or(base.alpha.greaterThan(0.5)));
  }

  protected override shading(): { model: LightingModel } {
    return { model: new ToonLightingModel(outlineShading(this.line), this.line) };
  }
}

export function createToonMaterial(maps: readonly Texture[], faceSdf?: FaceSdf): NodeMaterial {
  const count = maps.length + (faceSdf ? 1 : 0);
  if (count > MAX_TOON_TEXTURES) throw new Error(`toon: ${count} textures, at most ${MAX_TOON_TEXTURES}`);
  return new ToonSurfaceMaterial(maps, faceSdf);
}

export function createToonOutlineMaterial(maps: readonly Texture[]): NodeMaterial {
  return new ToonOutlineMaterial(maps);
}
