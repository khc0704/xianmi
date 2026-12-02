import {
  AddEquation,
  Color,
  CustomBlending,
  DoubleSide,
  MeshBasicNodeMaterial,
  OneFactor,
  OneMinusSrcAlphaFactor,
  type Node,
} from 'three/webgpu';
import { clamp, max, vec3 } from 'three/tsl';
import type { ElementKind } from '@xianmi/shared';
import { applyGlowMRT } from './materials';

export interface ElementLight {
  readonly glow: Color;
  readonly core: Color;
}

const light = (glow: string, core: string): ElementLight => ({ glow: new Color(glow), core: new Color(core) });

export const ELEMENT_LIGHT: Readonly<Record<ElementKind, ElementLight>> = {
  none: light('#ffd08a', '#fff8ea'),
  thunder: light('#7f9bff', '#eef2ff'),
  fire: light('#ff6a1f', '#ffd27a'),
  water: light('#4fd1ff', '#f2fdff'),
  wind: light('#9fe6c8', '#f4fffa'),
  wood: light('#62c95a', '#e2f8d8'),
  earth: light('#d9a04a', '#fff0c8'),
};

export const MIASMA_LIGHT = light('#a35cff', '#f0dcff');
export const EMBER_LIGHT = light('#ff9a3c', '#ffe2a8');
export const PURIFY_LIGHT = light('#ffe9a8', '#fffdf2');
export const GHOST_LIGHT = light('#9fb4ff', '#f4f7ff');

export const VFX_HEX = {
  telegraph: '#ff3b2f',
  telegraphCore: '#ffd9c4',
  miasma: '#24192f',
  scorch: '#1d1713',
  dust: '#d2bf98',
  stone: '#8d9196',
  ghost: '#dce6ff',
} as const;

export const MATTER = {
  miasma: new Color(VFX_HEX.miasma),
  scorch: new Color(VFX_HEX.scorch),
  dust: new Color(VFX_HEX.dust),
  stone: new Color(VFX_HEX.stone),
  ghost: new Color(VFX_HEX.ghost),
} as const;

/**
 * Transparent material blended as premultiplied "over + add": the shader writes
 * rgb = matter * alpha + emission and a = alpha, so dark smoke and HDR glow share one draw call.
 * The emission also goes to the post chain's `emissive` attachment (selective bloom).
 */
export function createVfxMaterial(name: string): MeshBasicNodeMaterial {
  const m = new MeshBasicNodeMaterial();
  m.name = name;
  m.transparent = true;
  m.depthWrite = false;
  m.fog = false;
  m.side = DoubleSide;
  m.blending = CustomBlending;
  m.blendEquation = AddEquation;
  m.blendSrc = OneFactor;
  m.blendDst = OneMinusSrcAlphaFactor;
  m.blendEquationAlpha = AddEquation;
  m.blendSrcAlpha = OneFactor;
  m.blendDstAlpha = OneMinusSrcAlphaFactor;
  return m;
}

const EMISSION_GAIN = 0.55;

export function setOverAdd(
  m: MeshBasicNodeMaterial,
  matter: Node<'vec3'>,
  alpha: Node<'float'>,
  emission: Node<'vec3'>,
): void {
  const a = clamp(alpha, 0, 1);
  const glow = max(emission.mul(EMISSION_GAIN), vec3(0));
  m.colorNode = matter.mul(a).add(glow);
  m.opacityNode = a;
  applyGlowMRT(m, glow, a);
}
