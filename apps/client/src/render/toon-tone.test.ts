import { describe, expect, it } from 'vitest';
import { acesFilmic, acesFilmicInverse, hueKeepingTarget, luminance, rrtFit, rrtFitInverse, type Rgb } from './toon-tone';

const close = (a: Rgb, b: Rgb, eps: number) => a.forEach((x, i) => expect(Math.abs(x - b[i]!)).toBeLessThan(eps));

describe('toon tone', () => {
  it('inverts the RRT/ODT fit', () => {
    for (const v of [0.01, 0.2, 1, 2.5, 8]) expect(rrtFitInverse(rrtFit(v))).toBeCloseTo(v, 4);
  });

  it('round-trips display colours through inverse ACES', () => {
    const swatches: Rgb[] = [
      [0.7, 0.45, 0.35],
      [0.12, 0.2, 0.55],
      [0.6, 0.6, 0.6],
      [0.05, 0.04, 0.06],
      [0.55, 0.12, 0.1],
    ];
    for (const d of swatches) for (const exposure of [1, 1.3]) close(acesFilmic(acesFilmicInverse(d, exposure), exposure), d, 2e-3);
  });

  it('keeps the hue of the radiance and follows the ACES grey curve', () => {
    const radiance: Rgb = [0.5, 0.3, 0.15];
    const t = hueKeepingTarget(radiance);
    const y = luminance(radiance);
    expect(luminance(t)).toBeCloseTo(acesFilmic([y, y, y])[0], 3);
    expect(t[0] / t[2]).toBeCloseTo(radiance[0] / radiance[2], 3);
  });

  it('pulls bright saturated colours toward grey instead of clipping a channel', () => {
    const t = hueKeepingTarget([4, 0.4, 0.2], 1, 0.8);
    expect(Math.max(...t)).toBeLessThanOrEqual(0.8 + 1e-6);
  });
});
