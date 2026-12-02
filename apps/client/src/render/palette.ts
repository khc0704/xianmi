import { Color } from 'three/webgpu';

export const INK_HEX = [
  '#1a1714',
  '#3a352f',
  '#6b645a',
  '#a59d8e',
  '#cfc6b4',
  '#efe6d2',
] as const;

export const INK = {
  jiao: 0.0,
  nong: 0.2,
  zhong: 0.4,
  dan: 0.6,
  qing: 0.8,
  paper: 1.0,
} as const;

export const PAPER_HEX = INK_HEX[5];

export const PIGMENT_HEX = {
  cinnabar: '#c0392b',
  gamboge: '#e0a526',
  azurite: '#2e6f9e',
  indigo: '#4a6670',
  malachite: '#3f8a68',
  ochre: '#9a5b34',
  seal: '#b22222',
} as const;

export type PigmentName = keyof typeof PIGMENT_HEX;

export const inkColors = INK_HEX.map((h) => new Color(h));
export const paperColor = new Color(PAPER_HEX);
export const pigmentColor = (name: PigmentName): Color => new Color(PIGMENT_HEX[name]);
