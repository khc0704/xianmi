import { STRINGS } from './strings';

export const HUD_FACES: readonly string[] = [
  '700 16px "LXGW WenKai TC"',
  '700 16px "Noto Serif TC"',
  '900 16px "Noto Serif TC"',
];

const NUMERALS = '0123456789/+-×%.';

type FontLoader = Pick<FontFaceSet, 'load'>;

export function hudText(): string {
  const chars = new Set<string>(NUMERALS);
  for (const entry of Object.values(STRINGS)) {
    for (const text of Object.values(entry)) for (const c of text) if (c.trim()) chars.add(c);
  }
  return [...chars].join('');
}

export function preloadHudFonts(fonts: FontLoader | undefined = globalThis.document?.fonts): Promise<void> {
  if (!fonts) return Promise.resolve();
  const text = hudText();
  return Promise.all(HUD_FACES.map((face) => fonts.load(face, text).catch(() => []))).then(() => {});
}
