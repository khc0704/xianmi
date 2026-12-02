import { Box3, Euler, Group, InstancedMesh, Matrix4, Quaternion, Vector3, type Material, type MeshStandardMaterial } from 'three/webgpu';
import { rimRadius, waterDistance } from '@xianmi/shared';
import type { QualityTier } from '../platform/quality';
import { loadModel, type ModelId, type ModelPart } from './assets';
import type { Keepout } from './flora';
import { rng } from './random';

interface Kind {
  models: ModelId[];
  count: Record<QualityTier, number>;
  size: [number, number];
  ring: [number, number];
  sink: number;
  shadow: boolean;
}

const KINDS: Kind[] = [
  {
    models: ['rock_07', 'rock_09', 'stone_01', 'rock_moss_set_02'],
    count: { low: 22, medium: 36, high: 48 },
    size: [0.9, 2.4],
    ring: [-0.2, 1.2],
    sink: 0.18,
    shadow: true,
  },
  {
    models: ['shrub_03', 'shrub_04'],
    count: { low: 10, medium: 20, high: 28 },
    size: [1.3, 2.2],
    ring: [-0.1, 0.6],
    sink: 0.05,
    shadow: true,
  },
  {
    models: ['fern_02'],
    count: { low: 12, medium: 30, high: 44 },
    size: [0.9, 1.4],
    ring: [-0.3, 0.4],
    sink: 0,
    shadow: false,
  },
];

interface Spot {
  x: number;
  z: number;
  yaw: number;
  size: number;
}

function planKind(kind: Kind, tier: QualityTier, seed: number, keepout: Keepout[]): Spot[][] {
  const r = rng(seed);
  const perModel: Spot[][] = kind.models.map(() => []);
  const n = kind.count[tier];
  for (let i = 0, tries = 0; i < n && tries < n * 6; tries++) {
    const th = r() * Math.PI * 2 - Math.PI;
    const d = rimRadius(th) + kind.ring[0] + r() * (kind.ring[1] - kind.ring[0]);
    const x = Math.cos(th) * d;
    const z = Math.sin(th) * d;
    if (waterDistance(x, z) < 2 || keepout.some((k) => Math.hypot(k.x - x, k.z - z) < k.radius + 1.5)) continue;
    perModel[Math.floor(r() * kind.models.length)]!.push({
      x,
      z,
      yaw: r() * Math.PI * 2,
      size: kind.size[0] + r() * (kind.size[1] - kind.size[0]),
    });
    i++;
  }
  return perModel;
}

function instance(parts: ModelPart[], spots: Spot[], kind: Kind, lowTier: boolean, name: string): InstancedMesh[] {
  if (spots.length === 0 || parts.length === 0) return [];
  const box = new Box3();
  for (const p of parts) {
    p.geometry.computeBoundingBox();
    box.union(p.geometry.boundingBox!);
  }
  const size = new Vector3();
  box.getSize(size);
  const footprint = Math.max(size.x, size.z, 1e-3);
  const m = new Matrix4();
  const q = new Quaternion();
  const s = new Vector3();
  const pos = new Vector3();
  return parts.map((part, j) => {
    if (lowTier) {
      const mat = part.material as MeshStandardMaterial;
      if (mat.normalMap) {
        mat.normalMap = null;
        mat.needsUpdate = true;
      }
    }
    const mesh = new InstancedMesh(part.geometry, part.material as Material, spots.length);
    spots.forEach((spot, i) => {
      const k = spot.size / footprint;
      q.setFromEuler(new Euler(0, spot.yaw, 0));
      pos.set(spot.x, -box.min.y * k - kind.sink * spot.size, spot.z);
      mesh.setMatrixAt(i, m.compose(pos, q, s.setScalar(k)));
    });
    mesh.instanceMatrix.needsUpdate = true;
    mesh.computeBoundingSphere();
    mesh.castShadow = kind.shadow;
    mesh.receiveShadow = true;
    mesh.name = `${name}-${j}`;
    return mesh;
  });
}

export interface ModelSpot {
  x: number;
  z: number;
  yaw: number;
  size: number;
}

export function placeModel(
  id: ModelId,
  spots: ModelSpot[],
  opts: { sink: number; shadow: boolean; lowTier: boolean },
  group: Group,
  meshes: InstancedMesh[],
  alive: () => boolean,
): void {
  if (spots.length === 0) return;
  const kind = { sink: opts.sink, shadow: opts.shadow } as Kind;
  loadModel(id)
    .then((parts) => {
      if (!alive()) return;
      for (const mesh of instance(parts, spots, kind, opts.lowTier, id)) {
        meshes.push(mesh);
        group.add(mesh);
      }
    })
    .catch((err: unknown) => console.warn(`[scenery] model ${id} unavailable`, err));
}

export interface RimProps {
  readonly group: Group;
  dispose(): void;
}

export function scatterRimProps(tier: QualityTier, keepout: Keepout[], accents: { rocks: ModelSpot[]; shrubs: ModelSpot[] }): RimProps {
  const group = new Group();
  group.name = 'rim-props';
  let alive = true;
  const isAlive = () => alive;
  const meshes: InstancedMesh[] = [];
  const lowTier = tier === 'low';
  KINDS.forEach((kind, k) => {
    const plan = planKind(kind, tier, 0x71a0 + k * 101, keepout);
    kind.models.forEach((id, j) => placeModel(id, plan[j]!, { sink: kind.sink, shadow: kind.shadow, lowTier }, group, meshes, isAlive));
  });
  const split = <T,>(list: T[], n: number) => Array.from({ length: n }, (_, i) => list.filter((_, j) => j % n === i));
  const rockIds: ModelId[] = ['rock_07', 'rock_09', 'stone_01'];
  split(accents.rocks, rockIds.length).forEach((spots, i) => placeModel(rockIds[i]!, spots, { sink: 0.12, shadow: true, lowTier }, group, meshes, isAlive));
  const shrubIds: ModelId[] = ['shrub_03', 'shrub_04', 'fern_02'];
  split(accents.shrubs, shrubIds.length).forEach((spots, i) => placeModel(shrubIds[i]!, spots, { sink: 0.03, shadow: true, lowTier }, group, meshes, isAlive));
  return {
    group,
    dispose: () => {
      alive = false;
      for (const m of meshes) m.dispose();
      group.clear();
    },
  };
}
