import { MeshBasicNodeMaterial, type Node } from 'three/webgpu';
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
import { applyTransparentMRT, colorUniform } from './materials';
import { INK_HEX, PIGMENT_HEX } from './palette';
import { noiseTexture } from './textures';
import { hash11 } from './tsl-utils';
import { InstancePool, type CameraBasis, type VfxClock } from './vfx-pool';

type F = Node<'float'>;
type V2 = Node<'vec2'>;

const STRIDE = 24;

export const InkShape = { Blot: 0, Smoke: 1, Chip: 2, Figure: 3 } as const;

export const LightShape = { Spark: 0, Rune: 1, Flash: 2 } as const;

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
  wet: number;
  param: number;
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
    r: 0,
    g: 0,
    b: 0,
    opacity: 1,
    stretch: 0,
    orbit: 0,
    wet: 0,
    param: 0,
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
    d[o + 22] = s.wet;
    d[o + 23] = s.param;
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
  color: Node<'vec3'>;
  opacity: F;
  wet: F;
  param: F;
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
  const groundY = float(0.03);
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
  const stretch = float(1).add(min(stretchK.mul(speed), 3.5));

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
    wet: a5.z,
    param: a5.w,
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

export function createInkSpriteMaterial(layer: SpriteLayer, clock: VfxClock, cam: CameraBasis): MeshBasicNodeMaterial {
  const m = new MeshBasicNodeMaterial();
  m.name = 'vfx-ink-sprites';
  m.transparent = true;
  m.depthWrite = false;
  const v = buildVertex(layer, clock, cam, m, InkShape.Figure);
  const { c, t01, seed } = v;
  const nt = noiseTexture();
  const r = length(c);
  const nBroad = texture(nt, c.mul(0.16).add(vec2(seed, seed.mul(1.7)))).r;
  const nFine = texture(nt, c.mul(0.42).add(vec2(seed.mul(2.3), seed.mul(0.6)))).b;
  const late = smoothstep(0.45, 1, t01);

  const blotField = float(1).sub(r).add(nBroad.sub(0.5).mul(0.6)).add(nFine.sub(0.5).mul(0.22));
  const blotThr = late.mul(0.75);
  const blotA = smoothstep(blotThr, blotThr.add(0.07), blotField.mul(mix(float(1), nFine.mul(1.7), late)));
  const blotRim = smoothstep(0.24, 0.02, blotField.sub(blotThr)).mul(v.wet);

  const smokeField = float(1).sub(r.mul(1.08)).add(nBroad.sub(0.5).mul(0.95)).add(nFine.sub(0.5).mul(0.3));
  const smokeThr = t01.mul(0.62).add(0.03);
  const smokeA = smoothstep(smokeThr, smokeThr.add(0.22), smokeField).mul(0.82);
  const smokeRim = smoothstep(smokeThr.add(0.2), smokeThr.add(0.04), smokeField).mul(v.wet);

  let chipD: F = float(-1);
  for (let i = 0; i < 5; i++) {
    const ang = seed.mul(6.283).add((i * 6.283) / 5).add(hash11(seed.mul(17.3).add(i * 3.1)).sub(0.5).mul(0.9));
    const h = hash11(seed.mul(9.1).add(i * 1.7)).mul(0.3).add(0.55);
    chipD = max(chipD, dot(c, vec2(cos(ang), sin(ang))).sub(h));
  }
  const chipAA = max(fwidth(chipD), 1e-3);
  const chipA = clamp(float(0.5).sub(chipD.div(chipAA)), 0, 1).mul(float(1).sub(smoothstep(0.75, 1, t01)));
  const chipLit = step(0.12, dot(c, vec2(-0.6, 0.8)).add(hash11(seed.mul(5.3)).sub(0.5).mul(0.6)));
  const chipEdge = smoothstep(-0.2, -0.08, chipD);

  const headD = length(c.sub(vec2(0, 0.66))).sub(0.15);
  const bodyW = mix(float(0.15), float(0.42), smoothstep(0.5, -0.95, c.y)).add(
    smoothstep(0.28, 0.0, abs(c.y.sub(0.22))).mul(0.12),
  );
  const bodyD = max(abs(c.x).sub(bodyW), max(c.y.sub(0.48), float(-0.95).sub(c.y)));
  const figD = min(headD, bodyD);
  const streak = texture(nt, vec2(c.y.mul(1.6).add(seed), c.x.mul(0.12).add(seed.mul(0.3)))).a;
  const figA = smoothstep(0.05, -0.05, figD.add(streak.sub(0.5).mul(0.3)))
    .mul(mix(float(0.45), float(1), smoothstep(0.3, 0.6, streak)))
    .mul(pow(float(1).sub(t01), 1.4));

  const shape = v.shape;
  const alpha = select(
    isShape(shape, InkShape.Blot),
    blotA,
    select(isShape(shape, InkShape.Smoke), smokeA, select(isShape(shape, InkShape.Chip), chipA, figA)),
  );
  const darkInk = colorUniform(INK_HEX[1]);
  const base = v.color;
  const paper = colorUniform(INK_HEX[5]);
  const blotCol = mix(base, base.mul(0.5), blotRim);
  const smokeCol = mix(mix(base, base.mul(0.55), smokeRim), paper, t01.mul(0.45));
  const chipCol = mix(mix(base.mul(0.55), base, chipLit), darkInk, chipEdge);
  const color = select(
    isShape(shape, InkShape.Blot),
    blotCol,
    select(isShape(shape, InkShape.Smoke), smokeCol, select(isShape(shape, InkShape.Chip), chipCol, base)),
  );
  m.colorNode = color;
  m.opacityNode = clamp(alpha.mul(v.opacity).mul(smoothstep(0, 0.04, v.age)), 0, 1);
  applyTransparentMRT(m);
  return m;
}

export function createLightSpriteMaterial(
  layer: SpriteLayer,
  clock: VfxClock,
  cam: CameraBasis,
): MeshBasicNodeMaterial {
  const m = new MeshBasicNodeMaterial();
  m.name = 'vfx-light-sprites';
  m.transparent = true;
  m.depthWrite = false;
  const v = buildVertex(layer, clock, cam, m, -10);
  const { c, t01, seed } = v;
  const gold = colorUniform(PIGMENT_HEX.gamboge);
  const white = colorUniform('#fffdf4');
  const ink = colorUniform(INK_HEX[0]);
  const flicker = float(0.7).add(hash11(seed.mul(31.7).add(floor(clock.node.mul(24)))).mul(0.3));

  const taper = max(float(1).sub(c.x.mul(c.x)), 0.04);
  const w = abs(c.y).div(taper);
  const sparkCover = smoothstep(1.0, 0.8, w);
  const sparkGold = smoothstep(0.72, 0.5, w);
  const sparkCore = smoothstep(0.36, 0.14, w);
  const sparkFade = float(1).sub(pow(t01, 2)).mul(flicker);
  const sparkCol = mix(mix(ink, v.color, sparkGold), white, sparkCore);

  const r = length(c);
  const nt = noiseTexture();
  const ringN = texture(nt, vec2(atan(c.y, c.x).mul(0.4).add(seed), r.mul(0.3))).g;
  const ringD = abs(r.sub(0.74)).add(ringN.sub(0.5).mul(0.08));
  const glyphD = min(
    min(segDist(c, 0.12, 0.56, -0.2, 0.04), segDist(c, -0.2, 0.04, 0.16, -0.02)),
    segDist(c, 0.16, -0.02, -0.1, -0.56),
  );
  const stacks = v.param;
  let dotsD: F = float(9);
  for (let i = 0; i < 3; i++) {
    const a = 2.2 + i * 0.7;
    const d = length(c.sub(vec2(Math.cos(a) * 0.74, Math.sin(a) * 0.74))).sub(0.11);
    dotsD = min(dotsD, select(stacks.greaterThan(i + 0.5), d, float(9)));
  }
  const runeD = min(min(ringD.sub(0.05), glyphD.sub(0.07)), dotsD);
  const runeCover = smoothstep(0.1, 0.05, runeD);
  const runeGold = smoothstep(0.03, -0.01, runeD);
  const runeCore = smoothstep(-0.02, -0.05, min(glyphD.sub(0.07), dotsD));
  const runeFlash = smoothstep(0.2, 0.0, t01);
  const runeCol = mix(mix(ink, v.color, runeGold), white, max(runeCore, runeFlash.mul(runeGold)));
  const runeFade = float(1).sub(smoothstep(0.55, 1, t01));

  const flashA = pow(clamp(float(1).sub(r), 0, 1), 1.6).mul(pow(float(1).sub(t01), 2));
  const flashCol = mix(white, v.color, smoothstep(0.1, 0.9, r));

  const shape = v.shape;
  const alpha = select(
    isShape(shape, LightShape.Spark),
    sparkCover.mul(sparkFade),
    select(isShape(shape, LightShape.Rune), runeCover.mul(runeFade), flashA),
  );
  m.colorNode = select(
    isShape(shape, LightShape.Spark),
    sparkCol,
    select(isShape(shape, LightShape.Rune), runeCol, flashCol),
  );
  m.opacityNode = clamp(alpha.mul(v.opacity), 0, 1);
  applyTransparentMRT(m);
  return m;
}
