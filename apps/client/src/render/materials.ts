// Ink-wash materials (TSL NodeMaterials — run on both the WebGPU and the WebGL2 backend).
// Owner: technical artist (render team).
//
// Every surface is shaded as a scalar "ink value" v (0 焦墨 … 1 paper, see palette.ts):
//   1. half-Lambert + sky term from a single painter's light (context.sunDirection)
//   2. v = tone - shade * (1 - lit)            tone = lit-side value, shade = how far shadows drop
//   3. + brush noise (world-space, optional streaks for 皴 texture strokes)
//   4. - rim (fresnel) so silhouettes darken like a contour line even without post-processing
//   5. quantised to the six palette stops with soft, slightly darkened wet edges (墨分五色)
//   6. optional pigment accent washed over the ink (朱砂, 石青 …)
// Fog (fade to paper) is applied afterwards by scene.fogNode (atmosphere.ts).
import {
  Color,
  DoubleSide,
  FrontSide,
  MeshBasicNodeMaterial,
  Vector3,
  type Node,
  type Side,
  type UniformNode,
} from 'three/webgpu';
import {
  abs,
  attribute,
  cameraPosition,
  clamp,
  packNormalToRGB,
  dot,
  float,
  floor,
  fract,
  fwidth,
  max,
  mix,
  mrt,
  normalView,
  normalWorld,
  positionWorld,
  smoothstep,
  texture,
  uniform,
  vec2,
  vec3,
  vec4,
} from 'three/tsl';
import { PIGMENT_HEX, type PigmentName } from './palette';
import { inkRampTexture, noiseTexture, paperTexture } from './textures';
import { renderState, sunDirection } from './context';

type FloatNode = Node<'float'>;
type Vec2Node = Node<'vec2'>;
type Vec3Node = Node<'vec3'>;

// ---------------------------------------------------------------------------------------------
// TSL building blocks (shared with the ground / scenery shaders)
// ---------------------------------------------------------------------------------------------

/** Ink value (0..1) -> palette colour (linear). Values between stops blend the two neighbours. */
export function inkRamp(v: FloatNode): Vec3Node {
  const u = clamp(v, 0, 1).mul(5).add(0.5).div(6);
  return texture(inkRampTexture(), vec2(u, 0.5)).rgb;
}

/**
 * Snap a continuous ink value to the six stops (墨分五色). `softness` is the half-width of the
 * transition in step units (0 = hard posterisation, 0.5 = no quantisation). Returns the snapped
 * value and a wet-edge mask that peaks on tone boundaries.
 */
export function quantizeInk(v: FloatNode, softness = 0.1): { q: FloatNode; edge: FloatNode } {
  const x = clamp(v, 0, 1).mul(5);
  const i = floor(x);
  const f = fract(x);
  const w = max(float(softness), fwidth(x).mul(0.75));
  const s = smoothstep(float(0.5).sub(w), float(0.5).add(w), f);
  const q = i.add(s).div(5);
  const edge = float(1).sub(smoothstep(float(0), w.mul(1.6), abs(f.sub(0.5))));
  return { q, edge };
}

/** Sample one channel of the tileable noise texture (0..1, centred on 0.5). */
export function noiseAt(uv: Vec2Node, channel: 'r' | 'g' | 'b' | 'a'): FloatNode {
  return texture(noiseTexture(), uv)[channel];
}

/** Sample the paper texture (grain r, fibres g, mottle b, cloud a). */
export function paperAt(uv: Vec2Node): Node<'vec4'> {
  return texture(paperTexture(), uv);
}

/** World-space brush noise. `streak` projects so strokes run vertically (rock / bark 皴法). */
export function brushNoise(
  scale: number,
  streak: boolean,
  normal: Vec3Node = normalWorld,
  channel: 'r' | 'g' | 'b' = 'g',
): FloatNode {
  const p = positionWorld;
  const round = noiseAt(vec2(p.x.add(p.y.mul(0.37)), p.z.sub(p.y.mul(0.61))).mul(scale), channel);
  if (!streak) return round;
  // Steep faces get vertical 皴 streaks, tops get round wash texture.
  const streaks = noiseAt(vec2(p.x.mul(0.8).add(p.z.mul(0.6)), p.y.mul(0.22).add(p.z.mul(0.13))).mul(scale), 'a');
  return mix(streaks, round, smoothstep(0.55, 0.85, abs(normal.y)));
}

/** Pigment wash over an ink colour: darker ink -> darker pigment, light ink -> clean pigment. */
export function pigmentWash(ink: Vec3Node, q: FloatNode, pigment: Vec3Node, amount: FloatNode): Vec3Node {
  const pig = pigment.mul(mix(float(0.42), float(1.08), q));
  return mix(ink, pig, clamp(amount, 0, 1));
}

/** Linear colour as a vec3 uniform (Color uniforms are typed 'color', which TSL math rejects). */
export function colorUniform(c: Color | string): UniformNode<'vec3'> {
  const col = c instanceof Color ? c : new Color(c);
  return uniform(new Vector3(col.r, col.g, col.b));
}

/** Painter's light: 0 (fully in shadow) .. 1 (facing the light), soft half-Lambert + sky term. */
export function inkLight(normal: Vec3Node = normalWorld): FloatNode {
  const ndl = dot(normal, sunDirection);
  const wrap = ndl.mul(0.5).add(0.5);
  const sky = normal.y.mul(0.5).add(0.5);
  return clamp(wrap.mul(0.72).add(sky.mul(0.28)), 0, 1);
}

/** Fresnel rim factor (0 facing camera … 1 at silhouette). */
export function rimFactor(normal: Vec3Node = normalWorld): FloatNode {
  const view = cameraPosition.sub(positionWorld).normalize();
  return float(1).sub(abs(dot(normal, view)));
}

/** Attach the outline-buffer output for the ink post chain (no-op when post is off). */
export function applyOutlineMRT(material: MeshBasicNodeMaterial, weight: number): void {
  if (!renderState.mrt) return;
  material.mrtNode = mrt({
    normal: vec4(packNormalToRGB(normalView), float(weight)),
  });
}

/**
 * Transparent materials must not disturb the normal/outline buffer: they write alpha 0, and the
 * scene pass uses material blending on that attachment (ink-post.ts), so the blend is a no-op.
 */
export function applyTransparentMRT(material: MeshBasicNodeMaterial): void {
  if (!renderState.mrt) return;
  material.mrtNode = mrt({ normal: vec4(0, 0, 0, 0) });
}

// ---------------------------------------------------------------------------------------------
// Ink material factory
// ---------------------------------------------------------------------------------------------

export interface InkMaterialOptions {
  /** Ink value of the lit side (0 焦 … 1 paper). With `vertexInk`, attribute `ink.x` is used. */
  tone?: number;
  /** How far the shadow side drops in ink-value units (0.2 = one tone). Default 0.4. */
  shade?: number;
  /** Pigment accent. With `vertexInk`, attribute `ink.y` is the per-vertex amount. */
  pigment?: PigmentName | Color;
  /** Pigment amount 0..1 (ignored with `vertexInk`). */
  pigmentAmount?: number;
  /** Read tone / pigment amount from a vec3 attribute named `ink` (x tone, y pigment, z free). */
  vertexInk?: boolean;
  /** Brush-noise amplitude in ink-value units (0.1 = half a tone). Default 0.12. */
  brush?: number;
  /** Brush noise frequency (per metre). Default 0.6. */
  brushScale?: number;
  /** Vertical streak strokes (rock, bark) instead of round wash noise. */
  streak?: boolean;
  /** Noise channel for round brush texture: 'g' wash (default), 'b' fine speckle (pine needles). */
  brushChannel?: 'r' | 'g' | 'b';
  /** Rim (fresnel) darkening in ink-value units. Default 0.35. */
  rim?: number;
  /** Quantisation softness (0 hard … 0.5 smooth). Default 0.08. */
  softness?: number;
  /** Darkening on tone boundaries (watercolour edge pooling). Default 0.12. */
  wetEdge?: number;
  /** Outline weight for the post chain (0 none … 1 default … 2 heavy). Default 1. */
  outline?: number;
  flatShading?: boolean;
  side?: Side;
  /** Optional vertex displacement (receives nothing; build from positionLocal etc.). */
  positionNode?: Vec3Node;
  /** Extra ink-value offset node (e.g. per-instance variation). */
  toneOffset?: FloatNode;
  /** Multiply the final ink value toward paper by this node (0 = untouched, 1 = paper). */
  fadeToPaper?: FloatNode;
  name?: string;
}

export interface InkMaterial extends MeshBasicNodeMaterial {
  inkUniforms: {
    tone: UniformNode<'float'>;
    shade: UniformNode<'float'>;
    pigmentAmount: UniformNode<'float'>;
  };
}

/** Create an unlit ink-wash material (lighting computed in TSL, quantised into the five ink tones). */
export function createInkMaterial(opts: InkMaterialOptions = {}): InkMaterial {
  const material = new MeshBasicNodeMaterial() as InkMaterial;
  material.name = opts.name ?? 'ink';
  material.side = opts.side ?? FrontSide;
  // MeshBasicMaterial typings lack `flatShading`, but the node builder honours it.
  Object.assign(material, { flatShading: opts.flatShading ?? false });

  const toneU = uniform(opts.tone ?? 0.6);
  const shadeU = uniform(opts.shade ?? 0.4);
  const pigAmtU = uniform(opts.pigmentAmount ?? 0);
  material.inkUniforms = { tone: toneU, shade: shadeU, pigmentAmount: pigAmtU };

  const inkAttr = opts.vertexInk ? attribute<'vec3'>('ink', 'vec3') : null;
  const tone: FloatNode = inkAttr ? inkAttr.x : toneU;
  const pigAmt: FloatNode = inkAttr ? inkAttr.y : pigAmtU;

  const lit = inkLight();
  let v: FloatNode = tone.sub(shadeU.mul(float(1).sub(lit)));
  const brush = opts.brush ?? 0.12;
  if (brush > 0) {
    const n = brushNoise(opts.brushScale ?? 0.6, opts.streak ?? false, normalWorld, opts.brushChannel ?? 'g');
    v = v.add(n.sub(0.5).mul(brush * 2));
  }
  const rim = opts.rim ?? 0.35;
  if (rim > 0) v = v.sub(smoothstep(0.55, 0.92, rimFactor()).mul(rim));
  if (opts.toneOffset) v = v.add(opts.toneOffset);

  const { q, edge } = quantizeInk(v, opts.softness ?? 0.08);
  let col: Vec3Node = inkRamp(q).mul(float(1).sub(edge.mul(opts.wetEdge ?? 0.12)));
  if (opts.pigment !== undefined) {
    const pc = opts.pigment instanceof Color ? opts.pigment : new Color(PIGMENT_HEX[opts.pigment]);
    col = pigmentWash(col, q, colorUniform(pc), pigAmt);
  }
  if (opts.fadeToPaper) col = mix(col, inkRamp(float(1)), clamp(opts.fadeToPaper, 0, 1));

  material.colorNode = col;
  if (opts.positionNode) material.positionNode = opts.positionNode;
  applyOutlineMRT(material, opts.outline ?? 1);
  return material;
}

export { DoubleSide };
