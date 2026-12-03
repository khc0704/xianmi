import { describe, expect, it } from 'vitest';
import { HUD_FACES, hudText, preloadHudFonts } from './fonts';
import { STRINGS } from './strings';

describe('HUD font preload', () => {
  it('covers every HUD string once per character', () => {
    const text = hudText();
    expect(new Set(text).size).toBe([...text].length);
    for (const entry of Object.values(STRINGS)) {
      for (const s of Object.values(entry)) for (const c of s) if (c.trim()) expect(text).toContain(c);
    }
    expect(text).toContain('7');
  });

  it('asks the font set for each HUD face and survives a failed load', async () => {
    const calls: string[] = [];
    const fonts = {
      load: (face: string, text?: string) => {
        calls.push(face);
        expect(text).toBe(hudText());
        return face.includes('900') ? Promise.reject(new Error('offline')) : Promise.resolve([]);
      },
    };
    await expect(preloadHudFonts(fonts)).resolves.toBeUndefined();
    expect(calls).toEqual([...HUD_FACES]);
    await expect(preloadHudFonts(undefined)).resolves.toBeUndefined();
  });
});
