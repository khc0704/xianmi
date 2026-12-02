import type { MeshBasicNodeMaterial, Node } from 'three/webgpu';
import {
  abs,
  atan,
  clamp,
  cos,
  exp,
  float,
  floor,
  fract,
  length,
  log,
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
import { colorUniform } from './materials';
import { noiseTexture } from './textures';
import { hash11 } from './tsl-utils';
import { InstancePool, type VfxClock } from './vfx-pool';
import { VFX_HEX, createVfxMaterial, setOverAdd } from './vfx-style';

type F = Node<'float'>;
type V2 = Node<'vec2'>;

const STRIDE = 16;
const TAU = 6.28318;

export const DecalKind = { Burst: 0, Ring: 1, Sweep: 2, Line: 3, Portal: 4, Flash: 5, Mark: 6, Sigil: 7 } as const;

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
  intensity: number;
  opacity: number;
  r: number;
  g: number;
  b: number;
  /** Sweep: direction (+1 / -1). Portal: grow time (s). */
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
    intensity: 1,
    opacity: 1,
    r: 1,
    g: 1,
    b: 1,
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
    d[o + 10] = s.intensity;
    d[o + 11] = s.opacity;
    d[o + 12] = s.r;
    d[o + 13] = s.g;
    d[o + 14] = s.b;
    d[o + 15] = s.param;
    return slot;
  }
}

const GLYPH_CELLS = 24;

function is(kind: F, k: number): Node<'bool'> {
  return abs(kind.sub(k)).lessThan(0.5);
}

function band(x: F, centre: F | number, width: F | number): F {
  const d = x.sub(centre).div(width);
  return exp(d.mul(d).negate());
}

function easeOut(x: F): F {
  return float(1).sub(pow(float(1).sub(clamp(x, 0, 1)), 3));
}

function lineDist(p: V2, angle: F, offset: F): F {
  return abs(p.x.mul(cos(angle)).add(p.y.mul(sin(angle))).sub(offset));
}

export function createDecalMaterial(layer: DecalLayer, clock: VfxClock): MeshBasicNodeMaterial {
  const m = createVfxMaterial('vfx-ground');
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
  const intensity = g2.z;
  const matterOpacity = g2.w;
  const glow = g3.xyz;
  const core = mix(glow, vec3(1, 1, 1), 0.5);
  const param = g3.w;
  const extent = g1.z;
  const nt = noiseTexture();

  const r = length(local);
  const u = r.div(R);
  const theta = atan(local.x, local.y);
  const ang01 = theta.div(TAU).add(0.5);
  const mottle = texture(nt, local.mul(0.18).add(seed)).r;
  const fine = texture(nt, local.mul(0.9).add(seed.mul(1.9))).b;
  const speck = texture(nt, local.mul(2.3).add(seed.mul(0.7))).b;

  const burstFront = easeOut(age.div(0.2));
  const spikes = texture(nt, vec2(ang01.mul(5).add(seed), u.mul(0.3))).g;
  const rays = texture(nt, vec2(ang01.mul(13).add(seed.mul(1.3)), u.mul(0.5))).b;
  const scorchField = burstFront.mul(0.9).sub(u).add(spikes.sub(0.5).mul(0.25)).add(mottle.sub(0.5).mul(0.2));
  const scorchDisc = smoothstep(0, 0.12, scorchField);
  const burstRim = band(u, burstFront.mul(0.9), min(float(0.07), float(0.2).div(R))).mul(float(1).sub(smoothstep(0.12, 0.55, age)));
  const burstA = max(scorchDisc.mul(fine.mul(0.35).add(0.35)), burstRim.mul(0.5)).mul(float(1).sub(smoothstep(0.5, 1, t01)));
  const burstRays = smoothstep(0.62, 0.8, rays)
    .mul(step(u, burstFront))
    .mul(float(1).sub(u))
    .mul(float(1).sub(smoothstep(0.04, 0.32, age)));
  const burstEmbers = smoothstep(0.8, 0.93, speck).mul(scorchDisc).mul(float(1).sub(smoothstep(0.15, 0.85, t01)));
  const burstEmit = glow
    .mul(burstRim.mul(1.1).add(burstRays.mul(0.9)).add(burstEmbers.mul(1.4)))
    .add(core.mul(pow(burstRim, 3).mul(0.5)));

  const ringFront = easeOut(t01.mul(1.4));
  const ringBand = band(u, ringFront.mul(0.95), ringFront.mul(0.25).add(0.18).div(R)).mul(spikes.mul(0.6).add(0.7));
  const ringFade = pow(float(1).sub(t01), 1.5);
  const ringEmit = glow.mul(ringBand.mul(1.2)).add(core.mul(pow(ringBand, 3).mul(0.4))).mul(ringFade);
  const ringA = ringBand.mul(0.4).mul(ringFade);

  const half = max(extent.mul(0.5), 1e-3);
  const s = theta.div(half);
  const sweepT = clamp(age.div(0.09), 0, 1);
  const sweepReveal = smoothstep(0.08, -0.08, s.mul(param).sub(sweepT.mul(2.2).sub(1.1)));
  const ends = clamp(float(1).sub(abs(s)), 0, 1);
  const rr = u.sub(0.5).div(0.5);
  const streaks = texture(nt, vec2(rr.mul(1.4).add(seed), s.mul(0.08).add(seed.mul(0.7)))).a;
  const bandHalf = pow(ends, 0.55).mul(0.38).add(mottle.sub(0.5).mul(0.1));
  const sweepCover = smoothstep(bandHalf, bandHalf.sub(0.12), abs(rr.sub(0.45)));
  const sweepMask = sweepCover
    .mul(step(abs(s), 1))
    .mul(sweepReveal)
    .mul(streaks.mul(0.6).add(0.45))
    .mul(float(1).sub(smoothstep(0.3, 1, t01)));
  const sweepEmit = glow.mul(sweepMask).add(core.mul(pow(sweepMask, 3).mul(0.8)));

  const ls = local.y.div(R);
  const lineEnds = clamp(float(1).sub(abs(ls)), 0, 1);
  const lineHalf = half.mul(pow(lineEnds, 0.45)).mul(mottle.mul(0.3).add(0.85));
  const lineStreaks = texture(nt, vec2(local.x.div(half).mul(0.8).add(seed), ls.mul(0.15))).a;
  const lineReveal = smoothstep(0.06, -0.06, ls.sub(clamp(age.div(0.08), 0, 1).mul(2.2).sub(1.1)));
  const lineMask = smoothstep(lineHalf.add(0.02), lineHalf.mul(0.3), abs(local.x))
    .mul(lineReveal)
    .mul(lineStreaks.mul(0.6).add(0.45))
    .mul(float(1).sub(smoothstep(0.3, 1, t01)));
  const lineEmit = glow.mul(lineMask).add(core.mul(pow(lineMask, 3).mul(0.8)));

  const growT = max(param, 0.05);
  const portalR = easeOut(age.div(growT)).mul(0.88);
  const spiral = ang01.add(log(max(u, 0.03)).mul(0.28)).sub(age.mul(0.35));
  const arms = texture(nt, vec2(spiral.mul(3), u.mul(0.6).add(seed))).r;
  const portalField = portalR.sub(u).add(mottle.sub(0.5).mul(0.18));
  const portalDisc = smoothstep(0, 0.1, portalField);
  const portalFade = float(1).sub(smoothstep(0.55, 1, t01));
  const portalA = portalDisc.mul(arms.mul(0.45).add(0.5)).mul(smoothstep(1.05, 0.2, u)).mul(portalFade);
  const portalRim = band(u, portalR, 0.06).mul(portalFade);
  const portalArms = smoothstep(0.62, 0.85, arms).mul(portalDisc).mul(portalFade).mul(0.35);
  const portalEmit = glow.mul(portalRim.mul(1.4).add(portalArms)).add(core.mul(pow(portalRim, 3).mul(0.3)));

  const flashFall = clamp(float(1).sub(u), 0, 1);
  const flashFade = pow(float(1).sub(t01), 2).mul(min(age.mul(40), 1));
  const flashEmit = glow.mul(pow(flashFall, 2)).add(core.mul(pow(flashFall, 6).mul(1.5))).mul(flashFade);

  const markField = float(0.62).sub(u).add(mottle.sub(0.5).mul(0.45)).add(fine.sub(0.5).mul(0.15));
  const markDisc = smoothstep(0, 0.06, markField);
  const markA = markDisc.mul(0.55).mul(float(1).sub(smoothstep(0.45, 1, t01)));
  const markEmit = glow.mul(smoothstep(0.82, 0.95, speck).mul(markDisc).mul(1.4)).mul(float(1).sub(smoothstep(0.1, 0.7, t01)));

  const spin = age.mul(0.7).add(param);
  const sigilReveal = smoothstep(0, 0.25, age);
  const sigilP = vec2(local.x.div(R), local.y.div(R));
  const sa = theta.add(spin);
  const rings = max(max(band(u, 0.96, 0.012), band(u, 0.86, 0.009)), band(u, 0.52, 0.01));
  const tickF = fract(sa.mul(36 / TAU));
  const ticks = smoothstep(0.09, 0.03, min(tickF, float(1).sub(tickF))).mul(step(0.87, u)).mul(step(u, 0.95));
  const cellA = sa.mul(GLYPH_CELLS / TAU);
  const cu = fract(cellA);
  const cv = u.sub(0.64).div(0.15);
  const bits = hash11(floor(cellA).add(seed.mul(97)));
  const bit = (k: number): F => step(0.5, fract(bits.mul(2 ** k)));
  const stroke = (d: F): F => smoothstep(0.09, 0.04, d);
  const glyphInk = max(
    max(stroke(abs(cu.sub(0.5))), stroke(abs(cv.sub(0.2))).mul(bit(1))),
    max(max(stroke(abs(cv.sub(0.5))).mul(bit(2)), stroke(abs(cv.sub(0.82))).mul(bit(3))), stroke(abs(cu.sub(cv))).mul(bit(4))),
  );
  const glyphs = glyphInk
    .mul(step(0, cv))
    .mul(step(cv, 1))
    .mul(step(0.18, cu))
    .mul(step(cu, 0.82))
    .mul(step(0.25, bits));
  let hexD: F = float(9);
  for (let k = 0; k < 6; k++) hexD = min(hexD, lineDist(sigilP, spin.negate().add((k * Math.PI) / 3), float(0.26)));
  const hex = smoothstep(0.014, 0.0, hexD).mul(step(u, 0.52));
  const sigilMask = max(max(rings, ticks.mul(0.8)), max(glyphs.mul(0.9), hex)).mul(step(u, sigilReveal));
  const sigilFade = smoothstep(0, 0.15, age).mul(float(1).sub(smoothstep(0.82, 1, t01)));
  const sigilFlare = float(1).add(smoothstep(0.7, 0.95, t01).mul(0.6));
  const sigilEmit = glow.mul(sigilMask.mul(1.3)).add(core.mul(pow(sigilMask, 2).mul(0.3))).mul(sigilFade).mul(sigilFlare);
  const ringShadow = max(max(band(u, 0.96, 0.03), band(u, 0.86, 0.024)), band(u, 0.52, 0.026));
  const sigilA = max(sigilMask.mul(0.85), ringShadow.mul(0.4).mul(step(u, sigilReveal))).mul(sigilFade);

  const emit = select(
    is(kind, DecalKind.Burst),
    burstEmit,
    select(
      is(kind, DecalKind.Ring),
      ringEmit,
      select(
        is(kind, DecalKind.Sweep),
        sweepEmit,
        select(
          is(kind, DecalKind.Line),
          lineEmit,
          select(
            is(kind, DecalKind.Portal),
            portalEmit,
            select(is(kind, DecalKind.Flash), flashEmit, select(is(kind, DecalKind.Mark), markEmit, sigilEmit)),
          ),
        ),
      ),
    ),
  );
  const alpha = select(
    is(kind, DecalKind.Burst),
    burstA,
    select(
      is(kind, DecalKind.Ring),
      ringA,
      select(
        is(kind, DecalKind.Portal),
        portalA,
        select(is(kind, DecalKind.Mark), markA, select(is(kind, DecalKind.Sigil), sigilA, float(0))),
      ),
    ),
  );
  const matter = select(
    is(kind, DecalKind.Portal),
    colorUniform(VFX_HEX.miasma),
    select(is(kind, DecalKind.Sigil).or(is(kind, DecalKind.Ring)), glow.mul(0.08), colorUniform(VFX_HEX.scorch)),
  );
  setOverAdd(m, matter, clamp(alpha.mul(matterOpacity), 0, 1), max(emit.mul(intensity), vec3(0, 0, 0)));
  return m;
}
