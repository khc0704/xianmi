import { PLATEAU_WALKABLE, isLand, type CombatWorldOptions } from '@xianmi/shared';
import type { SpawnRegionConfig } from './spawner';

export interface ZoneDefinition {
  walkable?: CombatWorldOptions['walkable'];
  isLand: (x: number, z: number) => boolean;
  spawnRegions: readonly SpawnRegionConfig[];
  autoplayLeash: number;
}

const pack = (id: string, x: number, z: number, radius: number, packs: number): SpawnRegionConfig => ({
  id,
  x,
  z,
  radius,
  packs,
  packSize: [3, 5],
  packSpread: 2.6,
  golemChance: 0.25,
  maxGolems: 1,
  respawnSeconds: 20,
});

export const QINGYUN_SPAWN_REGIONS: readonly SpawnRegionConfig[] = [
  pack('east', 40, 4, 10, 2),
  pack('south-east', 28, 32, 9, 1),
  pack('south', 2, 44, 9, 2),
  pack('south-west', -22, 40, 8, 1),
  pack('west', -28, -6, 9, 1),
  pack('north', -6, -27, 8, 1),
  pack('north-east', 20, -24, 7, 1),
];

export const ZONES: Readonly<Record<string, ZoneDefinition>> = {
  qingyun: { walkable: PLATEAU_WALKABLE, isLand, spawnRegions: QINGYUN_SPAWN_REGIONS, autoplayLeash: 20 },
};

export const OPEN_PLANE: ZoneDefinition = { isLand: () => true, spawnRegions: [], autoplayLeash: 30 };

export function zoneDefinition(zoneId: string): ZoneDefinition {
  return Object.hasOwn(ZONES, zoneId) ? ZONES[zoneId]! : OPEN_PLANE;
}
