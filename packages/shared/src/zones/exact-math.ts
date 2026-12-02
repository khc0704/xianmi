const PI = 3.141592653589793;
const HALF_PI = 1.5707963267948966;
const TWO_PI = 6.283185307179586;

const S3 = -1 / 6;
const S5 = 1 / 120;
const S7 = -1 / 5040;
const S9 = 1 / 362880;
const S11 = -1 / 39916800;
const S13 = 1 / 6227020800;

export function exactSin(x: number): number {
  let r = x - TWO_PI * Math.floor((x + PI) / TWO_PI);
  if (r > HALF_PI) r = PI - r;
  else if (r < -HALF_PI) r = -PI - r;
  const r2 = r * r;
  return r * (1 + r2 * (S3 + r2 * (S5 + r2 * (S7 + r2 * (S9 + r2 * (S11 + r2 * S13))))));
}

export function exactCos(x: number): number {
  return exactSin(x + HALF_PI);
}

export interface Rotor {
  c: number;
  s: number;
}

export function rotorMul(a: Rotor, b: Rotor): Rotor {
  return { c: a.c * b.c - a.s * b.s, s: a.c * b.s + a.s * b.c };
}

export function sinShifted(k: Rotor, phase: Rotor): number {
  return k.s * phase.c + k.c * phase.s;
}

export function cosShifted(k: Rotor, phase: Rotor): number {
  return k.c * phase.c - k.s * phase.s;
}
