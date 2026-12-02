import type { MeshBasicNodeMaterial, Node } from 'three/webgpu';
import {
  abs,
  atan,
  clamp,
  cos,
  dot,
  exp,
  float,
  floor,
  fwidth,
  length,
  max,
  min,
  mix,
  normalize,
  positionGeometry,
  pow,
  select,
  sin,
  smoothstep,
  step,
  texture,
  uv,
  vec2,
  vec3,
  vertexStage,
} from 'three/tsl';
import { noiseTexture } from './textures';
import { hash11 } from './tsl-utils';
import { InstancePool, type CameraBasis, type VfxClock } from './vfx-pool';
import { createVfxMaterial, setOverAdd } from './vfx-style';

type F = Node<'float'>;
type V2 = Node<'vec2'>;
type V3 = Node<'vec3'>;

const STRIDE = 28;

export const MatterShape = { Smoke: 0, Chip: 1, Ghost: 2 } as const;
export const GlowShape = { Spark: 0, Mote: 1, Flash: 2, Ring: 3, Rune: 4, Shard: 5 } as const;

export interface SpriteSpec {
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  delay: number;
  life: number;
  size0: number;
  size1: number;
  gravity: number;
  drag: number;
  rot: number;
  spin: number;
  seed: number;
  shape: number;
  r: number;
  g: number;
  b: number;
  opacity: number;
  stretch: number;
  orbit: number;
  emission: number;
  param: number;
  cr: number;
  cg: number;
  cb: number;
  flicker: number;
}

export function blankSprite(): SpriteSpec {
  return {
    x: 0,
    y: 0,
    z: 0,
    vx: 0,
    vy: 0,
    vz: 0,
    delay: 0,
    life: 1,
    size0: 1,
    size1: 1,
    gravity: 0,
    drag: 0,
    rot: 0,
    spin: 0,
    seed: 0,
    shape: 0,
    r: 1,
    g: 1,
    b: 1,
    opacity: 1,
    stretch: 0,
    orbit: 0,
    emission: 1,
    param: 0,
    cr: 1,
    cg: 1,
    cb: 1,
    flicker: 0,
  };
}

export class SpriteLayer {
  readonly pool: InstancePool;
  /** Reusable spec: fill it, then call `emit`. */
  readonly spec = blankSprite();

  constructor(capacity: number) {
    this.pool = new InstancePool(capacity, STRIDE);
  }

  emit(now: number): number {
    const s = this.spec;
    const slot = this.pool.alloc(now, s.delay + s.life);
    const d = this.pool.data;
    const o = slot * STRIDE;
    d[o] = s.x;
    d[o + 1] = s.y;
    d[o + 2] = s.z;
    d[o + 3] = now + s.delay;
    d[o + 4] = s.vx;
    d[o + 5] = s.vy;
    d[o + 6] = s.vz;
    d[o + 7] = s.life;
    d[o + 8] = s.size0;
    d[o + 9] = s.size1;
    d[o + 10] = s.gravity;
    d[o + 11] = s.drag;
    d[o + 12] = s.rot;
    d[o + 13] = s.spin;
    d[o + 14] = s.seed;
    d[o + 15] = s.shape;
    d[o + 16] = s.r;
    d[o + 17] = s.g;
    d[o + 18] = s.b;
    d[o + 19] = s.opacity;
    d[o + 20] = s.stretch;
    d[o + 21] = s.orbit;
    d[o + 22] = s.emission;
    d[o + 23] = s.param;
    d[o + 24] = s.cr;
    d[o + 25] = s.cg;
    d[o + 26] = s.cb;
    d[o + 27] = s.flicker;
    return slot;
  }

  moveOrigin(slot: number, x: number, y: number, z: number): void {
    const d = this.pool.data;
    const o = slot * STRIDE;
    d[o] = x;
    d[o + 1] = y;
    d[o + 2] = z;
    this.pool.touch(slot);
  }
}

interface SpriteVaryings {
  t01: F;
  age: F;
  c: V2;
  seed: F;
  shape: F;
  color: V3;
  opacity: F;
  emission: F;
  param: F;
  core: V3;
  flicker: F;
}

function buildVertex(
  layer: SpriteLayer,
  clock: VfxClock,
  cam: CameraBasis,
  material: MeshBasicNodeMaterial,
  uprightShape: number,
): SpriteVaryings {
  const p = layer.pool;
  const a0 = p.vec4(0);
  const a1 = p.vec4(1);
  const a2 = p.vec4(2);
  const a3 = p.vec4(3);
  const a4 = p.vec4(4);
  const a5 = p.vec4(5);
  const a6 = p.vec4(6);

  const origin = a0.xyz;
  const vel = a1.xyz;
  const life = max(a1.w, 1e-4);
  const age = clock.node.sub(a0.w);
  const alive = step(0, age).mul(step(age, life));
  const t01 = clamp(age.div(life), 0, 1);

  const gravity = a2.z;
  const drag = max(a2.w, 1e-3);
  const decay = exp(drag.negate().mul(age));
  const flight = origin
    .add(vel.mul(float(1).sub(decay).div(drag)))
    .sub(vec3(0, gravity.mul(0.5).mul(age).mul(age), 0));
  const groundY = float(0.04);
  const landed = step(flight.y, groundY).mul(step(1e-3, gravity));
  const ballPos = vec3(flight.x, max(flight.y, groundY), flight.z);
  const ballVel = vel.mul(decay).sub(vec3(0, gravity.mul(age), 0)).mul(float(1).sub(landed));

  const theta = vel.z.add(vel.y.mul(age));
  const orbitPos = origin.add(vec3(cos(theta).mul(vel.x), sin(theta.mul(2)).mul(0.05), sin(theta).mul(vel.x)));
  const orbitVel = vec3(sin(theta).negate(), 0, cos(theta)).mul(vel.x.mul(vel.y));
  const orbit = a5.y;
  const pos = mix(ballPos, orbitPos, orbit);
  const curVel = mix(ballVel, orbitVel, orbit);

  const vr = dot(curVel, cam.right);
  const vu = dot(curVel, cam.up);
  const speed = length(vec2(vr, vu));
  const stretchK = a5.x;
  const useVel = step(0.05, speed).mul(step(1e-4, stretchK));
  const rot = a3.x.add(a3.y.mul(age));
  const axis = normalize(mix(vec2(cos(rot), sin(rot)), vec2(vr, vu).div(max(speed, 1e-4)), useVel));
  const stretch = float(1).add(min(stretchK.mul(speed), 4));

  const grow = float(1).sub(pow(float(1).sub(t01), 2));
  const size = mix(a2.x, a2.y, grow).mul(alive);
  const g = positionGeometry.xy;
  const lx = g.x.mul(size).mul(stretch);
  const ly = g.y.mul(size);
  const off = axis.mul(lx).add(vec2(axis.y.negate(), axis.x).mul(ly));

  const upright = step(abs(a3.w.sub(uprightShape)), 0.5);
  const upAxis = mix(cam.up, vec3(0, 1, 0), upright);
  material.positionNode = pos.add(cam.right.mul(off.x)).add(upAxis.mul(off.y));

  return {
    t01: vertexStage(t01),
    age: vertexStage(age),
    c: uv().mul(2).sub(1),
    seed: a3.z,
    shape: a3.w,
    color: a4.xyz,
    opacity: a4.w,
    emission: a5.z,
    param: a5.w,
    core: a6.xyz,
    flicker: a6.w,
  };
}

function isShape(shape: F, k: number): Node<'bool'> {
  return abs(shape.sub(k)).lessThan(0.5);
}

function segDist(p: V2, ax: number, ay: number, bx: number, by: number): F {
  const a = vec2(ax, ay);
  const ba = vec2(bx - ax, by - ay);
  const pa = p.sub(a);
  const h = clamp(dot(pa, ba).div(dot(ba, ba)), 0, 1);
  return length(pa.sub(ba.mul(h)));
}

export function createMatterSpriteMaterial(layer: SpriteLayer, clock: VfxClock, cam: CameraBasis): MeshBasicNodeMaterial {
  const m = createVfxMaterial('vfx-matter');
  const v = buildVertex(layer, clock, cam, m, MatterShape.Ghost);
  const { c, t01, seed } = v;
  const nt = noiseTexture();
  const r = length(c);
  const nBroad = texture(nt, c.mul(0.16).add(vec2(seed, seed.mul(1.7)))).r;
  const nFine = texture(nt, c.mul(0.42).add(vec2(seed.mul(2.3), seed.mul(0.6)))).b;

  const smokeField = float(1).sub(r.mul(1.05)).add(nBroad.sub(0.5).mul(0.9)).add(nFine.sub(0.5).mul(0.3));
  const smokeThr = t01.mul(0.55).add(0.04);
  const smokeA = smoothstep(smokeThr, smokeThr.add(0.5), smokeField).mul(0.82);
  const smokeShade = float(0.72).add(c.y.mul(0.5).add(0.5).mul(0.45)).add(nFine.sub(0.5).mul(0.25));
  const smokeEmit = smoothstep(0.8, 0.93, nFine)
    .mul(smoothstep(smokeThr.add(0.1), smokeThr.add(0.45), smokeField))
    .mul(float(1).sub(t01))
    .mul(2.2);

  let chipD: F = float(-1);
  for (let i = 0; i < 5; i++) {
    const ang = seed.mul(6.283).add((i * 6.283) / 5).add(hash11(seed.mul(17.3).add(i * 3.1)).sub(0.5).mul(0.9));
    const h = hash11(seed.mul(9.1).add(i * 1.7)).mul(0.3).add(0.55);
    chipD = max(chipD, dot(c, vec2(cos(ang), sin(ang))).sub(h));
  }
  const chipAA = max(fwidth(chipD), 1e-3);
  const chipA = clamp(float(0.5).sub(chipD.div(chipAA)), 0, 1).mul(float(1).sub(smoothstep(0.75, 1, t01)));
  const chipLit = smoothstep(-0.1, 0.25, dot(c, vec2(-0.6, 0.8)).add(hash11(seed.mul(5.3)).sub(0.5).mul(0.6)));
  const chipEdge = smoothstep(-0.16, -0.04, chipD);
  const chipShade = mix(float(0.5), float(1.15), chipLit).mul(float(1).sub(chipEdge.mul(0.45)));
  const chipEmit = chipEdge.mul(float(1).sub(t01));

  const headD = length(c.sub(vec2(0, 0.66))).sub(0.15);
  const bodyW = mix(float(0.15), float(0.42), smoothstep(0.5, -0.95, c.y)).add(
    smoothstep(0.28, 0.0, abs(c.y.sub(0.22))).mul(0.12),
  );
  const bodyD = max(abs(c.x).sub(bodyW), max(c.y.sub(0.48), float(-0.95).sub(c.y)));
  const figD = min(headD, bodyD);
  const streak = texture(nt, vec2(c.y.mul(1.6).add(seed), c.x.mul(0.12).add(seed.mul(0.3)))).a;
  const figMask = smoothstep(0.06, -0.06, figD.add(streak.sub(0.5).mul(0.25)));
  const figFade = pow(float(1).sub(t01), 1.3);
  const figRim = smoothstep(-0.12, -0.02, figD).mul(figMask);
  const ghostA = figMask.mul(0.32).mul(figFade);
  const ghostEmit = figMask.mul(mix(float(0.35), float(1), smoothstep(0.35, 0.65, streak))).add(figRim).mul(figFade);

  const shape = v.shape;
  const isSmoke = isShape(shape, MatterShape.Smoke);
  const isChip = isShape(shape, MatterShape.Chip);
  const alpha = select(isSmoke, smokeA, select(isChip, chipA, ghostA));
  const shade = select(isSmoke, smokeShade, select(isChip, chipShade, float(1)));
  const emitMask = select(isSmoke, smokeEmit, select(isChip, chipEmit, ghostEmit));
  const a = clamp(alpha.mul(v.opacity).mul(smoothstep(0, 0.04, v.age)), 0, 1);
  setOverAdd(m, v.color.mul(shade), a, v.core.mul(emitMask.mul(v.emission)).mul(smoothstep(0, 0.04, v.age)));
  return m;
}

export function createGlowSpriteMaterial(layer: SpriteLayer, clock: VfxClock, cam: CameraBasis): MeshBasicNodeMaterial {
  const m = createVfxMaterial('vfx-glow');
  const v = buildVertex(layer, clock, cam, m, -10);
  const { c, t01, seed } = v;
  const glow = v.color;
  const core = v.core;
  const twinkle = hash11(seed.mul(31.7).add(floor(clock.node.mul(22))));
  const flick = mix(float(1), twinkle.mul(0.75).add(0.25), v.flicker);
  const r = length(c);

  const taper = max(float(1).sub(c.x.mul(c.x)), 0.04);
  const w = abs(c.y).div(taper);
  const sparkHalo = pow(clamp(float(1).sub(w), 0, 1), 1.6);
  const sparkCore = smoothstep(0.38, 0.08, w).mul(taper);
  const sparkFade = float(1).sub(pow(t01, 2));
  const spark = glow.mul(sparkHalo.mul(0.9)).add(core.mul(sparkCore.mul(2.6))).mul(sparkFade);

  const moteHalo = pow(clamp(float(1).sub(r), 0, 1), 2.4);
  const moteCore = smoothstep(0.28, 0.0, r);
  const moteFade = smoothstep(0, 0.12, t01).mul(float(1).sub(smoothstep(0.55, 1, t01)));
  const mote = glow.mul(moteHalo.mul(0.8)).add(core.mul(moteCore.mul(2.4))).mul(moteFade);

  const flashHalo = pow(clamp(float(1).sub(r), 0, 1), 2.2);
  const flashCore = pow(clamp(float(1).sub(r.mul(1.6)), 0, 1), 3);
  const flash = glow.mul(flashHalo).add(core.mul(flashCore.mul(2.2))).mul(pow(float(1).sub(t01), 2));

  const nt = noiseTexture();
  const ang = atan(c.y, c.x);
  const ringN = texture(nt, vec2(ang.mul(0.32).add(seed), seed.mul(0.5))).g;
  const ringW = float(0.05).add(float(1).sub(t01).mul(0.06));
  const ringX = r.sub(0.8).div(ringW);
  const ringBand = exp(ringX.mul(ringX).negate()).mul(ringN.mul(0.7).add(0.55));
  const ring = glow.mul(ringBand).add(core.mul(pow(ringBand, 3).mul(1.6))).mul(pow(float(1).sub(t01), 1.4));

  const ringD = abs(r.sub(0.74)).add(texture(nt, vec2(ang.mul(0.4).add(seed), r.mul(0.3))).g.sub(0.5).mul(0.06));
  const glyphD = min(
    min(segDist(c, 0.12, 0.56, -0.2, 0.04), segDist(c, -0.2, 0.04, 0.16, -0.02)),
    segDist(c, 0.16, -0.02, -0.1, -0.56),
  );
  let dotsD: F = float(9);
  for (let i = 0; i < 3; i++) {
    const a = 2.2 + i * 0.7;
    const d = length(c.sub(vec2(Math.cos(a) * 0.74, Math.sin(a) * 0.74))).sub(0.1);
    dotsD = min(dotsD, select(v.param.greaterThan(i + 0.5), d, float(9)));
  }
  const runeD = min(min(ringD.sub(0.035), glyphD.sub(0.05)), dotsD);
  const runeHalo = exp(max(runeD, 0).mul(14).negate());
  const runeCore = smoothstep(0.02, -0.02, runeD);
  const runeFade = smoothstep(0, 0.08, t01).mul(float(1).sub(smoothstep(0.55, 1, t01)));
  const runeFlash = float(1).add(smoothstep(0.25, 0.0, t01).mul(1.5));
  const rune = glow.mul(runeHalo.mul(0.9)).add(core.mul(runeCore.mul(1.8))).mul(runeFade).mul(runeFlash);

  const shardD = abs(c.x).mul(0.75).add(abs(c.y).mul(1.7));
  const shardBody = smoothstep(1.0, 0.85, shardD);
  const shardCore = smoothstep(0.55, 0.1, shardD);
  const shardFade = float(1).sub(smoothstep(0.5, 1, t01));
  const shard = glow.mul(shardBody.mul(0.85)).add(core.mul(shardCore.mul(2))).mul(shardFade);

  const shape = v.shape;
  const emit = select(
    isShape(shape, GlowShape.Spark),
    spark,
    select(
      isShape(shape, GlowShape.Mote),
      mote,
      select(
        isShape(shape, GlowShape.Flash),
        flash,
        select(isShape(shape, GlowShape.Ring), ring, select(isShape(shape, GlowShape.Rune), rune, shard)),
      ),
    ),
  );
  setOverAdd(m, vec3(0, 0, 0), float(0), max(emit.mul(v.emission).mul(flick), vec3(0, 0, 0)));
  return m;
}
