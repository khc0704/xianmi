// Test-arena wave spawner (M1 combat slice). Owner: gameplay engineer. Pure (no DOM / three.js).
// Inkling packs plus one stone golem per wave, placed 12–20 m from the player inside the flat
// plateau (render/scenery.ts: clear within 25 m of the origin); a new wave follows a clear.
// Client-side only for M1: in M2 the server owns spawning (server-authoritative).
import type { EnemyKind } from '@xianmi/shared';

export const ARENA = {
  /** Spawns stay within this radius of the origin when the player is on the plateau. */
  radius: 21,
  minDistance: 12,
  maxDistance: 20,
  /** Pack members scatter this far (m) around the pack centre. */
  packSpread: 2.6,
  /** Minimum spacing between spawned enemies (m). */
  separation: 1.2,
  firstWaveDelay: 1.2,
  respawnDelay: 2.5,
  inklingsBase: 5,
  inklingsMax: 8,
} as const;

export interface SpawnPlan {
  kind: EnemyKind;
  x: number;
  z: number;
}

/** Small seeded PRNG (client presentation only — the sim has its own seeded RNG). */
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

/** Keep a point within [min, max] of the player, moving it radially. */
function clampToRing(px: number, pz: number, x: number, z: number) {
  let dx = x - px;
  let dz = z - pz;
  let d = Math.hypot(dx, dz);
  if (d < 1e-6) {
    dx = 1;
    dz = 0;
    d = 1;
  }
  const target = Math.min(ARENA.maxDistance, Math.max(ARENA.minDistance, d));
  return { x: px + (dx / d) * target, z: pz + (dz / d) * target };
}

/** Pick a centre `dist` from the player, preferring directions that stay inside the arena. */
function pickCentre(
  rng: () => number,
  px: number,
  pz: number,
  dist: number,
  avoidAngle?: number,
): { x: number; z: number; angle: number } {
  const inner = ARENA.radius - ARENA.packSpread;
  for (let i = 0; i < 32; i++) {
    const angle = rng() * Math.PI * 2;
    if (avoidAngle !== undefined) {
      const diff = Math.abs(Math.atan2(Math.sin(angle - avoidAngle), Math.cos(angle - avoidAngle)));
      if (diff < Math.PI / 3) continue;
    }
    const x = px + Math.cos(angle) * dist;
    const z = pz + Math.sin(angle) * dist;
    if (Math.hypot(x, z) <= inner) return { x, z, angle };
  }
  // Player near (or beyond) the rim: aim back toward the middle of the arena.
  const angle = Math.atan2(-pz, -px);
  return { x: px + Math.cos(angle) * dist, z: pz + Math.sin(angle) * dist, angle };
}

/** Plan one wave around the player. Deterministic for a given RNG state. */
export function planWave(rng: () => number, px: number, pz: number, wave: number): SpawnPlan[] {
  const plans: SpawnPlan[] = [];
  const inklings = Math.min(ARENA.inklingsMax, ARENA.inklingsBase + wave);
  const packs = inklings >= 7 ? 2 : 1;
  const lo = ARENA.minDistance + ARENA.packSpread * 0.6;
  const hi = ARENA.maxDistance - ARENA.packSpread * 0.6;
  let firstAngle: number | undefined;

  const free = (x: number, z: number) =>
    plans.every((p) => Math.hypot(p.x - x, p.z - z) >= ARENA.separation);

  for (let p = 0; p < packs; p++) {
    const centre = pickCentre(rng, px, pz, lo + rng() * (hi - lo), firstAngle);
    firstAngle ??= centre.angle;
    const count = p === packs - 1 ? inklings - Math.floor(inklings / packs) * p : Math.floor(inklings / packs);
    for (let i = 0; i < count; i++) {
      let spot = { x: centre.x, z: centre.z };
      for (let attempt = 0; attempt < 10; attempt++) {
        const a = rng() * Math.PI * 2;
        const r = Math.sqrt(rng()) * ARENA.packSpread;
        spot = clampToRing(px, pz, centre.x + Math.cos(a) * r, centre.z + Math.sin(a) * r);
        if (free(spot.x, spot.z)) break;
      }
      plans.push({ kind: 'inkling', ...spot });
    }
  }

  // The elite comes from a different side than the first pack.
  const g = pickCentre(rng, px, pz, 14 + rng() * 4, firstAngle);
  plans.push({ kind: 'stoneGolem', ...clampToRing(px, pz, g.x, g.z) });
  return plans;
}

/** Decides when the next wave spawns: shortly after start, then a fixed delay after each clear. */
export class WaveSpawner {
  private readonly rng: () => number;
  private timer: number = ARENA.firstWaveDelay;
  private waiting = true;
  wave = 0;

  constructor(seed: number) {
    this.rng = mulberry32(seed);
  }

  /** Call after each sim tick with the number of living enemies. Returns a wave when one is due. */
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
