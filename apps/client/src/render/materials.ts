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
import { renderState, towardSun } from './context';

type FloatNode = Node<'float'>;
type Vec2Node = Node<'vec2'>;
type Vec3Node = Node<'vec3'>;

export function inkRamp(v: FloatNode): Vec3Node {
  const u = clamp(v, 0, 1).mul(5).add(0.5).div(6);
  return texture(inkRampTexture(), vec2(u, 0.5)).rgb;
}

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

export function noiseAt(uv: Vec2Node, channel: 'r' | 'g' | 'b' | 'a'): FloatNode {
  return texture(noiseTexture(), uv)[channel];
}

export function paperAt(uv: Vec2Node): Node<'vec4'> {
  return texture(paperTexture(), uv);
}

export function brushNoise(
  scale: number,
  streak: boolean,
  normal: Vec3Node = normalWorld,
  channel: 'r' | 'g' | 'b' = 'g',
): FloatNode {
  const p = positionWorld;
  const round = noiseAt(vec2(p.x.add(p.y.mul(0.37)), p.z.sub(p.y.mul(0.61))).mul(scale), channel);
  if (!streak) return round;
  const streaks = noiseAt(vec2(p.x.mul(0.8).add(p.z.mul(0.6)), p.y.mul(0.22).add(p.z.mul(0.13))).mul(scale), 'a');
  return mix(streaks, round, smoothstep(0.55, 0.85, abs(normal.y)));
}

export function pigmentWash(ink: Vec3Node, q: FloatNode, pigment: Vec3Node, amount: FloatNode): Vec3Node {
  const pig = pigment.mul(mix(float(0.42), float(1.08), q));
  return mix(ink, pig, clamp(amount, 0, 1));
}

/** Linear colour as a vec3 uniform (Color uniforms are typed 'color', which TSL math rejects). */
export function colorUniform(c: Color | string): UniformNode<'vec3'> {
  const col = c instanceof Color ? c : new Color(c);
  return uniform(new Vector3(col.r, col.g, col.b));
}

export function inkLight(normal: Vec3Node = normalWorld): FloatNode {
  const ndl = dot(normal, towardSun);
  const wrap = ndl.mul(0.5).add(0.5);
  const sky = normal.y.mul(0.5).add(0.5);
  return clamp(wrap.mul(0.72).add(sky.mul(0.28)), 0, 1);
}

export function rimFactor(normal: Vec3Node = normalWorld): FloatNode {
  const view = cameraPosition.sub(positionWorld).normalize();
  return float(1).sub(abs(dot(normal, view)));
}

export function applyOutlineMRT(material: MeshBasicNodeMaterial, weight: number): void {
  if (!renderState.writeOutlineBuffer) return;
  material.mrtNode = mrt({
    normal: vec4(packNormalToRGB(normalView), float(weight)),
  });
}

export function applyTransparentMRT(material: MeshBasicNodeMaterial): void {
  if (!renderState.writeOutlineBuffer) return;
  material.mrtNode = mrt({ normal: vec4(0, 0, 0, 0) });
}

export interface InkMaterialOptions {
  tone?: number;
  shade?: number;
  pigment?: PigmentName | Color;
  pigmentAmount?: number;
  vertexInk?: boolean;
  brush?: number;
  brushScale?: number;
  streak?: boolean;
  brushChannel?: 'r' | 'g' | 'b';
  rim?: number;
  softness?: number;
  wetEdge?: number;
  outline?: number;
  flatShading?: boolean;
  side?: Side;
  positionNode?: Vec3Node;
  toneOffset?: FloatNode;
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
