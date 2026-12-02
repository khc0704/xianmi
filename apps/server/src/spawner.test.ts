import { describe, expect, it } from 'vitest';
import { isLand, type EnemyKind } from '@xianmi/shared';
import { Spawner, type SpawnRegionConfig, type SpawnSite } from './spawner';
import { seededRandom } from './test-util';
import { QINGYUN_SPAWN_REGIONS } from './zones';

class FakeSite implements SpawnSite {
  readonly spawned: Array<{ id: string; kind: EnemyKind; x: number; z: number }> = [];
  players: Array<{ x: number; z: number }> = [];
  alive = new Set<string>();
  constructor(readonly isLand: (x: number, z: number) => boolean = () => true) {}

  nearestPlayerDistance(x: number, z: number): number {
    let best = Number.POSITIVE_INFINITY;
    for (const p of this.players) best = Math.min(best, Math.hypot(p.x - x, p.z - z));
    return best;
  }

  aliveEnemies(): number {
    return this.alive.size;
  }

  spawn(kind: EnemyKind, x: number, z: number): string {
    const id = `e${this.spawned.length}`;
    this.spawned.push({ id, kind, x, z });
    this.alive.add(id);
    return id;
  }

  kill(spawner: Spawner, id: string, tick: number): void {
    this.alive.delete(id);
    spawner.onEnemyGone(id, tick);
  }
}

const REGION: SpawnRegionConfig = {
  id: 'r',
  x: 0,
  z: 0,
  radius: 8,
  packs: 2,
  packSize: [3, 5],
  packSpread: 2.5,
  golemChance: 1,
  maxGolems: 1,
  respawnSeconds: 10,
};

function spawner(regions: SpawnRegionConfig[] = [REGION], monsterCap = 100, seed = 1) {
  return new Spawner({ regions, playerClearance: 12, monsterCap, tickRate: 30, checkEveryTicks: 1 }, seededRandom(seed), 0);
}

describe('Spawner', () => {
  it('fills every pack slot with inklings and at most maxGolems golems', () => {
    const s = spawner();
    const site = new FakeSite();
    s.update(1, site);
    expect(s.aliveIn('r').packs).toBe(2);
    expect(site.spawned.filter((e) => e.kind === 'stoneGolem')).toHaveLength(1);
    const inklings = site.spawned.filter((e) => e.kind === 'inkling').length;
    expect(inklings).toBeGreaterThanOrEqual(6);
    expect(inklings).toBeLessThanOrEqual(10);
    for (const e of site.spawned) expect(Math.hypot(e.x, e.z)).toBeLessThanOrEqual(8 + 2.5 + 1.5 + 1e-9);
    s.update(2, site);
    expect(site.spawned.length).toBe(inklings + 1);
  });

  it('a pack respawns only after all its members are gone and the timer ran out', () => {
    const s = spawner([{ ...REGION, packs: 1, golemChance: 0 }]);
    const site = new FakeSite();
    s.update(1, site);
    const first = [...site.alive];
    site.kill(s, first[0]!, 10);
    s.update(400, site);
    expect(site.spawned.length).toBe(first.length);
    for (const id of first.slice(1)) site.kill(s, id, 20);
    s.update(20 + 299, site);
    expect(site.alive.size).toBe(0);
    s.update(20 + 300, site);
    expect(site.alive.size).toBeGreaterThanOrEqual(3);
  });

  it('never exceeds the monster cap', () => {
    const s = spawner([{ ...REGION, packs: 20, golemChance: 0 }], 12);
    const site = new FakeSite();
    for (let t = 1; t < 100; t++) s.update(t, site);
    expect(site.alive.size).toBeLessThanOrEqual(12);
    expect(site.alive.size).toBeGreaterThan(0);
    expect(s.stats.blocked).toBeGreaterThan(0);
  });

  it('keeps clear of players and off water / beyond the rim', () => {
    const s = spawner();
    const site = new FakeSite();
    site.players = [{ x: 0, z: 0 }];
    s.update(1, site);
    expect(site.spawned).toEqual([]);

    const land = spawner(QINGYUN_SPAWN_REGIONS.map((r) => ({ ...r })), 1000, 7);
    const plateau = new FakeSite(isLand);
    for (let t = 1; t < 5; t++) land.update(t, plateau);
    expect(plateau.spawned.length).toBeGreaterThan(20);
    for (const e of plateau.spawned) expect(isLand(e.x, e.z), `${e.x},${e.z}`).toBe(true);
    for (const r of QINGYUN_SPAWN_REGIONS) expect(land.aliveIn(r.id).packs).toBe(r.packs);
  });
});
