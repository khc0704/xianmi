import { Color, FrontSide, MeshStandardNodeMaterial, type Node, type Side } from 'three/webgpu';
import {
  abs,
  cameraViewMatrix,
  clamp,
  cross,
  dFdx,
  dFdy,
  dot,
  float,
  luminance,
  mix,
  normalView,
  normalWorld,
  normalize,
  positionLocal,
  positionView,
  positionWorld,
  sign,
  sin,
  smoothstep,
  texture,
  time,
  triplanarTexture,
  vec2,
  vec3,
  vec4,
} from 'three/tsl';
import { colorUniform } from './materials';
import { worldColor, type WorldColorName } from './palette';
import { surfaceNoiseTexture } from './textures';
import type { PbrMaps } from './assets';

type FloatNode = Node<'float'>;
type Vec3Node = Node<'vec3'>;
type Vec4Node = Node<'vec4'>;

export type SurfaceKind =
  | 'rock'
  | 'earth'
  | 'grassGround'
  | 'bark'
  | 'templeStone'
  | 'roofTile'
  | 'foliage'
  | 'needles'
  | 'blossom'
  | 'bamboo'
  | 'lacquer';

export interface SurfaceOptions {
  scale?: number;
  moss?: number;
  tint?: Color | string;
  bump?: number;
  space?: 'world' | 'local';
  projection?: 'triplanar' | 'top';
}

export interface SurfaceNodes {
  color: Vec3Node;
  roughness: FloatNode;
  height: FloatNode;
  metalness: FloatNode;
}

export interface SurfaceMaterialOptions extends SurfaceOptions {
  name?: string;
  side?: Side;
  positionNode?: Vec3Node;
  flatShading?: boolean;
}

const C = (name: WorldColorName) => colorUniform(worldColor(name));

export function triNoise(
  scale: number,
  space: 'world' | 'local' = 'world',
  projection: 'triplanar' | 'top' = 'triplanar',
): Vec4Node {
  const p = space === 'world' ? positionWorld : positionLocal;
  if (projection === 'top') return texture(surfaceNoiseTexture(), p.xz.mul(scale));
  return triplanarTexture(texture(surfaceNoiseTexture()), null, null, float(scale), p, normalWorld);
}

export function surfaceNoiseAt(uv: Node<'vec2'>, channel: 'r' | 'g' | 'b' | 'a'): FloatNode {
  return texture(surfaceNoiseTexture(), uv)[channel];
}

export interface MeadowFields {
  meadow: FloatNode;
  clumps: FloatNode;
  density: FloatNode;
  flowers: FloatNode;
  clover: FloatNode;
  dry: FloatNode;
}

export function meadowFields(p: Node<'vec2'>): MeadowFields {
  const meadow = surfaceNoiseAt(p.mul(0.031), 'r');
  const clumps = surfaceNoiseAt(p.mul(0.13), 'g').mul(0.65).add(surfaceNoiseAt(p.mul(0.41), 'b').mul(0.35));
  return {
    meadow,
    clumps,
    density: smoothstep(0.26, 0.5, clumps.mul(0.7).add(meadow.mul(0.3))),
    flowers: smoothstep(0.6, 0.72, surfaceNoiseAt(p.mul(0.085).add(0.37), 'r')),
    clover: smoothstep(0.56, 0.7, surfaceNoiseAt(p.mul(0.11).add(vec2(0.61, 0.13)), 'a')),
    dry: smoothstep(0.62, 0.88, surfaceNoiseAt(p.mul(0.031), 'g')),
  };
}

export function bumpNormal(height: FloatNode, strength: number | FloatNode): Vec3Node {
  const dpdx = dFdx(positionView);
  const dpdy = dFdy(positionView);
  const dhdx = dFdx(height).mul(strength);
  const dhdy = dFdy(height).mul(strength);
  const n = normalView;
  const r1 = cross(dpdy, n);
  const r2 = cross(n, dpdx);
  const det = dot(dpdx, r1);
  const grad = sign(det).mul(dhdx.mul(r1).add(dhdy.mul(r2)));
  return normalize(abs(det).mul(n).sub(grad));
}

const mossOn = (amount: number, breakup: FloatNode): FloatNode =>
  smoothstep(0.42, 0.82, normalWorld.y.add(breakup.sub(0.5).mul(0.7))).mul(amount);

export function surfaceNodes(kind: SurfaceKind, opts: SurfaceOptions = {}): SurfaceNodes {
  const s = opts.scale ?? 1;
  const space = opts.space ?? 'world';
  const projection = opts.projection ?? 'triplanar';
  const broad = triNoise(0.16 * s, space, projection);
  const fine = triNoise(0.85 * s, space, projection);
  let color: Vec3Node;
  let roughness: FloatNode;
  let height: FloatNode;
  let metalness: FloatNode = float(0);

  switch (kind) {
    case 'rock': {
      const base = mix(C('rockDark'), C('rock'), smoothstep(0.22, 0.78, broad.r));
      const strata = fine.a.mul(0.28).add(0.86).mul(fine.b.mul(0.2).add(0.9));
      const moss = mossOn(opts.moss ?? 0.6, broad.g);
      color = mix(base.mul(strata), C('moss').mul(fine.g.mul(0.4).add(0.8)), moss);
      roughness = mix(float(0.82), float(0.95), moss);
      height = broad.r.mul(0.6).add(fine.a.mul(0.25)).add(fine.r.mul(0.15));
      break;
    }
    case 'earth': {
      const pebbles = smoothstep(0.72, 0.78, fine.g);
      color = mix(C('earth'), C('path'), broad.r).mul(fine.b.mul(0.2).add(0.9)).add(pebbles.mul(0.06));
      roughness = float(0.95);
      height = fine.r.mul(0.6).add(pebbles.mul(0.4));
      break;
    }
    case 'grassGround': {
      const macro = triNoise(0.031 * s, space, projection);
      const lushness = macro.r.mul(0.6).add(broad.r.mul(0.4));
      const lush = mix(C('grassLush'), C('grass'), smoothstep(0.3, 0.7, lushness));
      const dry = smoothstep(0.66, 0.9, macro.g.mul(0.55).add(broad.g.mul(0.45))).mul(0.75);
      color = mix(lush, C('grassDry'), dry).mul(fine.b.mul(0.16).add(0.92));
      roughness = float(0.93);
      height = fine.g.mul(0.6).add(broad.g.mul(0.4));
      break;
    }
    case 'bark': {
      const streak = fine.a;
      color = mix(C('barkDark'), C('bark'), smoothstep(0.25, 0.75, streak)).mul(broad.r.mul(0.25).add(0.88));
      const moss = mossOn(opts.moss ?? 0.25, broad.g);
      color = mix(color, C('moss'), moss);
      roughness = float(0.9);
      height = streak.mul(0.7).add(broad.r.mul(0.3));
      break;
    }
    case 'templeStone': {
      const grime = smoothstep(1.6, 0.0, positionWorld.y).mul(0.25);
      const base = mix(C('templeStoneDark'), C('templeStone'), smoothstep(0.2, 0.8, broad.r));
      const moss = mossOn(opts.moss ?? 0.35, broad.g);
      color = mix(base.mul(fine.b.mul(0.18).add(0.91)).mul(float(1).sub(grime)), C('moss'), moss);
      roughness = float(0.86);
      height = broad.r.mul(0.5).add(fine.r.mul(0.5));
      break;
    }
    case 'roofTile': {
      const rows = sin(positionLocal.x.mul(25)).mul(0.5).add(0.5);
      color = C('roofTile').mul(fine.b.mul(0.25).add(0.85)).mul(rows.mul(0.25).add(0.8));
      roughness = mix(float(0.42), float(0.7), broad.g);
      metalness = float(0.05);
      height = rows;
      break;
    }
    case 'foliage': {
      color = mix(C('leaf'), C('grassTip'), smoothstep(0.35, 0.9, broad.r).mul(0.6));
      roughness = float(0.75);
      height = fine.g;
      break;
    }
    case 'needles': {
      color = mix(C('needle'), C('needleLight'), smoothstep(0.3, 0.8, broad.r)).mul(fine.b.mul(0.25).add(0.85));
      roughness = float(0.8);
      height = fine.g;
      break;
    }
    case 'blossom': {
      color = mix(C('blossomDeep'), C('blossom'), smoothstep(0.25, 0.75, fine.r));
      roughness = float(0.65);
      height = fine.g;
      break;
    }
    case 'bamboo': {
      color = mix(C('bambooDark'), C('bamboo'), smoothstep(0.3, 0.7, fine.a));
      roughness = float(0.5);
      height = fine.a;
      break;
    }
    case 'lacquer': {
      color = C('lacquer').mul(fine.b.mul(0.2).add(0.88));
      roughness = mix(float(0.35), float(0.6), broad.g);
      height = fine.r;
      break;
    }
  }
  if (opts.tint) color = color.mul(colorUniform(opts.tint));
  return { color, roughness, height, metalness };
}

const BUMP: Record<SurfaceKind, number> = {
  rock: 0.22,
  earth: 0.03,
  grassGround: 0.02,
  bark: 0.04,
  templeStone: 0.03,
  roofTile: 0.02,
  foliage: 0.03,
  needles: 0.05,
  blossom: 0.02,
  bamboo: 0.005,
  lacquer: 0.004,
};

export function defaultBump(kind: SurfaceKind, scale = 1): number {
  return BUMP[kind] / scale;
}

export function applySurface(
  material: MeshStandardNodeMaterial,
  nodes: SurfaceNodes,
  bump: number | FloatNode = 0.05,
): MeshStandardNodeMaterial {
  material.colorNode = nodes.color;
  material.roughnessNode = nodes.roughness;
  material.metalnessNode = nodes.metalness;
  if (typeof bump !== 'number' || bump > 0) material.normalNode = bumpNormal(nodes.height, bump);
  return material;
}

export function createSurfaceMaterial(kind: SurfaceKind, opts: SurfaceMaterialOptions = {}): MeshStandardNodeMaterial {
  const material = new MeshStandardNodeMaterial();
  material.name = opts.name ?? `surface-${kind}`;
  material.side = opts.side ?? FrontSide;
  material.flatShading = opts.flatShading ?? false;
  if (opts.positionNode) material.positionNode = opts.positionNode;
  return applySurface(material, surfaceNodes(kind, opts), opts.bump ?? defaultBump(kind, opts.scale));
}

export function mixSurfaces(a: SurfaceNodes, b: SurfaceNodes, t: FloatNode): SurfaceNodes {
  return {
    color: mix(a.color, b.color, t),
    roughness: mix(a.roughness, b.roughness, t),
    height: mix(a.height, b.height, t),
    metalness: mix(a.metalness, b.metalness, t),
  };
}

export interface WaterOptions {
  shallow?: FloatNode;
  foam?: FloatNode;
  flow?: Node<'vec2'>;
  scale?: number;
}

export function waterNodes(opts: WaterOptions = {}): SurfaceNodes {
  const s = opts.scale ?? 1;
  const flow = opts.flow ?? vec2(0.25, 0.08);
  const p = positionWorld.xz;
  const t = time;
  const w1 = surfaceNoiseAt(p.mul(0.35 * s).add(flow.mul(t).mul(0.35)), 'g');
  const w2 = surfaceNoiseAt(p.mul(0.9 * s).sub(flow.mul(t).mul(0.6)).add(vec2(0.37, 0.71)), 'b');
  const w3 = surfaceNoiseAt(p.mul(2.3 * s).add(vec2(t.mul(0.05), t.mul(-0.09))), 'b');
  const shallow = clamp(opts.shallow ?? float(0.3), 0, 1);
  const foam = clamp(opts.foam ?? float(0), 0, 1);
  const foamBreak = smoothstep(0.35, 0.65, w2.add(w3.mul(0.5)).sub(float(1).sub(foam).mul(0.9))).mul(foam);
  const body = mix(C('waterDeep'), C('water'), shallow.mul(0.8).add(w1.mul(0.2)));
  return {
    color: mix(body, C('foam'), foamBreak),
    roughness: mix(float(0.06), float(0.6), foamBreak),
    height: w1.mul(0.5).add(w2.mul(0.35)).add(w3.mul(0.15)),
    metalness: float(0),
  };
}

export function createWaterMaterial(opts: WaterOptions = {}): MeshStandardNodeMaterial {
  const material = new MeshStandardNodeMaterial();
  material.name = 'surface-water';
  material.envMapIntensity = 1.2;
  return applySurface(material, waterNodes(opts), 0.025);
}

export const surfaceColor = (name: WorldColorName): Vec3Node => C(name);

export interface PbrLayer {
  color: Vec3Node;
  roughness: FloatNode;
  metalness: FloatNode;
  ao: FloatNode;
  normal: Vec3Node;
}

export interface PbrLayerOptions {
  tint?: Vec3Node;
  normals?: boolean;
  normalScale?: number;
}

export function pbrLayer(maps: PbrMaps, uvNode: Node<'vec2'>, opts: PbrLayerOptions = {}): PbrLayer {
  const diff = texture(maps.diff, uvNode);
  const arm = texture(maps.arm, uvNode);
  const k = opts.normalScale ?? 1;
  const normal =
    opts.normals === false
      ? vec3(0, 0, 1)
      : texture(maps.nor, uvNode).xyz.mul(2).sub(1).mul(vec3(k, k, 1));
  return {
    color: opts.tint ? diff.rgb.mul(opts.tint) : diff.rgb,
    roughness: arm.g,
    metalness: arm.b,
    ao: arm.r,
    normal,
  };
}

export interface TriplanarPbr {
  color: Vec3Node;
  roughness: FloatNode;
  ao: FloatNode;
  normal: Vec3Node | null;
}

export function pbrTriplanar(
  maps: PbrMaps,
  metresPerTile: number,
  opts: { tint?: Color; normals?: boolean; normalScale?: number } = {},
): TriplanarPbr {
  const p = positionWorld.div(metresPerTile);
  const n = normalWorld;
  const w0 = abs(n).pow(vec3(4));
  const w = w0.div(w0.x.add(w0.y).add(w0.z));
  const uvX = p.zy;
  const uvY = p.xz;
  const uvZ = p.xy;
  const blend = (t: PbrMaps['diff']) =>
    texture(t, uvX).mul(w.x).add(texture(t, uvY).mul(w.y)).add(texture(t, uvZ).mul(w.z));
  const diff = blend(maps.diff).rgb;
  const arm = blend(maps.arm);
  let normal: Vec3Node | null = null;
  if (opts.normals !== false) {
    const k = opts.normalScale ?? 1;
    const tangent = (uv: Node<'vec2'>) => texture(maps.nor, uv).xyz.mul(2).sub(1).mul(vec3(k, k, 1));
    const tx = tangent(uvX);
    const ty = tangent(uvY);
    const tz = tangent(uvZ);
    const nx = vec3(tx.xy.add(n.zy), abs(tx.z).mul(n.x));
    const ny = vec3(ty.xy.add(n.xz), abs(ty.z).mul(n.y));
    const nz = vec3(tz.xy.add(n.xy), abs(tz.z).mul(n.z));
    const world = normalize(nx.zyx.mul(w.x).add(ny.xzy.mul(w.y)).add(nz.mul(w.z)));
    normal = normalize(cameraViewMatrix.mul(vec4(world, 0)).xyz);
  }
  return { color: opts.tint ? diff.mul(colorUniform(opts.tint)) : diff, roughness: arm.g, ao: arm.r, normal };
}

export function layerFromSurface(s: SurfaceNodes): PbrLayer {
  return { color: s.color, roughness: s.roughness, metalness: s.metalness, ao: float(1), normal: vec3(0, 0, 1) };
}

export function mixLayers(a: PbrLayer, b: PbrLayer, t: FloatNode): PbrLayer {
  return {
    color: mix(a.color, b.color, t),
    roughness: mix(a.roughness, b.roughness, t),
    metalness: mix(a.metalness, b.metalness, t),
    ao: mix(a.ao, b.ao, t),
    normal: mix(a.normal, b.normal, t),
  };
}

export function heightBlend(a: PbrLayer, b: PbrLayer, t: FloatNode, sharpness = 0.2): PbrLayer {
  const ha = luminance(a.color).mul(2).add(a.ao.mul(0.5));
  const hb = luminance(b.color).mul(2).add(b.ao.mul(0.5));
  const w = clamp(hb.add(t).sub(ha.add(float(1).sub(t))).div(sharpness).mul(0.5).add(0.5), 0, 1);
  return mixLayers(a, b, w);
}

export function pbrLayerRotated(
  maps: PbrMaps,
  metresPerTile: number,
  angle: number,
  offset: [number, number],
  opts: PbrLayerOptions = {},
): PbrLayer {
  const c = Math.cos(angle);
  const s = Math.sin(angle);
  const g = groundUV(metresPerTile);
  const uvNode = vec2(g.x.mul(c).sub(g.y.mul(s)), g.x.mul(s).add(g.y.mul(c))).add(vec2(offset[0], offset[1]));
  const layer = pbrLayer(maps, uvNode, opts);
  const n = layer.normal;
  return { ...layer, normal: vec3(n.x.mul(c).add(n.y.mul(s)), n.y.mul(c).sub(n.x.mul(s)), n.z) };
}

export function groundUV(scale: number): Node<'vec2'> {
  return vec2(positionWorld.x, positionWorld.z.negate()).div(scale);
}

export function groundNormalView(tangentNormal: Vec3Node): Vec3Node {
  const n = normalize(tangentNormal);
  return normalize(cameraViewMatrix.mul(vec4(n.x, n.z, n.y.negate(), 0)).xyz);
}
