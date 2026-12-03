import type { MeshBasicNodeMaterial } from 'three/webgpu';
import {
  abs,
  cameraPosition,
  clamp,
  cross,
  exp,
  float,
  floor,
  length,
  max,
  mix,
  normalize,
  positionGeometry,
  pow,
  select,
  sin,
  smoothstep,
  step,
  texture,
  vec2,
  vec3,
  vertexStage,
} from 'three/tsl';
import { colorUniform } from './materials';
import { noiseTexture } from './textures';
import { hash11 } from './tsl-utils';
import { InstancePool, type VfxClock } from './vfx-pool';
import { VFX_HEX, createVfxMaterial, setOverAdd } from './vfx-style';

const STRIDE = 24;

export const StrokeStyle = { Bolt: 0, Crack: 1, Scorch: 2, Streak: 3 } as const;

export interface StrokeSpec {
  ax: number;
  ay: number;
  az: number;
  bx: number;
  by: number;
  bz: number;
  delay: number;
  life: number;
  widthA: number;
  widthB: number;
  seed: number;
  style: number;
  flat: number;
  reveal: number;
  intensity: number;
  opacity: number;
  r: number;
  g: number;
  b: number;
  cr: number;
  cg: number;
  cb: number;
}

export class StrokeLayer {
  readonly pool: InstancePool;
  readonly spec: StrokeSpec = {
    ax: 0,
    ay: 0,
    az: 0,
    bx: 0,
    by: 0,
    bz: 0,
    delay: 0,
    life: 0.3,
    widthA: 0.1,
    widthB: 0.1,
    seed: 0,
    style: 0,
    flat: 0,
    reveal: 0,
    intensity: 1,
    opacity: 1,
    r: 1,
    g: 1,
    b: 1,
    cr: 1,
    cg: 1,
    cb: 1,
  };

  constructor(capacity: number) {
    this.pool = new InstancePool(capacity, STRIDE);
  }

  emit(now: number): number {
    const s = this.spec;
    const slot = this.pool.alloc(now, s.delay + s.life);
    const d = this.pool.data;
    const o = slot * STRIDE;
    d[o] = s.ax;
    d[o + 1] = s.ay;
    d[o + 2] = s.az;
    d[o + 3] = now + s.delay;
    d[o + 4] = s.bx;
    d[o + 5] = s.by;
    d[o + 6] = s.bz;
    d[o + 7] = s.life;
    d[o + 8] = s.widthA;
    d[o + 9] = s.widthB;
    d[o + 10] = s.seed;
    d[o + 11] = s.style;
    d[o + 12] = s.flat;
    d[o + 13] = s.reveal;
    d[o + 14] = s.intensity;
    d[o + 15] = s.opacity;
    d[o + 16] = s.r;
    d[o + 17] = s.g;
    d[o + 18] = s.b;
    d[o + 19] = 0;
    d[o + 20] = s.cr;
    d[o + 21] = s.cg;
    d[o + 22] = s.cb;
    d[o + 23] = 0;
    return slot;
  }
}

export function createStrokeMaterial(layer: StrokeLayer, clock: VfxClock): MeshBasicNodeMaterial {
  const m = createVfxMaterial('vfx-strokes');
  const p = layer.pool;
  const s0 = p.vec4(0);
  const s1 = p.vec4(1);
  const s2 = p.vec4(2);
  const s3 = p.vec4(3);
  const s4 = p.vec4(4);
  const s5 = p.vec4(5);

  const a = s0.xyz;
  const b = s1.xyz;
  const life = max(s1.w, 1e-4);
  const ageV = clock.node.sub(s0.w);
  const alive = step(0, ageV).mul(step(ageV, life));
  const seg = b.sub(a);
  const lenV = max(length(seg), 1e-4);
  const dir = seg.div(lenV);
  const halfMax = max(s2.x, s2.y).mul(0.5);
  const u = positionGeometry.x.add(0.5);
  const alongV = mix(halfMax.negate(), lenV.add(halfMax), u);
  const pos = a.add(dir.mul(alongV));
  const sideCam = normalize(cross(dir, cameraPosition.sub(pos)).add(vec3(0, 1e-5, 0)));
  const sideFlat = normalize(cross(dir, vec3(0, 1, 0)).add(vec3(1e-5, 0, 0)));
  const side = mix(sideCam, sideFlat, s3.x);
  const widthV = mix(s2.x, s2.y, clamp(alongV.div(lenV), 0, 1));
  m.positionNode = pos.add(side.mul(positionGeometry.y.mul(widthV).mul(alive)));

  const along = vertexStage(alongV);
  const len = vertexStage(lenV);
  const width = vertexStage(widthV);
  const age = vertexStage(ageV);
  const t01 = clamp(age.div(life), 0, 1);
  const across = positionGeometry.y.mul(2);
  const seed = s2.z;
  const style = s2.w;
  const intensity = s3.z;
  const glow = s4.xyz;
  const core = s5.xyz;

  const outside = max(max(along.negate(), along.sub(len)), 0);
  const halfW = max(width.mul(0.5), 1e-4);
  const dist = length(vec2(outside.div(halfW), across));
  const revealT = select(s3.y.greaterThan(1e-4), clamp(age.div(max(s3.y, 1e-4)), 0, 1), float(1));
  const front = revealT.mul(len.add(halfW));
  const revealMask = smoothstep(front.add(0.04), front.sub(0.04), along);

  const nt = noiseTexture();
  const bristle = texture(nt, vec2(across.mul(0.55).add(seed), along.mul(0.07).add(seed.mul(0.37)))).a;
  const grain = texture(nt, vec2(along.mul(0.5).add(seed.mul(3.1)), across.mul(0.3).add(seed))).b;
  const flicker = float(0.6).add(hash11(seed.mul(13.1).add(floor(clock.node.mul(30)))).mul(0.4));
  const scorchCol = colorUniform(VFX_HEX.scorch);

  const boltHot = float(1).sub(smoothstep(0.2, 0.65, t01));
  const boltCore = smoothstep(0.14, 0.02, dist);
  const boltHalo = exp(dist.mul(dist).mul(-3.5)).mul(float(1).sub(smoothstep(0.8, 1, dist)));
  const boltTail = boltCore.mul(float(1).sub(t01)).mul(0.35);
  const deepGlow = mix(glow, glow.mul(glow), 0.5);
  const boltEmit = deepGlow
    .mul(boltHalo.mul(1.4).mul(boltHot).add(boltTail))
    .add(core.mul(boltCore.mul(1.5).mul(boltHot)))
    .mul(flicker);

  const crackGlow = float(1).sub(smoothstep(0.08, 0.5, t01));
  const crackCore = smoothstep(0.32, 0.06, dist.add(bristle.sub(0.5).mul(0.2)));
  const crackHalo = exp(dist.mul(dist).mul(-4));
  const crackEmber = crackCore.mul(float(1).sub(t01)).mul(0.5);
  const crackEmit = glow.mul(crackHalo.mul(1.2).mul(crackGlow).add(crackEmber)).add(core.mul(crackCore.mul(3).mul(crackGlow)));
  const crackA = smoothstep(0.8, 0.45, dist.add(bristle.sub(0.5).mul(0.35)))
    .mul(0.75)
    .mul(float(1).sub(smoothstep(0.55, 1, t01)));

  const press = grain.sub(0.5).mul(0.35);
  const scorchCover = smoothstep(1.0, 0.75, dist.add(press));
  const scorchDryThr = mix(float(0.2), float(0.62), smoothstep(0.3, 1, t01));
  const scorchA = scorchCover
    .mul(smoothstep(scorchDryThr, scorchDryThr.add(0.15), bristle))
    .mul(float(1).sub(smoothstep(0.6, 1, t01)));
  const glints = smoothstep(0.72, 0.9, grain).mul(scorchCover).mul(float(1).sub(smoothstep(0.15, 0.75, t01)));
  const scorchEmit = glow.mul(glints.mul(1.6)).add(core.mul(glints.mul(smoothstep(0.85, 0.95, grain)).mul(2)));

  const frac = clamp(along.div(len), 0, 1);
  const taper = max(pow(max(sin(frac.mul(Math.PI)), 0), 0.6), 0.05);
  const sd = abs(across).div(taper).add(outside.div(halfW));
  const streakFade = float(1).sub(smoothstep(0.35, 1, t01));
  const streakEmit = glow
    .mul(exp(sd.mul(sd).mul(-3)))
    .add(core.mul(smoothstep(0.35, 0.05, sd).mul(2)))
    .mul(streakFade);

  const isBolt = abs(style.sub(StrokeStyle.Bolt)).lessThan(0.5);
  const isCrack = abs(style.sub(StrokeStyle.Crack)).lessThan(0.5);
  const isScorch = abs(style.sub(StrokeStyle.Scorch)).lessThan(0.5);
  const emit = select(isBolt, boltEmit, select(isCrack, crackEmit, select(isScorch, scorchEmit, streakEmit)));
  const boltA = boltHalo.mul(0.35).mul(boltHot);
  const matterA = select(isCrack, crackA, select(isScorch, scorchA, select(isBolt, boltA, float(0))));
  const alpha = clamp(matterA.mul(s3.w).mul(revealMask), 0, 1);
  setOverAdd(m, select(isBolt, glow.mul(0.12), scorchCol), alpha, max(emit.mul(intensity).mul(revealMask), vec3(0, 0, 0)));
  return m;
}
