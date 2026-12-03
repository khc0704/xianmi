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

export const WORLD_HEX = {
  skyZenith: '#2f7fd6',
  skyHorizon: '#bfe3f6',
  cloud: '#f6f9fc',
  cloudShade: '#b9cddd',
  haze: '#d6eaf6',
  sun: '#fff1d8',
  sunGlow: '#ffd28f',
  hemiSky: '#cde7ff',
  hemiGround: '#7f9152',
  grass: '#4f8448',
  grassLush: '#2f5a34',
  grassDry: '#8f8a55',
  grassTip: '#8fb664',
  earth: '#8b6c49',
  path: '#b89d77',
  rock: '#89929a',
  rockDark: '#525b62',
  moss: '#4a6b2e',
  bark: '#5b4434',
  barkDark: '#33261d',
  needle: '#2e5c36',
  needleLight: '#4f8045',
  bamboo: '#7fae4c',
  bambooDark: '#4d7a33',
  leaf: '#4f8f3a',
  blossom: '#f6b3c4',
  blossomDeep: '#e57a98',
  water: '#2c93ad',
  waterDeep: '#155a74',
  foam: '#eef8fa',
  riverDeep: '#0b4639',
  riverShallow: '#a9d9c8',
  riverFoam: '#dfece6',
  templeStone: '#bdb4a3',
  templeStoneDark: '#8a8070',
  roofTile: '#3e5866',
  lacquer: '#b23a2c',
  gold: '#d9a441',
  lanternGlow: '#ffc56b',
  flowerWhite: '#f4f1ea',
  flowerYellow: '#f2cf4a',
  flowerViolet: '#9b84d6',
  flowerPink: '#f08cae',
} as const;

export type WorldColorName = keyof typeof WORLD_HEX;

export const worldColor = (name: WorldColorName): Color => new Color(WORLD_HEX[name]);

export const ELEMENT_GLOW_HEX = {
  thunder: { glow: '#7f9bff', core: '#eef2ff' },
  fire: { glow: '#ff6a1f', core: '#ffd27a' },
  water: { glow: '#4fd1ff', core: '#ffffff' },
  wind: { glow: '#9fe6c8', core: '#ffffff' },
  wood: { glow: '#62c95a', core: '#dff5d0' },
  earth: { glow: '#d9a04a', core: '#f6e3b4' },
} as const;

export const TELEGRAPH_HEX = '#ff3b2f';
