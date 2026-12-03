import {
  DynamicDrawUsage,
  InstancedBufferAttribute,
  InstancedMesh,
  Matrix4,
  Mesh,
  MeshBasicNodeMaterial,
  MeshStandardNodeMaterial,
  PlaneGeometry,
  Quaternion,
  Vector3,
  BufferGeometry,
  BufferAttribute,
  DoubleSide,
  type Scene,
  type UniformNode,
} from 'three/webgpu';
import {
  cameraPosition,
  clamp,
  dot,
  exp,
  float,
  fog,
  instanceIndex,
  instancedBufferAttribute,
  length,
  max,
  mix,
  mod,
  positionGeometry,
  positionWorld,
  pow,
  rotate,
  smoothstep,
  sin,
  cos,
  texture,
  time,
  uniform,
  uv,
  vec2,
  vec3,
} from 'three/tsl';
import { focusPoint, towardSun, windVector } from './context';
import { applyTransparentMRT, colorUniform } from './materials';
import { worldColor } from './palette';
import { hazeColor, skyBackgroundNode } from './sky';
import { bumpNormal, surfaceNoiseAt } from './surfaces';
import { noiseTexture } from './textures';
import { rimRadius } from '@xianmi/shared';
import { rng } from './random';
import { hash11 } from './tsl-utils';

export interface FogKnobs {
  near: UniformNode<'float'>;
  far: UniformNode<'float'>;
  max: UniformNode<'float'>;
  cloudTop: UniformNode<'float'>;
  cloudBottom: UniformNode<'float'>;
  sunScatter: UniformNode<'float'>;
}

export function applyWorldFog(scene: Scene): FogKnobs {
  scene.backgroundNode = skyBackgroundNode();
  const knobs: FogKnobs = {
    near: uniform(22),
    far: uniform(380),
    max: uniform(0.85),
    cloudTop: uniform(-10),
    cloudBottom: uniform(-34),
    sunScatter: uniform(0.45),
  };
  const toFrag = positionWorld.sub(cameraPosition);
  const dist = length(toFrag);
  const optical = max(dist.sub(knobs.near), 0).div(knobs.far.sub(knobs.near)).mul(3);
  const distance = float(1).sub(exp(optical.negate())).mul(knobs.max);
  const height = float(1).sub(smoothstep(knobs.cloudBottom, knobs.cloudTop, positionWorld.y));
  const scatter = pow(max(dot(toFrag.div(dist), towardSun), 0), float(8)).mul(knobs.sunScatter);
  const haze = mix(hazeColor(), colorUniform(worldColor('sunGlow')), scatter);
  const cloud = colorUniform(worldColor('cloud')).mul(1.25);
  const f = float(1).sub(float(1).sub(distance).mul(float(1).sub(height)));
  scene.fogNode = fog(mix(haze, cloud, height), f);
  return knobs;
}

export interface CloudSea {
  mesh: Mesh;
  update(focus: Vector3): void;
  dispose(): void;
}

export function createCloudSea(level: number): CloudSea {
  const geo = new PlaneGeometry(1800, 1800, 1, 1);
  geo.rotateX(-Math.PI / 2);
  const m = new MeshStandardNodeMaterial();
  m.name = 'cloud-sea';
  const p = positionWorld.xz;
  const drift = vec2(windVector.x, windVector.y).mul(time).mul(0.6);
  const big = surfaceNoiseAt(p.add(drift).mul(0.0045), 'r');
  const mid = surfaceNoiseAt(p.add(drift.mul(1.4)).mul(0.013).add(vec2(0.3, 0.7)), 'g');
  const small = surfaceNoiseAt(p.sub(drift.mul(0.5)).mul(0.04), 'b');
  const billow = big.mul(0.55).add(mid.mul(0.33)).add(small.mul(0.12));
  const tops = smoothstep(0.3, 0.75, billow);
  m.colorNode = mix(colorUniform(worldColor('cloudShade')), colorUniform(worldColor('cloud')), tops.mul(0.8).add(0.2)).mul(1.15);
  m.roughnessNode = float(1);
  m.metalnessNode = float(0);
  m.normalNode = bumpNormal(billow, 14);
  const mesh = new Mesh(geo, m);
  mesh.name = 'cloud-sea';
  mesh.position.y = level;
  mesh.renderOrder = -1;
  return {
    mesh,
    update: (focus) => {
      mesh.position.x = Math.round(focus.x / 50) * 50;
      mesh.position.z = Math.round(focus.z / 50) * 50;
    },
    dispose: () => {
      geo.dispose();
      m.dispose();
    },
  };
}

interface Veil {
  x: number;
  y: number;
  z: number;
  size: number;
  speed: number;
  alpha: number;
  local: boolean;
}

export interface Mist {
  mesh: InstancedMesh;
  update(dt: number, focus: Vector3): void;
  dispose(): void;
}

export function createMist(count: number): Mist {
  const r = rng(0x3157);
  const veils: Veil[] = [];
  const localCount = 0;
  for (let i = 0; i < count; i++) {
    const local = i < localCount;
    if (local) {
      veils.push({
        x: (r() - 0.5) * 90,
        y: 5 + r() * 5,
        z: (r() - 0.5) * 60,
        size: 16 + r() * 18,
        speed: 0.6 + r() * 0.6,
        alpha: 0.22 + r() * 0.18,
        local: true,
      });
    } else {
      const th = r() * Math.PI * 2;
      const d = rimRadius(th) + 10 + r() * 90;
      veils.push({
        x: Math.cos(th) * d,
        y: -8 - r() * 45,
        z: Math.sin(th) * d,
        size: 50 + r() * 80,
        speed: 0.8 + r() * 1.0,
        alpha: 0.8 + r() * 0.2,
        local: false,
      });
    }
  }

  const geo = new PlaneGeometry(1, 1);
  geo.rotateX(-Math.PI / 2);
  const dataArr = new Float32Array(count * 2);
  veils.forEach((v, i) => {
    dataArr[i * 2] = v.alpha;
    dataArr[i * 2 + 1] = r() * 10;
  });
  const dataAttr = new InstancedBufferAttribute(dataArr, 2);
  const data = instancedBufferAttribute<'vec2'>(dataAttr, 'vec2');

  const m = new MeshBasicNodeMaterial();
  m.name = 'mist';
  m.transparent = true;
  m.depthWrite = false;
  m.side = DoubleSide;
  m.fog = false;
  const nt = noiseTexture();
  const tuv = uv();
  const drift = vec2(time.mul(0.006), time.mul(0.0025));
  const n = texture(nt, tuv.mul(0.55).add(data.y).add(drift)).r.mul(0.65).add(
    texture(nt, tuv.mul(1.3).sub(drift.mul(1.7)).add(data.y.mul(0.37))).g.mul(0.35),
  );
  const centre = tuv.sub(0.5).mul(2);
  const radial = smoothstep(1.0, 0.3, length(centre));
  const toFocus = length(positionWorld.xz.sub(focusPoint.xz));
  const nearFocus = mix(float(1), smoothstep(2.5, 8, toFocus), smoothstep(-2, 2, positionWorld.y));
  const nearCam = smoothstep(4, 12, length(positionWorld.sub(cameraPosition)));
  const shaped = n.mul(radial.mul(0.6).add(0.4)).sub(float(1).sub(radial).mul(0.25));
  const core = smoothstep(0.4, 0.62, shaped);
  const rim = smoothstep(0.3, 0.4, shaped).mul(float(1).sub(core));
  const fade = data.x.mul(nearCam).mul(nearFocus);
  const lit = mix(colorUniform(worldColor('cloudShade')), colorUniform(worldColor('cloud')), core.mul(0.7).add(n.mul(0.3)));
  m.colorNode = lit.mul(1.08);
  m.opacityNode = clamp(core.mul(0.85).add(rim.mul(0.35)).mul(fade), 0, 1);
  applyTransparentMRT(m);

  const mesh = new InstancedMesh(geo, m, count);
  mesh.instanceMatrix.setUsage(DynamicDrawUsage);
  mesh.frustumCulled = false;
  mesh.renderOrder = 10;
  mesh.name = 'mist';

  const mat = new Matrix4();
  const q = new Quaternion();
  const scl = new Vector3();
  const pos = new Vector3();
  const wind = windVector.value;
  const write = (focus: Vector3) => {
    veils.forEach((v, i) => {
      const yaw = (i * 1.7) % (Math.PI * 2);
      q.setFromAxisAngle(new Vector3(0, 1, 0), yaw);
      scl.set(v.size, 1, v.size * 0.6);
      if (v.local) {
        const wx = ((((v.x - focus.x) % 90) + 135) % 90) - 45;
        const wz = ((((v.z - focus.z) % 60) + 90) % 60) - 30;
        pos.set(focus.x + wx, v.y, focus.z + wz);
      } else {
        pos.set(v.x, v.y, v.z);
      }
      mat.compose(pos, q, scl);
      mesh.setMatrixAt(i, mat);
    });
    mesh.instanceMatrix.needsUpdate = true;
  };
  write(new Vector3());

  return {
    mesh,
    update: (dt, focus) => {
      for (const v of veils) {
        v.x += wind.x * v.speed * dt;
        v.z += wind.y * v.speed * dt;
        if (!v.local) {
          const a = Math.atan2(v.z, v.x) + dt * 0.004 * v.speed;
          const d = Math.hypot(v.x, v.z);
          v.x = Math.cos(a) * d;
          v.z = Math.sin(a) * d;
        }
      }
      write(focus);
    },
    dispose: () => {
      geo.dispose();
      m.dispose();
    },
  };
}

export interface Petals {
  mesh: InstancedMesh;
  dispose(): void;
}

function petalGeometry(): BufferGeometry {
  const pts: number[] = [0, 0, -0.5];
  const n = 7;
  for (let i = 0; i <= n; i++) {
    const a = (i / n) * Math.PI;
    const w = Math.sin(a) * 0.42;
    pts.push(Math.cos(a) * w * 0.9, Math.sin(a) * 0.06, Math.sin(a * 0.5) * 0.5 - 0.05 + (1 - Math.sin(a)) * 0.05);
  }
  const idx: number[] = [];
  for (let i = 1; i <= n; i++) idx.push(0, i, i + 1);
  const g = new BufferGeometry();
  g.setAttribute('position', new BufferAttribute(new Float32Array(pts), 3));
  const nrm = new Float32Array(pts.length);
  for (let i = 1; i < nrm.length; i += 3) nrm[i] = 1;
  g.setAttribute('normal', new BufferAttribute(nrm, 3));
  g.setIndex(idx);
  return g;
}

export function createPetals(count: number): Petals {
  const geo = petalGeometry();
  const m = new MeshBasicNodeMaterial();
  m.name = 'petals';
  m.side = DoubleSide;

  const id = float(instanceIndex);
  const h1 = hash11(id.mul(1.37).add(0.11));
  const h2 = hash11(id.mul(2.71).add(3.1));
  const h3 = hash11(id.mul(4.13).add(1.7));
  const h4 = hash11(id.mul(0.77).add(9.3));
  const box = vec3(56, 9, 40);
  const t = time.add(h4.mul(300));
  const fall = h1.mul(0.35).add(0.35);
  const windK = h2.mul(0.6).add(0.7);
  const swirl = vec3(sin(t.mul(0.9).add(h3.mul(6.28))).mul(0.8), 0, cos(t.mul(0.7).add(h1.mul(6.28))).mul(0.8));
  const p0 = vec3(h1, h2, h3).mul(box);
  const travelled = vec3(windVector.x.mul(windK).mul(t), fall.mul(t).negate(), windVector.y.mul(windK).mul(t));
  const raw = p0.add(travelled).add(swirl);
  const anchor = vec3(focusPoint.x.sub(box.x.mul(0.5)), float(0), focusPoint.z.sub(28));
  const rel = mod(raw.sub(anchor), box);
  const worldPos = anchor.add(rel);
  const size = h3.mul(0.07).add(0.12);
  const spin = vec3(t.mul(h1.mul(2).add(1.2)), t.mul(h2.mul(1.5).add(0.6)), t.mul(h3.mul(2.2).add(0.9)));
  const local = rotate(positionGeometry.mul(size), spin);
  const edgeFade = smoothstep(0, 0.6, rel.y).mul(smoothstep(box.y, box.y.sub(1.5), rel.y));
  m.positionNode = worldPos.add(local.mul(edgeFade));

  const isLeaf = smoothstep(0.84, 0.86, h4);
  const petal = mix(colorUniform(worldColor('blossomDeep')), colorUniform(worldColor('blossom')), h1.mul(0.6).add(0.3));
  const leaf = mix(colorUniform(worldColor('leaf')), colorUniform(worldColor('grassTip')), h3);
  m.colorNode = mix(petal, leaf, isLeaf).mul(h2.mul(0.25).add(0.9));

  const mesh = new InstancedMesh(geo, m, count);
  mesh.frustumCulled = false;
  mesh.name = 'petals';
  return {
    mesh,
    dispose: () => {
      geo.dispose();
      m.dispose();
    },
  };
}
