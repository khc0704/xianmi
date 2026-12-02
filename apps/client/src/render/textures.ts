import {
  ClampToEdgeWrapping,
  DataTexture,
  LinearFilter,
  LinearMipmapLinearFilter,
  NoColorSpace,
  RepeatWrapping,
  RGBAFormat,
  SRGBColorSpace,
  UnsignedByteType,
} from 'three/webgpu';
import { INK_HEX } from './palette';
import { rng } from './random';

let inkRamp: DataTexture | null = null;
let noise: DataTexture | null = null;
let paper: DataTexture | null = null;
let surfaceNoise: DataTexture | null = null;

export function inkRampTexture(): DataTexture {
  if (inkRamp) return inkRamp;
  const data = new Uint8Array(6 * 4);
  INK_HEX.forEach((hex, i) => {
    const n = parseInt(hex.slice(1), 16);
    data[i * 4] = (n >> 16) & 255;
    data[i * 4 + 1] = (n >> 8) & 255;
    data[i * 4 + 2] = n & 255;
    data[i * 4 + 3] = 255;
  });
  const t = new DataTexture(data, 6, 1, RGBAFormat, UnsignedByteType);
  t.colorSpace = SRGBColorSpace;
  t.magFilter = LinearFilter;
  t.minFilter = LinearFilter;
  t.wrapS = ClampToEdgeWrapping;
  t.wrapT = ClampToEdgeWrapping;
  t.generateMipmaps = false;
  t.needsUpdate = true;
  inkRamp = t;
  return t;
}

function tileNoise(size: number, period: number, rand: () => number, stretchY = 1): Float32Array {
  const pY = Math.max(1, Math.round(period / stretchY));
  const lattice = new Float32Array(period * pY);
  for (let i = 0; i < lattice.length; i++) lattice[i] = rand();
  const out = new Float32Array(size * size);
  const sx = period / size;
  const sy = pY / size;
  for (let y = 0; y < size; y++) {
    const fy = y * sy;
    const yi = Math.floor(fy);
    let v = fy - yi;
    v = v * v * v * (v * (v * 6 - 15) + 10);
    const y0 = (yi % pY) * period;
    const y1 = ((yi + 1) % pY) * period;
    for (let x = 0; x < size; x++) {
      const fx = x * sx;
      const xi = Math.floor(fx);
      let u = fx - xi;
      u = u * u * u * (u * (u * 6 - 15) + 10);
      const x0 = xi % period;
      const x1 = (xi + 1) % period;
      const a = lattice[y0 + x0]!;
      const b = lattice[y0 + x1]!;
      const c = lattice[y1 + x0]!;
      const d = lattice[y1 + x1]!;
      out[y * size + x] = a + (b - a) * u + (c - a) * v + (a - b - c + d) * u * v;
    }
  }
  return out;
}

function tileFbm(
  size: number,
  basePeriod: number,
  octaves: number,
  rand: () => number,
  stretchY = 1,
): Float32Array {
  const out = new Float32Array(size * size);
  let amp = 0.5;
  let norm = 0;
  let period = basePeriod;
  for (let o = 0; o < octaves && period <= size; o++) {
    const n = tileNoise(size, period, rand, stretchY);
    for (let i = 0; i < out.length; i++) out[i]! += n[i]! * amp;
    norm += amp;
    amp *= 0.5;
    period *= 2;
  }
  for (let i = 0; i < out.length; i++) out[i]! /= norm;
  return out;
}

function contrast(field: Float32Array, k: number): void {
  for (let i = 0; i < field.length; i++) {
    field[i] = Math.min(1, Math.max(0, (field[i]! - 0.5) * k + 0.5));
  }
}

function packRGBA(size: number, r: Float32Array, g: Float32Array, b: Float32Array, a: Float32Array) {
  const data = new Uint8Array(size * size * 4);
  for (let i = 0; i < size * size; i++) {
    data[i * 4] = Math.round(r[i]! * 255);
    data[i * 4 + 1] = Math.round(g[i]! * 255);
    data[i * 4 + 2] = Math.round(b[i]! * 255);
    data[i * 4 + 3] = Math.round(a[i]! * 255);
  }
  return data;
}

function finishTileTexture(data: Uint8Array, size: number): DataTexture {
  const t = new DataTexture(data, size, size, RGBAFormat, UnsignedByteType);
  t.colorSpace = NoColorSpace;
  t.wrapS = RepeatWrapping;
  t.wrapT = RepeatWrapping;
  t.magFilter = LinearFilter;
  t.minFilter = LinearMipmapLinearFilter;
  t.generateMipmaps = true;
  t.anisotropy = 4;
  t.needsUpdate = true;
  return t;
}

export function noiseTexture(): DataTexture {
  if (noise) return noise;
  const size = 256;
  const rand = rng(0x5eed);
  const r = tileFbm(size, 4, 5, rand);
  const g = tileFbm(size, 16, 4, rand);
  const b = tileFbm(size, 64, 3, rand);
  const a = tileFbm(size, 64, 3, rand, 8);
  contrast(r, 2.2);
  contrast(g, 2.2);
  contrast(b, 2.0);
  contrast(a, 2.4);
  noise = finishTileTexture(packRGBA(size, r, g, b, a), size);
  return noise;
}

function tileGradientNoise(size: number, period: number, rand: () => number, stretchY = 1): Float32Array {
  const pY = Math.max(1, Math.round(period / stretchY));
  const gx = new Float32Array(period * pY);
  const gy = new Float32Array(period * pY);
  for (let i = 0; i < gx.length; i++) {
    const a = rand() * Math.PI * 2;
    gx[i] = Math.cos(a);
    gy[i] = Math.sin(a);
  }
  const fade = (t: number) => t * t * t * (t * (t * 6 - 15) + 10);
  const out = new Float32Array(size * size);
  for (let y = 0; y < size; y++) {
    const fy = (y * pY) / size;
    const yi = Math.floor(fy);
    const ty = fy - yi;
    const v = fade(ty);
    const r0 = (yi % pY) * period;
    const r1 = ((yi + 1) % pY) * period;
    for (let x = 0; x < size; x++) {
      const fx = (x * period) / size;
      const xi = Math.floor(fx);
      const tx = fx - xi;
      const u = fade(tx);
      const c0 = xi % period;
      const c1 = (xi + 1) % period;
      const dot = (i: number, dx: number, dy: number) => gx[i]! * dx + gy[i]! * dy;
      const a = dot(r0 + c0, tx, ty);
      const b = dot(r0 + c1, tx - 1, ty);
      const c = dot(r1 + c0, tx, ty - 1);
      const d = dot(r1 + c1, tx - 1, ty - 1);
      const ab = a + (b - a) * u;
      const cd = c + (d - c) * u;
      out[y * size + x] = ab + (cd - ab) * v;
    }
  }
  return out;
}

function gradientFbm(size: number, basePeriod: number, octaves: number, rand: () => number, stretchY = 1): Float32Array {
  const out = new Float32Array(size * size);
  let amp = 1;
  let period = basePeriod;
  for (let o = 0; o < octaves && period <= size / 4; o++) {
    const n = tileGradientNoise(size, period, rand, stretchY);
    for (let i = 0; i < out.length; i++) out[i]! += n[i]! * amp;
    amp *= 0.5;
    period *= 2;
  }
  return out;
}

function normalise(field: Float32Array, spread = 2.2): void {
  let mean = 0;
  for (const v of field) mean += v;
  mean /= field.length;
  let variance = 0;
  for (const v of field) variance += (v - mean) ** 2;
  const sd = Math.sqrt(variance / field.length) || 1;
  for (let i = 0; i < field.length; i++) {
    field[i] = Math.min(1, Math.max(0, ((field[i]! - mean) / (sd * spread)) * 0.5 + 0.5));
  }
}

export function surfaceNoiseTexture(): DataTexture {
  if (surfaceNoise) return surfaceNoise;
  const size = 256;
  const rand = rng(0x5f4e);
  const r = gradientFbm(size, 3, 5, rand);
  const g = gradientFbm(size, 6, 4, rand);
  const b = gradientFbm(size, 16, 3, rand);
  const a = gradientFbm(size, 8, 4, rand, 6);
  for (const f of [r, g, b, a]) normalise(f);
  surfaceNoise = finishTileTexture(packRGBA(size, r, g, b, a), size);
  return surfaceNoise;
}

export function paperTexture(): DataTexture {
  if (paper) return paper;
  const size = 512;
  const rand = rng(0x9a9e7);
  const grain = tileFbm(size, 128, 3, rand);
  const white = new Float32Array(size * size);
  for (let i = 0; i < white.length; i++) white[i] = rand();
  for (let i = 0; i < grain.length; i++) grain[i] = grain[i]! * 0.65 + white[i]! * 0.35;
  contrast(grain, 2.0);

  const fib = new Float32Array(size * size).fill(0.5);
  const strands = 520;
  for (let s = 0; s < strands; s++) {
    let x = rand() * size;
    let y = rand() * size;
    let ang = rand() * Math.PI * 2;
    const len = 18 + rand() * 90;
    const bright = rand() < 0.62;
    const strength = (bright ? 0.32 : -0.26) * (0.4 + rand() * 0.6);
    const curl = (rand() - 0.5) * 0.12;
    for (let k = 0; k < len; k++) {
      ang += curl + (rand() - 0.5) * 0.08;
      x += Math.cos(ang);
      y += Math.sin(ang);
      const fade = Math.sin((k / len) * Math.PI);
      const xi = ((Math.round(x) % size) + size) % size;
      const yi = ((Math.round(y) % size) + size) % size;
      const idx = yi * size + xi;
      fib[idx] = Math.min(1, Math.max(0, fib[idx]! + strength * fade));
    }
  }
  const mottle = tileFbm(size, 4, 4, rand);
  contrast(mottle, 2.0);
  const cloud = tileFbm(size, 16, 4, rand);
  contrast(cloud, 2.0);
  paper = finishTileTexture(packRGBA(size, grain, fib, mottle, cloud), size);
  return paper;
}
