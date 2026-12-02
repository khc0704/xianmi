// Ink-wash palette (docs/art-direction.md). Single source of truth for every colour the renderer uses.
// Owner: technical artist (render team).
//
// Ink values: the renderer works with a scalar "ink value" v in [0, 1]:
//   0.0 焦墨  0.2 濃墨  0.4 重墨  0.6 淡墨  0.8 清墨  1.0 紙 (paper)
// Lighting is quantised to these six stops (墨分五色 + paper), see materials.ts.
import { Color } from 'three/webgpu';

/** Hex values in sRGB, exactly as specified by art direction. Index = ink step (0 = darkest). */
export const INK_HEX = [
  '#1a1714', // 0 焦墨 scorched ink
  '#3a352f', // 1 濃墨 thick ink
  '#6b645a', // 2 重墨 heavy ink
  '#a59d8e', // 3 淡墨 light ink
  '#cfc6b4', // 4 清墨 clear ink
  '#efe6d2', // 5 紙   rice paper
] as const;

/** Ink value constants (position on the 0..1 ramp) — use these instead of magic numbers. */
export const INK = {
  jiao: 0.0, // 焦
  nong: 0.2, // 濃
  zhong: 0.4, // 重
  dan: 0.6, // 淡
  qing: 0.8, // 清
  paper: 1.0, // 紙
} as const;

export const PAPER_HEX = INK_HEX[5];

/** Element pigments (國畫顏料). Colour is an accent, never a fill. */
export const PIGMENT_HEX = {
  cinnabar: '#c0392b', // 朱砂 fire
  gamboge: '#e0a526', // 藤黃 thunder
  azurite: '#2e6f9e', // 石青 water / ice
  indigo: '#4a6670', // 花青 wind
  malachite: '#3f8a68', // 石綠 wood
  ochre: '#9a5b34', // 赭石 earth / metal
  seal: '#b22222', // 印章紅 UI accent
} as const;

export type PigmentName = keyof typeof PIGMENT_HEX;

/** Linear-space Color objects (three converts sRGB hex -> linear working space). */
export const inkColors = INK_HEX.map((h) => new Color(h));
export const paperColor = new Color(PAPER_HEX);
export const pigmentColor = (name: PigmentName): Color => new Color(PIGMENT_HEX[name]);
