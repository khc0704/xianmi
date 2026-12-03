import { DataTexture, LinearMipmapLinearFilter, LinearFilter, NoColorSpace, RGBAFormat, RepeatWrapping, UnsignedByteType, type Node } from 'three/webgpu';
import {
  cameraPosition,
  cameraViewMatrix,
  clamp,
  dot,
  exp,
  float,
  max,
  mix,
  normalize,
  positionWorld,
  pow,
  reflect,
  smoothstep,
  texture,
  time,
  vec2,
  vec3,
  vec4,
} from 'three/tsl';
import { towardSun } from './context';
import { colorUniform } from './materials';
import { worldColor } from './palette';
import { rng } from './random';
import { skyReflection } from './sky';
import { surfaceNoiseAt } from './surfaces';

type FloatNode = Node<'float'>;
type Vec2Node = Node<'vec2'>;
type Vec3Node = Node<'vec3'>;

const RIPPLE_SIZE = 128;
let rippleTex: DataTexture | null = null;

function rippleTexture(): DataTexture {
  if (rippleTex) return rippleTex;
  const r = rng(0x5eed);
  const waves: { kx: number; ky: number; amp: number; phase: number }[] = [];
  while (waves.length < 28) {
    const kx = Math.round((r() * 2 - 1) * 9);
    const ky = Math.round((r() * 2 - 1) * 9);
    const k = Math.hypot(kx, ky);
    if (k < 1.5) continue;
    waves.push({ kx, ky, amp: Math.pow(k, -1.6), phase: r() * Math.PI * 2 });
  }
  const n = RIPPLE_SIZE;
  const dx = new Float32Array(n * n);
  const dy = new Float32Array(n * n);
  let peak = 0;
  for (const w of waves) {
    const fx = (2 * Math.PI * w.kx) / n;
    const fy = (2 * Math.PI * w.ky) / n;
    for (let y = 0; y < n; y++) {
      for (let x = 0; x < n; x++) {
        const c = Math.cos(fx * x + fy * y + w.phase) * w.amp * 2 * Math.PI;
        dx[y * n + x]! += c * w.kx;
        dy[y * n + x]! += c * w.ky;
      }
    }
  }
  for (let i = 0; i < n * n; i++) peak = Math.max(peak, Math.abs(dx[i]!), Math.abs(dy[i]!));
  const data = new Uint8Array(n * n * 4);
  for (let i = 0; i < n * n; i++) {
    data[i * 4] = Math.round((dx[i]! / peak) * 127.5 + 127.5);
    data[i * 4 + 1] = Math.round((dy[i]! / peak) * 127.5 + 127.5);
    data[i * 4 + 2] = 255;
    data[i * 4 + 3] = 255;
  }
  const t = new DataTexture(data, n, n, RGBAFormat, UnsignedByteType);
  t.colorSpace = NoColorSpace;
  t.wrapS = RepeatWrapping;
  t.wrapT = RepeatWrapping;
  t.magFilter = LinearFilter;
  t.minFilter = LinearMipmapLinearFilter;
  t.generateMipmaps = true;
  t.needsUpdate = true;
  rippleTex = t;
  return t;
}

const slope = (uv: Vec2Node): Vec2Node => texture(rippleTexture(), uv).xy.mul(2).sub(1);

export interface RippleField {
  slope: Vec2Node;
  calm: FloatNode;
}

export function rippleField(flow: Vec2Node, strength: FloatNode | number = 1): RippleField {
  const p = positionWorld.xz;
  const drift = flow.mul(time);
  const a = slope(p.sub(drift).mul(0.16));
  const q = vec2(p.x.mul(0.8).sub(p.y.mul(0.6)), p.x.mul(0.6).add(p.y.mul(0.8)));
  const b = slope(q.sub(drift.mul(1.35)).mul(0.41).add(vec2(0.31, 0.77)));
  const calm = surfaceNoiseAt(p.sub(drift.mul(0.5)).mul(0.045), 'r');
  const k = (typeof strength === 'number' ? float(strength) : strength).mul(mix(float(0.55), float(1.1), calm));
  return { slope: a.mul(0.6).add(b.mul(0.4)).mul(k), calm };
}

export interface RiverInput {
  distance: FloatNode;
  flow: Vec2Node;
  ripple: RippleField;
  bed: Vec3Node;
  obstacles?: FloatNode;
}

export interface RiverShading {
  cover: FloatNode;
  wetBank: FloatNode;
  color: Vec3Node;
  roughness: FloatNode;
  normalView: Vec3Node;
  glint: Vec3Node;
}

const RIVER_ABSORB = vec3(1.9, 0.85, 0.8);
const RIPPLE_SLOPE = 0.2;
const GLINT_SLOPE = 0.5;
const REFLECTION_GAIN = 1.7;

export function riverShading(input: RiverInput): RiverShading {
  const { distance: wd, flow, ripple } = input;
  const inside = clamp(wd.negate(), 0, 8);
  const depth = smoothstep(0, 2.2, inside).mul(2.4).add(inside.mul(0.05));
  const cover = float(1).sub(smoothstep(-0.12, 0.03, wd));
  const wetBank = float(1).sub(smoothstep(0, 0.7, wd)).mul(0.85);

  const transmit = exp(RIVER_ABSORB.mul(depth).negate());
  const deep = colorUniform(worldColor('riverDeep'));
  const shallowTint = colorUniform(worldColor('riverShallow'));
  const bed = input.bed.mul(mix(vec3(1), shallowTint, smoothstep(0, 0.5, depth)));
  const body = mix(deep, bed, transmit);

  const calmEdge = smoothstep(0, 0.6, inside).mul(0.7).add(0.3);
  const s = ripple.slope.mul(RIPPLE_SLOPE).mul(calmEdge);
  const nWorld = normalize(vec3(s.x.negate(), 1, s.y.negate()));
  const view = normalize(positionWorld.sub(cameraPosition));
  const r = reflect(view, nWorld);
  const facing = clamp(dot(view.negate(), nWorld), 0, 1);
  const grazing = float(1).sub(facing);
  const fresnel = grazing.mul(grazing).mul(grazing).mul(grazing).mul(grazing).mul(0.98).add(0.02).mul(REFLECTION_GAIN).min(1);
  let color: Vec3Node = mix(body, skyReflection(r), fresnel);

  const p = positionWorld.xz;
  const t = time;
  const edge = float(1).sub(smoothstep(0, 0.7, inside));
  const churn = surfaceNoiseAt(p.sub(flow.mul(t.mul(1.1))).mul(0.9), 'b')
    .mul(0.6)
    .add(surfaceNoiseAt(p.sub(flow.mul(t.mul(0.7))).mul(2.3).add(vec2(0.4, 0.1)), 'g').mul(0.4));
  const obstacles = input.obstacles ?? float(0);
  const foamSource = clamp(edge.mul(0.35).add(obstacles), 0, 1);
  const foam = smoothstep(0.55, 0.9, churn.add(foamSource.mul(0.5)).sub(0.2)).mul(foamSource).mul(0.6);
  color = mix(color, colorUniform(worldColor('riverFoam')), foam);

  const sg = ripple.slope.mul(GLINT_SLOPE).mul(calmEdge);
  const rg = reflect(view, normalize(vec3(sg.x.negate(), 1, sg.y.negate())));
  const sparkle = pow(max(dot(rg, towardSun), 0.0001), float(260));
  const glint = colorUniform(worldColor('sun')).mul(sparkle.mul(6).mul(float(1).sub(foam)).mul(cover));

  return {
    cover,
    wetBank,
    color,
    roughness: mix(float(0.045), float(0.55), foam),
    normalView: normalize(cameraViewMatrix.mul(vec4(nWorld, 0)).xyz),
    glint,
  };
}
