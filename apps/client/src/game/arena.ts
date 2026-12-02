import { isLand, type EnemyKind } from '@xianmi/shared';

export const ARENA = {
  minDistance: 12,
  maxDistance: 20,
  packSpread: 2.6,
  separation: 1.2,
  firstWaveDelay: 1.2,
  respawnDelay: 2.5,
  inklingsBase: 5,
  inklingsMax: 8,
} as const;

export const PLAYER_SPAWN = { x: 0, z: 0 } as const;

export interface SpawnPlan {
  kind: EnemyKind;
  x: number;
  z: number;
}

export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export type SpawnPredicate = (x: number, z: number) => boolean;

const GOLEM_DISTANCE = { min: 14, max: 18 } as const;
const MIN_PACK_SEPARATION_ANGLE = Math.PI / 3;
const CENTRE_ATTEMPTS = 48;
const MEMBER_ATTEMPTS = 12;
const RING_ATTEMPTS = 48;

function angleBetween(a: number, b: number): number {
  return Math.abs(Math.atan2(Math.sin(a - b), Math.cos(a - b)));
}

function inRing(px: number, pz: number, x: number, z: number): boolean {
  const d = Math.hypot(x - px, z - pz);
  return d >= ARENA.minDistance && d <= ARENA.maxDistance;
}

function pickCentre(
  rng: () => number,
  px: number,
  pz: number,
  minDist: number,
  maxDist: number,
  canSpawn: SpawnPredicate,
  avoidAngle: number | undefined,
): { x: number; z: number; angle: number } | undefined {
  for (let i = 0; i < CENTRE_ATTEMPTS; i++) {
    const angle = rng() * Math.PI * 2;
    if (avoidAngle !== undefined && angleBetween(angle, avoidAngle) < MIN_PACK_SEPARATION_ANGLE) {
      continue;
    }
    const dist = minDist + rng() * (maxDist - minDist);
    const x = px + Math.cos(angle) * dist;
    const z = pz + Math.sin(angle) * dist;
    if (canSpawn(x, z)) return { x, z, angle };
  }
  return avoidAngle === undefined
    ? undefined
    : pickCentre(rng, px, pz, minDist, maxDist, canSpawn, undefined);
}

export function planWave(
  rng: () => number,
  px: number,
  pz: number,
  wave: number,
  canSpawn: SpawnPredicate = isLand,
): SpawnPlan[] {
  const plans: SpawnPlan[] = [];
  const inklings = Math.min(ARENA.inklingsMax, ARENA.inklingsBase + wave);
  const packs = inklings >= 7 ? 2 : 1;
  const lo = ARENA.minDistance + ARENA.packSpread * 0.6;
  const hi = ARENA.maxDistance - ARENA.packSpread * 0.6;
  let firstAngle: number | undefined;

  const usable = (x: number, z: number) =>
    inRing(px, pz, x, z) &&
    canSpawn(x, z) &&
    plans.every((p) => Math.hypot(p.x - x, p.z - z) >= ARENA.separation);

  const anywhereOnRing = (): { x: number; z: number } | undefined => {
    for (let i = 0; i < RING_ATTEMPTS; i++) {
      const angle = rng() * Math.PI * 2;
      const dist = ARENA.minDistance + rng() * (ARENA.maxDistance - ARENA.minDistance);
      const x = px + Math.cos(angle) * dist;
      const z = pz + Math.sin(angle) * dist;
      if (usable(x, z)) return { x, z };
    }
    return undefined;
  };

  for (let p = 0; p < packs; p++) {
    const centre = pickCentre(rng, px, pz, lo, hi, canSpawn, firstAngle);
    firstAngle ??= centre?.angle;
    const count =
      p === packs - 1 ? inklings - Math.floor(inklings / packs) * p : Math.floor(inklings / packs);
    for (let i = 0; i < count; i++) {
      let spot: { x: number; z: number } | undefined;
      for (let attempt = 0; centre && !spot && attempt < MEMBER_ATTEMPTS; attempt++) {
        const a = rng() * Math.PI * 2;
        const r = Math.sqrt(rng()) * ARENA.packSpread;
        const x = centre.x + Math.cos(a) * r;
        const z = centre.z + Math.sin(a) * r;
        if (usable(x, z)) spot = { x, z };
      }
      spot ??= anywhereOnRing();
      if (spot) plans.push({ kind: 'inkling', ...spot });
    }
  }

  const golem =
    pickCentre(rng, px, pz, GOLEM_DISTANCE.min, GOLEM_DISTANCE.max, usable, firstAngle) ??
    anywhereOnRing();
  if (golem) plans.push({ kind: 'stoneGolem', x: golem.x, z: golem.z });
  return plans;
}

export class WaveSpawner {
  private readonly rng: () => number;
  private timer: number = ARENA.firstWaveDelay;
  private waiting = true;
  wave = 0;

  constructor(seed: number) {
    this.rng = mulberry32(seed);
  }

  update(dt: number, aliveEnemies: number, px: number, pz: number): SpawnPlan[] | null {
    if (!this.waiting) {
      if (aliveEnemies > 0) return null;
      this.waiting = true;
      this.timer = ARENA.respawnDelay;
    }
    this.timer -= dt;
    if (this.timer > 0) return null;
    this.waiting = false;
    return planWave(this.rng, px, pz, this.wave++);
  }
}
