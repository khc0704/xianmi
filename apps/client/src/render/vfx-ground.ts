import { MeshBasicNodeMaterial, type Node } from 'three/webgpu';
import {
  abs,
  atan,
  clamp,
  cos,
  float,
  length,
  max,
  min,
  mix,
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
import { applyTransparentMRT, colorUniform, inkRamp } from './materials';
import { noiseTexture } from './textures';
import { InstancePool, type VfxClock } from './vfx-pool';

type F = Node<'float'>;

const STRIDE = 16;

export const DecalKind = { Burst: 0, Sweep: 1, Line: 2, Pool: 3, Flash: 4, Stain: 5 } as const;

export interface DecalSpec {
  x: number;
  y: number;
  z: number;
  delay: number;
  life: number;
  radius: number;
  facing: number;
  /** Sweep: arc angle (rad). Line: stroke width (m). */
  extent: number;
  kind: number;
  seed: number;
  tone: number;
  opacity: number;
  ar: number;
  ag: number;
  ab: number;
  /** Burst/Flash: accent strength. Sweep: direction (+1 / -1). Pool: grow time (s). */
  param: number;
}

export class DecalLayer {
  readonly pool: InstancePool;
  readonly spec: DecalSpec = {
    x: 0,
    y: 0.035,
    z: 0,
    delay: 0,
    life: 1,
    radius: 1,
    facing: 0,
    extent: 0,
    kind: 0,
    seed: 0,
    tone: 0.1,
    opacity: 1,
    ar: 0,
    ag: 0,
    ab: 0,
    param: 0,
  };

  constructor(capacity: number) {
    this.pool = new InstancePool(capacity, STRIDE, 2);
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
    d[o + 4] = s.radius;
    d[o + 5] = s.facing;
    d[o + 6] = s.extent;
    d[o + 7] = s.life;
    d[o + 8] = s.kind;
    d[o + 9] = s.seed;
    d[o + 10] = s.tone;
    d[o + 11] = s.opacity;
    d[o + 12] = s.ar;
    d[o + 13] = s.ag;
    d[o + 14] = s.ab;
    d[o + 15] = s.param;
    return slot;
  }
}

function is(kind: F, k: number): Node<'bool'> {
  return abs(kind.sub(k)).lessThan(0.5);
}

export function createDecalMaterial(layer: DecalLayer, clock: VfxClock): MeshBasicNodeMaterial {
  const m = new MeshBasicNodeMaterial();
  m.name = 'vfx-ground';
  m.transparent = true;
  m.depthWrite = false;
  const p = layer.pool;
  const g0 = p.vec4(0);
  const g1 = p.vec4(1);
  const g2 = p.vec4(2);
  const g3 = p.vec4(3);

  const R = g1.x;
  const facing = g1.y;
  const life = max(g1.w, 1e-4);
  const ageV = clock.node.sub(g0.w);
  const alive = step(0, ageV).mul(step(ageV, life));
  const fwd = vec2(sin(facing), cos(facing));
  const side = vec2(cos(facing), sin(facing).negate());
  const localV = positionGeometry.xy.mul(R);
  const xz = g0.xz.add(side.mul(localV.x).add(fwd.mul(localV.y)).mul(alive));
  m.positionNode = vec3(xz.x, g0.y, xz.y);

  const local = vertexStage(localV);
  const age = vertexStage(ageV);
  const t01 = clamp(age.div(life), 0, 1);
  const kind = g2.x;
  const seed = g2.y;
  const ink = inkRamp(g2.z);
  const accent = g3.xyz;
  const param = g3.w;
  const extent = g1.z;
  const nt = noiseTexture();

  const r = length(local);
  const u = r.div(R);
  const theta = atan(local.x, local.y);
  const ang01 = theta.div(6.2832).add(0.5);
  const mottle = texture(nt, local.mul(0.18).add(seed)).r;
  const fine = texture(nt, local.mul(0.9).add(seed.mul(1.9))).b;

  const burstFront = float(1).sub(pow(float(1).sub(clamp(age.div(0.22), 0, 1)), 3));
  const spikes = texture(nt, vec2(ang01.mul(5).add(seed), u.mul(0.3))).g;
  const rays = texture(nt, vec2(ang01.mul(13).add(seed.mul(1.3)), u.mul(0.5))).b;
  const band = float(1).sub(smoothstep(0, spikes.mul(0.12).add(0.06), abs(u.sub(burstFront.mul(0.84)))));
  const rayA = smoothstep(0.6, 0.78, rays).mul(step(u, burstFront)).mul(smoothstep(1.0, 0.45, u));
  const scorch = smoothstep(0.85, 0.15, u.div(max(burstFront, 0.01))).mul(mottle.mul(0.55).add(0.35));
  const burstInk = max(max(band, rayA.mul(0.9)), scorch.mul(0.8));
  const burstErode = smoothstep(0.3, 1, t01);
  const burstA = smoothstep(burstErode, burstErode.add(0.12), burstInk.mul(fine.mul(0.7).add(0.55)));
  const burstGlow = param.mul(float(1).sub(smoothstep(0.05, 0.4, age))).mul(max(band, rayA));

  const half = max(extent.mul(0.5), 1e-3);
  const s = theta.div(half);
  const sweepT = clamp(age.div(0.09), 0, 1);
  const sweepReveal = smoothstep(0.08, -0.08, s.mul(param).sub(sweepT.mul(2.2).sub(1.1)));
  const ends = clamp(float(1).sub(abs(s)), 0, 1);
  const pressure = pow(ends, 0.55);
  const rr = u.sub(0.5).div(0.5);
  const sweepBristle = texture(nt, vec2(rr.mul(1.4).add(seed), s.mul(0.08).add(seed.mul(0.7)))).a;
  const bandHalf = pressure.mul(0.42).add(mottle.sub(0.5).mul(0.12));
  const sweepCover = smoothstep(bandHalf, bandHalf.sub(0.08), abs(rr.sub(0.45)));
  const sweepDryThr = mix(float(0.25), float(0.6), smoothstep(0.2, 1, t01).add(float(1).sub(ends).mul(0.4)));
  const sweepA = sweepCover
    .mul(step(abs(s), 1))
    .mul(sweepReveal)
    .mul(smoothstep(sweepDryThr, sweepDryThr.add(0.14), sweepBristle));

  const ls = local.y.div(R);
  const lineEnds = clamp(float(1).sub(abs(ls)), 0, 1);
  const lineHalf = half.mul(pow(lineEnds, 0.45)).mul(mottle.mul(0.3).add(0.85));
  const lineBristle = texture(nt, vec2(local.x.div(half).mul(0.8).add(seed), ls.mul(0.15))).a;
  const lineReveal = smoothstep(0.06, -0.06, ls.sub(clamp(age.div(0.08), 0, 1).mul(2.2).sub(1.1)));
  const lineDry = mix(float(0.2), float(0.6), smoothstep(0.2, 1, t01).add(ls.mul(0.5).add(0.5).mul(0.35)));
  const lineA = smoothstep(lineHalf, lineHalf.mul(0.8), abs(local.x))
    .mul(lineReveal)
    .mul(smoothstep(lineDry, lineDry.add(0.14), lineBristle));

  const growT = max(param, 0.05);
  const poolFront = float(1).sub(pow(float(1).sub(clamp(age.div(growT), 0, 1)), 2)).mul(0.85);
  const poolField = poolFront.sub(u).add(mottle.sub(0.5).mul(0.28));
  const poolErode = smoothstep(0.55, 1, t01).mul(0.9);
  const poolA = smoothstep(0, 0.04, poolField).mul(
    smoothstep(poolErode, poolErode.add(0.1), fine.mul(0.8).add(0.3).sub(poolErode.mul(0.2))),
  );
  const poolRim = smoothstep(0.12, 0.0, poolField);

  const flashA = pow(clamp(float(1).sub(u), 0, 1), 2).mul(pow(float(1).sub(t01), 2)).mul(min(age.mul(40), 1));
  const flashCol = mix(colorUniform('#fffdf4'), accent, smoothstep(0.1, 0.8, u));

  const stainField = float(0.62).sub(u).add(mottle.sub(0.5).mul(0.45)).add(fine.sub(0.5).mul(0.15));
  const splat = smoothstep(0.78, 0.86, fine).mul(smoothstep(1.0, 0.6, u));
  const stainErode = smoothstep(0.4, 1, t01).mul(0.8);
  const stainA = smoothstep(stainErode.mul(0.4), stainErode.mul(0.4).add(0.04), max(stainField, splat.mul(0.2))).mul(
    float(1).sub(stainErode.mul(0.9)),
  );

  const alpha = select(
    is(kind, DecalKind.Burst),
    burstA,
    select(
      is(kind, DecalKind.Sweep),
      sweepA,
      select(
        is(kind, DecalKind.Line),
        lineA,
        select(is(kind, DecalKind.Pool), poolA, select(is(kind, DecalKind.Flash), flashA, stainA)),
      ),
    ),
  );
  const darkRim = ink.mul(0.55);
  const tint = step(1e-3, accent.x.add(accent.y).add(accent.z)).mul(0.5);
  const color = select(
    is(kind, DecalKind.Burst),
    mix(ink, accent, clamp(burstGlow, 0, 1)),
    select(
      is(kind, DecalKind.Pool),
      mix(ink, darkRim, poolRim),
      select(is(kind, DecalKind.Flash), flashCol, mix(ink, accent, tint)),
    ),
  );
  m.colorNode = color;
  m.opacityNode = clamp(alpha.mul(g2.w), 0, 1);
  applyTransparentMRT(m);
  return m;
}
