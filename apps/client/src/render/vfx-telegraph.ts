import { MeshBasicNodeMaterial, type Node } from 'three/webgpu';
import {
  abs,
  clamp,
  cos,
  dot,
  float,
  fwidth,
  length,
  max,
  min,
  mix,
  positionGeometry,
  select,
  sign,
  sin,
  smoothstep,
  step,
  texture,
  vec2,
  vec3,
  vertexStage,
} from 'three/tsl';
import type { GroundShape } from '@xianmi/shared';
import { applyTransparentMRT, colorUniform } from './materials';
import { INK_HEX, PIGMENT_HEX } from './palette';
import { noiseTexture } from './textures';
import { InstancePool, type VfxClock } from './vfx-pool';

type F = Node<'float'>;
type V2 = Node<'vec2'>;

const STRIDE = 12;
const MARGIN = 0.08;
const FLASH = 0.09;
const FADE = 0.16;
const TELEGRAPH_Y = 0.05;

export const TelegraphTiming = { flash: FLASH, fade: FADE } as const;

const Kind = { circle: 0, arc: 1, rect: 2 } as const;

export class TelegraphLayer {
  readonly pool: InstancePool;
  private readonly casters: (string | null)[];

  constructor(capacity: number) {
    this.pool = new InstancePool(capacity, STRIDE, 2);
    this.casters = new Array<string | null>(capacity).fill(null);
  }

  show(now: number, caster: string, shape: GroundShape, duration: number, seed: number): void {
    this.cancel(caster, now);
    const slot = this.pool.alloc(now, duration + FLASH + FADE);
    this.casters[slot] = caster;
    const d = this.pool.data;
    const o = slot * STRIDE;
    let kind: number = Kind.circle;
    let a = 0;
    let b = 0;
    let facing = 0;
    if (shape.kind === 'circle') {
      a = shape.radius;
    } else if (shape.kind === 'arc') {
      facing = shape.facing;
      a = shape.radius;
      b = shape.angle;
      kind = shape.angle >= Math.PI * 2 - 1e-3 ? Kind.circle : Kind.arc;
    } else {
      facing = shape.facing;
      kind = Kind.rect;
      a = shape.length;
      b = shape.width;
    }
    d[o] = shape.x;
    d[o + 1] = shape.z;
    d[o + 2] = facing;
    d[o + 3] = now;
    d[o + 4] = kind;
    d[o + 5] = a;
    d[o + 6] = b;
    d[o + 7] = duration;
    d[o + 8] = 1e9;
    d[o + 9] = seed;
    d[o + 10] = 0;
    d[o + 11] = 0;
  }

  /** Fade out any live telegraph of `caster` (interrupted cast). */
  cancel(caster: string, now: number): void {
    const d = this.pool.data;
    for (let slot = 0; slot < this.casters.length; slot++) {
      if (this.casters[slot] !== caster) continue;
      this.casters[slot] = null;
      if (!this.pool.isAlive(slot, now)) continue;
      const o = slot * STRIDE;
      const end = d[o + 3]! + d[o + 7]!;
      if (now >= end) continue;
      d[o + 8] = now;
      this.pool.extend(slot, now + FADE);
      this.pool.touch(slot);
    }
  }

  activeCount(now: number): number {
    let n = 0;
    for (let slot = 0; slot < this.casters.length; slot++) if (this.pool.isAlive(slot, now)) n++;
    return n;
  }
}

function sdPie(p: V2, halfAngle: F, radius: F): F {
  const c = vec2(sin(halfAngle), cos(halfAngle));
  const q = vec2(abs(p.x), p.y);
  const l = length(q).sub(radius);
  const m = length(q.sub(c.mul(clamp(dot(q, c), 0, radius))));
  return max(l, m.mul(sign(c.y.mul(q.x).sub(c.x.mul(q.y)))));
}

function sdBox(p: V2, half: V2): F {
  const d = abs(p).sub(half);
  return length(max(d, vec2(0, 0))).add(min(max(d.x, d.y), 0));
}

export function createTelegraphMaterial(layer: TelegraphLayer, clock: VfxClock): MeshBasicNodeMaterial {
  const m = new MeshBasicNodeMaterial();
  m.name = 'vfx-telegraph';
  m.transparent = true;
  m.depthWrite = false;
  const p = layer.pool;
  const t0 = p.vec4(0);
  const t1 = p.vec4(1);
  const t2 = p.vec4(2);

  const kind = t1.x;
  const isCircle = abs(kind.sub(Kind.circle)).lessThan(0.5);
  const isArc = abs(kind.sub(Kind.arc)).lessThan(0.5);
  const isRect = abs(kind.sub(Kind.rect)).lessThan(0.5);
  const A = t1.y;
  const B = t1.z;
  const duration = max(t1.w, 1e-3);
  const ageV = clock.node.sub(t0.w);
  const endAt = t2.x;
  const lifeEnd = min(duration.add(FLASH + FADE), endAt.sub(t0.w).add(FADE));
  const alive = step(0, ageV).mul(step(ageV, lifeEnd));
  const halfExt = select(isRect, vec2(B.mul(0.5), A.mul(0.5)), vec2(A, A)).add(MARGIN);
  const facing = t0.z;
  const fwd = vec2(sin(facing), cos(facing));
  const side = vec2(cos(facing), sin(facing).negate());
  const localV = positionGeometry.xy.mul(halfExt);
  const xz = t0.xy.add(side.mul(localV.x).add(fwd.mul(localV.y)).mul(alive));
  m.positionNode = vec3(xz.x, TELEGRAPH_Y, xz.y);

  const local = vertexStage(localV);
  const age = vertexStage(ageV);
  const world = vertexStage(xz);
  const seed = t2.y;

  const dCircle = length(local).sub(A);
  const dArc = sdPie(local, B.mul(0.5), A);
  const dRect = sdBox(local, vec2(B.mul(0.5), A.mul(0.5)));
  const d = select(isCircle, dCircle, select(isArc, dArc, dRect));
  const aa = max(fwidth(d), 0.004);
  const inside = clamp(float(0.5).sub(d.div(aa)), 0, 1);

  const nt = noiseTexture();
  const pressure = texture(nt, world.mul(0.33).add(seed)).g;
  const dryN = texture(nt, world.mul(1.4).add(seed.mul(0.7))).b;
  const mottle = texture(nt, world.mul(0.12).add(seed.mul(0.3))).r;
  const edgeW = pressure.mul(0.12).add(0.08);
  const edge = inside.mul(smoothstep(edgeW.negate().sub(0.04), edgeW.negate(), d));
  const edgeA = edge.mul(mix(float(0.6), float(1), smoothstep(0.32, 0.6, dryN)));

  const progress = clamp(age.div(duration), 0, 1);
  const growCoord = select(isRect, local.y.add(A.mul(0.5)).div(max(A, 1e-3)), length(local).div(max(A, 1e-3)));
  const wobble = mottle.sub(0.5).mul(0.05);
  const fillFront = progress;
  const fill = inside.mul(smoothstep(fillFront.add(0.012), fillFront.sub(0.012), growCoord.add(wobble)));
  const frontLine = inside
    .mul(float(1).sub(smoothstep(0.0, 0.03, abs(growCoord.add(wobble).sub(fillFront)))))
    .mul(step(progress, 0.999));
  const wash = inside.mul(mottle.mul(0.07).add(0.09));

  const sinceEnd = age.sub(duration);
  const flash = smoothstep(0, FLASH * 0.4, sinceEnd).mul(float(1).sub(smoothstep(FLASH, FLASH + FADE, sinceEnd)));
  const expiry = float(1).sub(smoothstep(FLASH, FLASH + FADE, sinceEnd));
  const cancelFade = float(1).sub(clamp(clock.node.sub(endAt).div(FADE), 0, 1));
  const fadeIn = smoothstep(0, 0.06, age);

  const body = max(max(edgeA.mul(0.95), fill.mul(0.3).add(wash)), frontLine.mul(0.55));
  const alpha = max(body, inside.mul(flash).mul(0.55)).mul(expiry).mul(cancelFade).mul(fadeIn);

  const cinnabar = colorUniform(PIGMENT_HEX.cinnabar);
  const deep = mix(cinnabar.mul(0.62), colorUniform(INK_HEX[1]), 0.25);
  const color = mix(mix(cinnabar, deep, max(edge, frontLine.mul(0.7))), colorUniform('#f4d9c8'), flash.mul(0.5));
  m.colorNode = color;
  m.opacityNode = clamp(alpha, 0, 1);
  applyTransparentMRT(m);
  return m;
}
