import { describe, expect, it } from 'vitest';
import { isLand, obstacleDistance, rimDistance, waterDistance } from '@xianmi/shared';
import { ARENA, PLAYER_SPAWN, WaveSpawner, mulberry32, planWave } from './arena';

const dist = (ax: number, az: number, bx: number, bz: number) => Math.hypot(ax - bx, az - bz);

describe('planWave', () => {
  const players: Array<[number, number]> = [
    [0, 0],
    [5, -3],
    [-8, 6],
    [14, 0],
  ];

  it('places every enemy 12–20 m from the player, never on top of them', () => {
    for (const [px, pz] of players) {
      for (let seed = 1; seed <= 40; seed++) {
        for (const p of planWave(mulberry32(seed), px, pz, seed % 5)) {
          const d = dist(p.x, p.z, px, pz);
          expect(d).toBeGreaterThanOrEqual(ARENA.minDistance - 1e-9);
          expect(d).toBeLessThanOrEqual(ARENA.maxDistance + 1e-9);
        }
      }
    }
  });

  it('spawns only on land, even when the player stands by the stream or near the rim', () => {
    const spots: Array<[number, number]> = [
      [0, 0],
      [1, -10],
      [20, -20],
      [0, -38],
      [55, 10],
    ];
    for (const [px, pz] of spots) {
      for (let seed = 1; seed <= 30; seed++) {
        const plan = planWave(mulberry32(seed), px, pz, seed % 4);
        expect(plan.length).toBeGreaterThan(0);
        for (const p of plan) expect(isLand(p.x, p.z)).toBe(true);
      }
    }
  });

  it('honours a custom spawn predicate and keeps enemies apart', () => {
    const plan = planWave(mulberry32(9), 0, 0, 3, (x) => x > 0);
    expect(plan.length).toBeGreaterThan(0);
    for (const p of plan) expect(p.x).toBeGreaterThan(0);
    for (let i = 0; i < plan.length; i++) {
      for (let j = i + 1; j < plan.length; j++) {
        expect(dist(plan[i]!.x, plan[i]!.z, plan[j]!.x, plan[j]!.z)).toBeGreaterThanOrEqual(
          ARENA.separation,
        );
      }
    }
  });

  it('returns an empty wave rather than spawning off the plateau', () => {
    expect(planWave(mulberry32(1), 0, 0, 0, () => false)).toEqual([]);
  });

  it('spawns one stone golem and a growing, capped number of inklings', () => {
    for (let wave = 0; wave < 8; wave++) {
      const plan = planWave(mulberry32(7), 0, 0, wave);
      expect(plan.filter((p) => p.kind === 'stoneGolem')).toHaveLength(1);
      expect(plan.filter((p) => p.kind === 'inkling')).toHaveLength(
        Math.min(ARENA.inklingsMax, ARENA.inklingsBase + wave),
      );
    }
  });

  it('is deterministic for a seed', () => {
    expect(planWave(mulberry32(3), 1, 2, 1)).toEqual(planWave(mulberry32(3), 1, 2, 1));
  });
});

describe('PLAYER_SPAWN', () => {
  it('is on land with room around it', () => {
    const { x, z } = PLAYER_SPAWN;
    expect(isLand(x, z)).toBe(true);
    expect(rimDistance(x, z)).toBeGreaterThan(8);
    expect(waterDistance(x, z)).toBeGreaterThan(2);
    expect(obstacleDistance(x, z)).toBeGreaterThan(1.5);
  });
});

describe('WaveSpawner', () => {
  const DT = 1 / 30;

  it('spawns the first wave after the start delay, then waits for a clear', () => {
    const s = new WaveSpawner(1);
    let t = 0;
    let plan = null;
    while (!plan && t < 5) {
      plan = s.update(DT, 0, 0, 0);
      t += DT;
    }
    expect(plan).not.toBeNull();
    expect(t).toBeCloseTo(ARENA.firstWaveDelay, 1);
    for (let i = 0; i < 300; i++) expect(s.update(DT, 3, 0, 0)).toBeNull();
  });

  it('respawns a delay after the arena is cleared', () => {
    const s = new WaveSpawner(1);
    while (!s.update(DT, 0, 0, 0));
    s.update(DT, 4, 0, 0);
    let t = 0;
    let plan = null;
    while (!plan && t < 10) {
      plan = s.update(DT, 0, 0, 0);
      t += DT;
    }
    expect(t).toBeCloseTo(ARENA.respawnDelay, 1);
    expect(s.wave).toBe(2);
  });
});
