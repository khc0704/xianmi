import {
  BufferGeometry,
  DoubleSide,
  IcosahedronGeometry,
  InstancedMesh,
  Matrix4,
  Mesh,
  Quaternion,
  Vector3,
  Euler,
  MeshStandardNodeMaterial,
  type Material,
  type Node,
} from 'three/webgpu';
import {
  and,
  attribute,
  cameraPosition,
  cameraViewMatrix,
  dot,
  float,
  length,
  max,
  mix,
  normalize,
  normalViewGeometry,
  positionLocal,
  positionWorld,
  screenCoordinate,
  sin,
  smoothstep,
  step,
  texture,
  time,
  uv,
  vec3,
  vec4,
} from 'three/tsl';
import { focusPoint, towardSun, windVector } from './context';
import { hash12 } from './tsl-utils';
import {
  bumpNormal,
  createSurfaceMaterial,
  surfaceNodes,
  surfaceNoiseAt,
  type SurfaceNodes,
} from './surfaces';
import { paintBy } from './geometry';
import { bambooGeometry, foliageAtlas, peachGeometry, pineGeometry } from './trees';
import {
  CLEAR_RADIUS,
  PLATEAU_PROPS,
  rimDistance,
  rimRadius,
  waterDistance,
} from '@xianmi/shared';
import { rng, valueNoise3 } from './random';
import type { Footprint } from './terrain';

export function blob(
  radius: number,
  scale: readonly [number, number, number],
  roughness: number,
  seed: number,
  detail = 1,
): BufferGeometry {
  const g = new IcosahedronGeometry(radius, detail);
  const pos = g.getAttribute('position');
  const p = new Vector3();
  for (let i = 0; i < pos.count; i++) {
    p.fromBufferAttribute(pos, i);
    const d = p.clone().normalize();
    const nz = valueNoise3(d.x * 2.2 + seed, d.y * 2.2, d.z * 2.2 - seed) - 0.5;
    const nz2 = valueNoise3(d.x * 5 - seed, d.y * 5, d.z * 5 + seed) - 0.5;
    const k = 1 + nz * roughness + nz2 * roughness * 0.4;
    pos.setXYZ(i, p.x * k * scale[0], p.y * k * scale[1], p.z * k * scale[2]);
  }
  g.deleteAttribute('uv');
  g.computeVertexNormals();
  return g;
}

function rockGeometry(seed: number, flat: boolean): BufferGeometry {
  const g = flat ? blob(1, [1.3, 0.5, 1.0], 0.6, seed, 1) : blob(1, [0.95, 1.1, 0.8], 0.9, seed, 1);
  g.translate(0, flat ? 0.22 : 0.45, 0);
  return paintBy(g, (p) => [0.66 + p.y * 0.05, 0.12, 0]);
}

interface Placement {
  x: number;
  y?: number;
  z: number;
  yaw: number;
  scale: number | readonly [number, number, number];
  tilt?: number;
  tiltDir?: number;
}

export interface PropPlan {
  pinesA: Placement[];
  pinesB: Placement[];
  bamboo: Placement[];
  plum: Placement[];
  rocksTall: Placement[];
  rocksFlat: Placement[];
  footprints: Footprint[];
}

export interface Keepout {
  x: number;
  z: number;
  radius: number;
}

export function planProps(keepout: Keepout[] = []): PropPlan {
  const r = rng(0x7a11);
  const plan: PropPlan = {
    pinesA: [],
    pinesB: [],
    bamboo: [],
    plum: [],
    rocksTall: [],
    rocksFlat: [],
    footprints: [],
  };
  const clearOK = (x: number, z: number, extra = 0) =>
    Math.hypot(x, z) > CLEAR_RADIUS + extra && keepout.every((k) => Math.hypot(x - k.x, z - k.z) > k.radius + extra);
  const fp = (x: number, z: number, radius: number, ao: number, moss: number) =>
    plan.footprints.push({ x, z, radius, ao, moss });

  let pines = 0;
  for (const p of PLATEAU_PROPS) {
    const place: Placement = { x: p.x, z: p.z, yaw: p.yaw, scale: p.size };
    if (p.kind === 'pine') {
      const onEdge = rimDistance(p.x, p.z) < 6;
      (pines++ % 2 ? plan.pinesB : plan.pinesA).push(onEdge ? { ...place, tilt: 0.24, tiltDir: Math.atan2(p.z, p.x) } : place);
      fp(p.x, p.z, 2.6, 0.45, 0.6);
    } else if (p.kind === 'peach') {
      plan.plum.push(place);
      fp(p.x, p.z, 2.2, 0.45, 0.6);
    } else if (p.kind === 'bamboo') {
      plan.bamboo.push(place);
      fp(p.x, p.z, 2.4, 0.45, 0.4);
    }
  }

  for (let i = 0; i < 26; i++) {
    const th = -Math.PI + r() * Math.PI * 2;
    const d = rimRadius(th) - 0.15 - r() * 0.3;
    const x = Math.cos(th) * d;
    const z = Math.sin(th) * d;
    if (!clearOK(x, z, 2) || waterDistance(x, z) < 1) continue;
    const s = 0.55 + r() * 0.9;
    (r() < 0.45 ? plan.rocksTall : plan.rocksFlat).push({ x, z, yaw: r() * 6.28, scale: s });
    fp(x, z, s * 1.3, 0.6, 0.85);
  }
  return plan;
}

function windSway(amplitude: number, freq = 1.3): Node<'vec3'> {
  const w = attribute<'vec3'>('ink', 'vec3').z;
  const p = positionLocal;
  const phase = time.mul(freq).add(p.x.mul(0.15)).add(p.z.mul(0.11));
  const s = sin(phase).mul(0.6).add(sin(phase.mul(2.3).add(1.1)).mul(0.25)).add(0.35);
  return p.add(vec3(windVector.x, 0, windVector.y).mul(s.mul(w).mul(amplitude)));
}

function instanced(geo: BufferGeometry, material: Material, list: Placement[], name: string): InstancedMesh | null {
  if (list.length === 0) {
    geo.dispose();
    return null;
  }
  const mesh = new InstancedMesh(geo, material, list.length);
  const m = new Matrix4();
  const q = new Quaternion();
  const qt = new Quaternion();
  const s = new Vector3();
  list.forEach((pl, i) => {
    q.setFromEuler(new Euler(0, pl.yaw, 0));
    if (pl.tilt && pl.tiltDir !== undefined) {
      const axis = new Vector3(-Math.sin(pl.tiltDir), 0, Math.cos(pl.tiltDir)).normalize();
      qt.setFromAxisAngle(axis, -pl.tilt);
      q.premultiply(qt);
    }
    if (typeof pl.scale === 'number') s.setScalar(pl.scale);
    else s.set(pl.scale[0], pl.scale[1], pl.scale[2]);
    m.compose(new Vector3(pl.x, pl.y ?? 0, pl.z), q, s);
    mesh.setMatrixAt(i, m);
  });
  mesh.instanceMatrix.needsUpdate = true;
  mesh.computeBoundingSphere();
  mesh.name = name;
  return mesh;
}

export interface Props {
  meshes: (Mesh | InstancedMesh)[];
  dispose(): void;
}

const inkAttr = () => attribute<'vec3'>('ink', 'vec3');

function treeMaterial(name: string, bark: SurfaceNodes, positionNode: Node<'vec3'>, tint: Node<'vec3'>): MeshStandardNodeMaterial {
  const m = new MeshStandardNodeMaterial();
  m.name = name;
  m.side = DoubleSide;
  m.positionNode = positionNode;
  const ink = inkAttr();
  const isCard = step(0.5, ink.y);
  const leaf = texture(foliageAtlas(), uv());
  const variation = mix(float(0.82), float(1.12), surfaceNoiseAt(positionWorld.xz.mul(0.07), 'r'));
  const toSun = max(dot(normalize(positionWorld.sub(cameraPosition)), towardSun), 0);
  const glow = toSun.mul(toSun).mul(toSun).mul(0.55).add(1);
  const leafColor = leaf.rgb.mul(tint).mul(mix(float(0.5), float(1.15), ink.x)).mul(variation).mul(glow);
  m.colorNode = mix(bark.color.mul(1.45), leafColor, isCard);
  m.roughnessNode = mix(bark.roughness, float(0.7), isCard);
  m.metalnessNode = float(0);
  const sunView = cameraViewMatrix.mul(vec4(towardSun, 0)).xyz;
  const leafNormal = normalize(normalViewGeometry.add(sunView.mul(0.35)));
  m.normalNode = mix(bumpNormal(bark.height, 0.04), leafNormal, isCard);
  const solid = leaf.a.greaterThan(mix(float(0.2), float(0.55), hash12(screenCoordinate.xy.floor()))).or(isCard.lessThan(0.5));
  m.maskNode = and(solid, revealFocus());
  m.maskShadowNode = leaf.a.greaterThan(0.4).or(isCard.lessThan(0.5));
  return m;
}

function revealFocus(): Node<'bool'> {
  const target = focusPoint.add(vec3(0, 1, 0));
  const sight = target.sub(cameraPosition);
  const len = length(sight);
  const along = dot(positionWorld.sub(cameraPosition), sight.div(len));
  const closest = cameraPosition.add(sight.div(len).mul(along));
  const off = length(positionWorld.sub(closest));
  const inFront = step(along, len.sub(0.8));
  const ray = float(1).sub(smoothstep(0.7, 1.5, off)).mul(inFront).mul(0.9);
  const foreground = smoothstep(2.5, 5.5, positionWorld.z.sub(focusPoint.z)).mul(smoothstep(0.8, 2.2, positionWorld.y)).mul(0.5);
  return hash12(screenCoordinate.xy.floor()).greaterThan(max(ray, foreground));
}

export function buildProps(plan: PropPlan): Props {
  const pineMat = treeMaterial('pine', surfaceNodes('bark', { scale: 1.6, moss: 0.3 }), windSway(0.22, 0.9), vec3(1, 1, 1));
  const bambooMat = treeMaterial('bamboo', surfaceNodes('bamboo', { scale: 2 }), windSway(0.45, 1.4), vec3(1, 1.02, 0.95));
  const peachMat = treeMaterial('peach', surfaceNodes('bark', { scale: 2, moss: 0.15 }), windSway(0.12, 1.1), vec3(1, 1, 1));
  const rockMat = createSurfaceMaterial('rock', { name: 'rocks', scale: 1.1, moss: 0.75 });

  const meshes = [
    instanced(pineGeometry(11), pineMat, plan.pinesA, 'pines-a'),
    instanced(pineGeometry(23), pineMat, plan.pinesB, 'pines-b'),
    instanced(bambooGeometry(5), bambooMat, plan.bamboo, 'bamboo'),
    instanced(peachGeometry(7), peachMat, plan.plum, 'peach'),
    instanced(rockGeometry(3, false), rockMat, plan.rocksTall, 'rocks-tall'),
    instanced(rockGeometry(9, true), rockMat, plan.rocksFlat, 'rocks-flat'),
  ].filter((m): m is InstancedMesh => m !== null);
  for (const m of meshes) {
    m.castShadow = true;
    m.receiveShadow = true;
  }

  return {
    meshes,
    dispose: () => {
      for (const m of meshes) m.geometry.dispose();
      for (const mat of [pineMat, bambooMat, peachMat, rockMat]) mat.dispose();
    },
  };
}

