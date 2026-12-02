// Atmosphere: fade-to-paper fog, drifting mist veils (雲霧) and falling petals / leaves.
// Owner: technical artist (render team).
import {
  DynamicDrawUsage,
  InstancedBufferAttribute,
  InstancedMesh,
  Matrix4,
  MeshBasicNodeMaterial,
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
  float,
  fog,
  instanceIndex,
  instancedBufferAttribute,
  length,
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
import { focusPoint, paperUniform, windVector } from './context';
import { applyOutlineMRT, applyTransparentMRT, colorUniform, inkRamp, quantizeInk } from './materials';
import { PIGMENT_HEX, paperColor } from './palette';
import { noiseTexture } from './textures';
import { rimRadius } from './layout';
import { rng } from './random';
import { hash11 } from './tsl-utils';

// ---------------------------------------------------------------------------------------------
// Fog: everything fades into paper with distance (遠淡近濃).
// ---------------------------------------------------------------------------------------------

export interface FogKnobs {
  /** Camera distance (m) where fading starts / reaches `max`. */
  near: UniformNode<'float'>;
  far: UniformNode<'float'>;
  max: UniformNode<'float'>;
}

export function applyInkFog(scene: Scene): FogKnobs {
  scene.background = paperColor.clone();
  const knobs: FogKnobs = { near: uniform(32), far: uniform(330), max: uniform(0.94) };
  const dist = length(positionWorld.sub(cameraPosition));
  const f = pow(smoothstep(knobs.near, knobs.far, dist), float(0.75)).mul(knobs.max);
  scene.fogNode = fog(paperUniform, f);
  return knobs;
}

// ---------------------------------------------------------------------------------------------
// Mist veils
// ---------------------------------------------------------------------------------------------

interface Veil {
  /** Position relative to its anchor (focus for local veils, world origin for abyss veils). */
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
  const localCount = Math.max(2, Math.round(count * 0.35));
  for (let i = 0; i < count; i++) {
    const local = i < localCount;
    if (local) {
      // Low veils drifting over the meadow between camera and ground.
      veils.push({
        x: (r() - 0.5) * 90,
        y: 4 + r() * 5,
        z: (r() - 0.5) * 60,
        size: 16 + r() * 18,
        speed: 0.6 + r() * 0.6,
        alpha: 0.6 + r() * 0.3,
        local: true,
      });
    } else {
      // Cloud sea: big veils over the abyss around the plateau.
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
  // Keep the player readable: thin out right around the focus and in front of the camera.
  const toFocus = length(positionWorld.xz.sub(focusPoint.xz));
  const nearFocus = mix(float(1), smoothstep(2.5, 8, toFocus), smoothstep(-2, 2, positionWorld.y));
  const nearCam = smoothstep(4, 12, length(positionWorld.sub(cameraPosition)));
  // 烘雲托月: a white cloud core, bounded by a faint ink wash so it reads even over bare paper.
  const shaped = n.mul(radial.mul(0.6).add(0.4)).sub(float(1).sub(radial).mul(0.25));
  const core = smoothstep(0.4, 0.62, shaped);
  const rim = smoothstep(0.3, 0.4, shaped).mul(float(1).sub(core));
  const fade = data.x.mul(nearCam).mul(nearFocus);
  m.colorNode = mix(paperUniform, inkRamp(float(0.74)), clamp(rim.mul(1.4), 0, 1));
  m.opacityNode = clamp(core.mul(0.92).add(rim.mul(0.3)).mul(fade), 0, 1);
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
        // Wrap local veils in a 90 x 60 m window around the focus.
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
          // Abyss veils circle slowly around the plateau instead of drifting away.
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

// ---------------------------------------------------------------------------------------------
// Falling petals (梅花) and leaves — fully GPU-animated, no per-frame CPU work.
// ---------------------------------------------------------------------------------------------

export interface Petals {
  mesh: InstancedMesh;
  dispose(): void;
}

function petalGeometry(): BufferGeometry {
  // A small teardrop petal in the XZ plane, slightly cupped.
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

/** Petals live in a box around the camera focus and wrap, so the effect follows the player. */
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
  // Wrap into the box anchored at the focus (box spans z from focus-28 to focus+12: the camera sits
  // ~13 m south of the focus, so petals never fly into the lens).
  const anchor = vec3(focusPoint.x.sub(box.x.mul(0.5)), float(0), focusPoint.z.sub(28));
  const rel = mod(raw.sub(anchor), box);
  const worldPos = anchor.add(rel);
  const size = h3.mul(0.07).add(0.12);
  const spin = vec3(t.mul(h1.mul(2).add(1.2)), t.mul(h2.mul(1.5).add(0.6)), t.mul(h3.mul(2.2).add(0.9)));
  const local = rotate(positionGeometry.mul(size), spin);
  // Fade in / out at the top and bottom of the box by shrinking.
  const edgeFade = smoothstep(0, 0.6, rel.y).mul(smoothstep(box.y, box.y.sub(1.5), rel.y));
  m.positionNode = worldPos.add(local.mul(edgeFade));

  // 75 % plum petals (朱砂 over paper), 25 % ink leaves.
  const isLeaf = smoothstep(0.74, 0.76, h4);
  const petalV = quantizeInk(h2.mul(0.1).add(0.86), 0.2).q;
  const petal = mix(inkRamp(petalV), colorUniform(PIGMENT_HEX.cinnabar), h1.mul(0.3).add(0.42));
  const leaf = inkRamp(h3.mul(0.25).add(0.12));
  m.colorNode = mix(petal, leaf, isLeaf);
  applyOutlineMRT(m, 0);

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
