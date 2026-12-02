export interface Rng {
  state: number;
}

export function createRng(seed: number): Rng {
  const s = Number.isFinite(seed) ? Math.floor(seed) : 0;
  const lo = s >>> 0;
  const hi = Math.floor(s / 4294967296) >>> 0;
  let h = (lo ^ Math.imul(hi, 0x85ebca6b) ^ 0x9e3779b9) | 0;
  h = Math.imul(h ^ (h >>> 16), 0x85ebca6b);
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
  h ^= h >>> 16;
  return { state: h | 0 };
}

/** mulberry32; uniform in [0, 1). */
export function rngNext(r: Rng): number {
  const a = (r.state = (r.state + 0x6d2b79f5) | 0);
  let t = Math.imul(a ^ (a >>> 15), 1 | a);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}

export function rngIntInclusive(r: Rng, lo: number, hi: number): number {
  return lo + Math.floor(rngNext(r) * (hi - lo + 1));
}
