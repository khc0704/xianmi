// ACES (three.js ACESFilmic) forward and inverse, plus the hue-preserving target used by toon characters.
// Owner: technical artist #5 (toon). Rationale: docs/tech/toon.md §ACES.

export type Rgb = readonly [number, number, number];
export type Mat3 = readonly [number, number, number, number, number, number, number, number, number];

export const ACES_IN: Mat3 = [0.59719, 0.35458, 0.04823, 0.076, 0.90834, 0.01566, 0.0284, 0.13383, 0.83777];
export const ACES_OUT: Mat3 = [1.60475, -0.53108, -0.07367, -0.10208, 1.10813, -0.00605, -0.00327, -0.07276, 1.07602];
export const ACES_SCALE = 1 / 0.6;
export const LUMA: Rgb = [0.2126, 0.7152, 0.0722];

export function invert3(m: Mat3): Mat3 {
  const [a, b, c, d, e, f, g, h, i] = m;
  const A = e * i - f * h;
  const B = -(d * i - f * g);
  const C = d * h - e * g;
  const det = a * A + b * B + c * C;
  const k = 1 / det;
  return [
    A * k,
    -(b * i - c * h) * k,
    (b * f - c * e) * k,
    B * k,
    (a * i - c * g) * k,
    -(a * f - c * d) * k,
    C * k,
    -(a * h - b * g) * k,
    (a * e - b * d) * k,
  ];
}

export const ACES_IN_INV = invert3(ACES_IN);
export const ACES_OUT_INV = invert3(ACES_OUT);

const mul = (m: Mat3, v: Rgb): Rgb => [
  m[0] * v[0] + m[1] * v[1] + m[2] * v[2],
  m[3] * v[0] + m[4] * v[1] + m[5] * v[2],
  m[6] * v[0] + m[7] * v[1] + m[8] * v[2],
];

const map3 = (v: Rgb, f: (x: number) => number): Rgb => [f(v[0]), f(v[1]), f(v[2])];
const clamp01 = (x: number) => Math.min(1, Math.max(0, x));

export const rrtFit = (v: number): number => (v * (v + 0.0245786) - 0.000090537) / (v * (0.983729 * v + 0.432951) + 0.238081);

/** Display values at or above 1 / 0.983729 have no preimage; callers keep inputs below `RRT_MAX`. */
export const RRT_MAX = 0.985;

export function rrtFitInverse(y: number): number {
  const t = Math.min(Math.max(y, 0), RRT_MAX);
  const a = 0.983729 * t - 1;
  const b = 0.432951 * t - 0.0245786;
  const c = 0.238081 * t + 0.000090537;
  return (-b - Math.sqrt(b * b - 4 * a * c)) / (2 * a);
}

export function acesFilmic(rgb: Rgb, exposure = 1): Rgb {
  const v = mul(ACES_IN, map3(rgb, (x) => x * exposure * ACES_SCALE));
  return map3(mul(ACES_OUT, map3(v, rrtFit)), clamp01);
}

export function acesFilmicInverse(display: Rgb, exposure = 1): Rgb {
  const v = map3(mul(ACES_OUT_INV, display), (y) => rrtFitInverse(Math.max(0, y)));
  return map3(mul(ACES_IN_INV, v), (x) => Math.max(0, x) / (exposure * ACES_SCALE));
}

export const luminance = (c: Rgb): number => c[0] * LUMA[0] + c[1] * LUMA[1] + c[2] * LUMA[2];

/** ACES applied to luminance only: the brightness response of the environment with the hue and saturation kept. */
export function hueKeepingTarget(radiance: Rgb, exposure = 1, limit = 0.8): Rgb {
  const y = Math.max(luminance(radiance), 1e-4);
  const yd = rrtFit(y * exposure * ACES_SCALE);
  const d = map3(radiance, (x) => (x * yd) / y);
  const peak = Math.max(d[0], d[1], d[2]);
  const keep = peak > limit ? Math.max(0, (limit - yd) / Math.max(peak - yd, 1e-4)) : 1;
  return map3(d, (x) => yd + (x - yd) * keep);
}
