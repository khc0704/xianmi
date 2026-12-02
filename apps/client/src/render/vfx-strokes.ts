import { MeshBasicNodeMaterial } from 'three/webgpu';
import {
  abs,
  cameraPosition,
  clamp,
  cross,
  float,
  floor,
  length,
  max,
  mix,
  normalize,
  positionGeometry,
  pow,
  select,
  smoothstep,
  step,
  texture,
  vec2,
  vec3,
  vertexStage,
} from 'three/tsl';
import { applyTransparentMRT, colorUniform, inkRamp } from './materials';
import { INK_HEX, PIGMENT_HEX } from './palette';
import { noiseTexture } from './textures';
import { hash11 } from './tsl-utils';
import { InstancePool, type VfxClock } from './vfx-pool';

const STRIDE = 16;

export const StrokeStyle = { Lightning: 0, Brush: 1, Crack: 2 } as const;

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
  tone: number;
  opacity: number;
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
    tone: 0.1,
    opacity: 1,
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
    d[o + 14] = s.tone;
    d[o + 15] = s.opacity;
    return slot;
  }
}

export function createStrokeMaterial(layer: StrokeLayer, clock: VfxClock): MeshBasicNodeMaterial {
  const m = new MeshBasicNodeMaterial();
  m.name = 'vfx-strokes';
  m.transparent = true;
  m.depthWrite = false;
  const p = layer.pool;
  const s0 = p.vec4(0);
  const s1 = p.vec4(1);
  const s2 = p.vec4(2);
  const s3 = p.vec4(3);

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
  const sideCam = normalize(cross(dir, cameraPosition.sub(pos)));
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

  const outside = max(max(along.negate(), along.sub(len)), 0);
  const halfW = max(width.mul(0.5), 1e-4);
  const dist = length(vec2(outside.div(halfW), across));
  const revealT = select(s3.y.greaterThan(1e-4), clamp(age.div(max(s3.y, 1e-4)), 0, 1), float(1));
  const front = revealT.mul(len.add(halfW));
  const revealMask = smoothstep(front.add(0.04), front.sub(0.04), along);

  const nt = noiseTexture();
  const bristle = texture(nt, vec2(across.mul(0.55).add(seed), along.mul(0.07).add(seed.mul(0.37)))).a;
  const edgeN = texture(nt, vec2(along.mul(0.11).add(seed.mul(1.3)), seed)).g;

  const gold = colorUniform(PIGMENT_HEX.gamboge);
  const white = colorUniform('#fffdf4');
  const ink = colorUniform(INK_HEX[0]);
  const flicker = float(0.65).add(hash11(seed.mul(13.1).add(floor(clock.node.mul(30)))).mul(0.35));

  const hot = float(1).sub(smoothstep(0.18, 0.5, t01));
  const boltCover = smoothstep(1.0, 0.82, dist);
  const boltGold = smoothstep(0.66, 0.42, dist);
  const boltCore = smoothstep(0.3, 0.1, dist);
  const scar = smoothstep(0.5, 0.3, dist.add(bristle.sub(0.5).mul(0.6))).mul(float(1).sub(smoothstep(0.45, 1, t01)));
  const boltA = max(boltCover.mul(hot).mul(flicker), scar.mul(0.85));
  const boltCol = mix(mix(ink, gold, boltGold.mul(hot)), white, boltCore.mul(hot));

  const press = edgeN.sub(0.5).mul(0.35);
  const brushCover = smoothstep(1.0, 0.82, dist.add(press));
  const dryThr = mix(float(0.18), float(0.62), clamp(along.div(len), 0, 1).mul(0.5).add(smoothstep(0.3, 1, t01)));
  const dry = smoothstep(dryThr, dryThr.add(0.12), bristle);
  const brushA = brushCover.mul(mix(float(1), dry, 0.85));
  const brushCol = inkRamp(s3.z);

  const crackGlow = float(1).sub(smoothstep(0.1, 0.55, t01));
  const crackCover = smoothstep(1.0, 0.7, dist.add(bristle.sub(0.5).mul(0.25)));
  const crackGold = smoothstep(0.6, 0.25, dist).mul(crackGlow);
  const crackA = crackCover.mul(float(1).sub(pow(smoothstep(0.5, 1, t01), 1.5)));
  const crackCol = mix(mix(inkRamp(s3.z), gold, crackGold), white, smoothstep(0.25, 0.05, dist).mul(crackGlow));

  const isBolt = abs(style.sub(StrokeStyle.Lightning)).lessThan(0.5);
  const isBrush = abs(style.sub(StrokeStyle.Brush)).lessThan(0.5);
  const alpha = select(isBolt, boltA, select(isBrush, brushA.mul(float(1).sub(smoothstep(0.55, 1, t01))), crackA));
  m.colorNode = select(isBolt, boltCol, select(isBrush, brushCol, crackCol));
  m.opacityNode = clamp(alpha.mul(revealMask).mul(s3.w), 0, 1);
  applyTransparentMRT(m);
  return m;
}
