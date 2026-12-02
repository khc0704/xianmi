import type { EnemyKind, EntityId } from '@xianmi/shared';

export interface SpawnRegionConfig {
  id: string;
  x: number;
  z: number;
  radius: number;
  packs: number;
  packSize: readonly [min: number, max: number];
  packSpread: number;
  golemChance: number;
  maxGolems: number;
  respawnSeconds: number;
}

export interface SpawnerOptions {
  regions: readonly SpawnRegionConfig[];
  playerClearance: number;
  monsterCap: number;
  tickRate: number;
  checkEveryTicks?: number;
}

export interface SpawnSite {
  isLand(x: number, z: number): boolean;
  nearestPlayerDistance(x: number, z: number, within: number): number;
  aliveEnemies(): number;
  spawn(kind: EnemyKind, x: number, z: number): EntityId;
}

interface PackSlot {
  readonly members: Set<EntityId>;
  readyAtTick: number;
}

interface RegionState {
  readonly cfg: SpawnRegionConfig;
  readonly slots: PackSlot[];
  readonly golems: Set<EntityId>;
}

const CENTRE_ATTEMPTS = 24;
const MEMBER_ATTEMPTS = 10;
const MEMBER_SEPARATION = 1.1;
const GOLEM_EXTRA_SPREAD = 1.5;

export interface SpawnStats {
  packs: number;
  enemies: number;
  blocked: number;
}

export class Spawner {
  private readonly regions: RegionState[];
  private readonly slotOf = new Map<EntityId, { region: RegionState; slot: PackSlot }>();
  private readonly checkEvery: number;
  readonly stats: SpawnStats = { packs: 0, enemies: 0, blocked: 0 };

  constructor(
    private readonly opts: SpawnerOptions,
    private readonly random: () => number,
    startTick: number,
  ) {
    this.checkEvery = Math.max(1, opts.checkEveryTicks ?? opts.tickRate);
    this.regions = opts.regions.map((cfg) => ({
      cfg,
      slots: Array.from({ length: Math.max(0, cfg.packs) }, () => ({ members: new Set<EntityId>(), readyAtTick: startTick })),
      golems: new Set<EntityId>(),
    }));
  }

  get regionCount(): number {
    return this.regions.length;
  }

  aliveIn(regionId: string): { packs: number; enemies: number; golems: number } {
    const r = this.regions.find((x) => x.cfg.id === regionId);
    if (!r) return { packs: 0, enemies: 0, golems: 0 };
    let packs = 0;
    let enemies = 0;
    for (const s of r.slots) {
      if (s.members.size > 0) packs++;
      enemies += s.members.size;
    }
    return { packs, enemies, golems: r.golems.size };
  }

  onEnemyGone(id: EntityId, tick: number): void {
    const owner = this.slotOf.get(id);
    if (!owner) return;
    this.slotOf.delete(id);
    owner.region.golems.delete(id);
    owner.slot.members.delete(id);
    if (owner.slot.members.size === 0) {
      owner.slot.readyAtTick = tick + Math.round(owner.region.cfg.respawnSeconds * this.opts.tickRate);
    }
  }

  update(tick: number, site: SpawnSite): void {
    if (tick % this.checkEvery !== 0) return;
    for (const region of this.regions) {
      for (const slot of region.slots) {
        if (slot.members.size > 0 || tick < slot.readyAtTick) continue;
        if (!this.spawnPack(region, slot, site)) {
          this.stats.blocked++;
          slot.readyAtTick = tick + this.checkEvery;
        }
      }
    }
  }

  private spawnPack(region: RegionState, slot: PackSlot, site: SpawnSite): boolean {
    const cfg = region.cfg;
    const [minSize, maxSize] = cfg.packSize;
    const size = minSize + Math.floor(this.random() * (maxSize - minSize + 1));
    const golem = region.golems.size < cfg.maxGolems && this.random() < cfg.golemChance;
    if (site.aliveEnemies() + size + (golem ? 1 : 0) > this.opts.monsterCap) return false;
    const centre = this.pickCentre(cfg, site);
    if (!centre) return false;

    const placed: Array<{ x: number; z: number }> = [];
    const place = (kind: EnemyKind, spread: number): void => {
      const spot = this.pickMember(centre, spread, placed, site);
      if (!spot) return;
      placed.push(spot);
      const id = site.spawn(kind, spot.x, spot.z);
      slot.members.add(id);
      this.slotOf.set(id, { region, slot });
      if (kind === 'stoneGolem') region.golems.add(id);
      this.stats.enemies++;
    };
    if (golem) place('stoneGolem', cfg.packSpread + GOLEM_EXTRA_SPREAD);
    for (let i = 0; i < size; i++) place('inkling', cfg.packSpread);
    if (slot.members.size === 0) return false;
    this.stats.packs++;
    return true;
  }

  private pickCentre(cfg: SpawnRegionConfig, site: SpawnSite): { x: number; z: number } | undefined {
    const clearance = this.opts.playerClearance;
    for (let i = 0; i < CENTRE_ATTEMPTS; i++) {
      const r = cfg.radius * Math.sqrt(this.random());
      const a = this.random() * 2 * Math.PI;
      const x = cfg.x + r * Math.cos(a);
      const z = cfg.z + r * Math.sin(a);
      if (!site.isLand(x, z)) continue;
      if (site.nearestPlayerDistance(x, z, clearance + cfg.packSpread) < clearance + cfg.packSpread) continue;
      return { x, z };
    }
    return undefined;
  }

  private pickMember(
    centre: { x: number; z: number },
    spread: number,
    placed: ReadonlyArray<{ x: number; z: number }>,
    site: SpawnSite,
  ): { x: number; z: number } | undefined {
    for (let i = 0; i < MEMBER_ATTEMPTS; i++) {
      const r = spread * Math.sqrt(this.random());
      const a = this.random() * 2 * Math.PI;
      const x = centre.x + r * Math.cos(a);
      const z = centre.z + r * Math.sin(a);
      if (!site.isLand(x, z)) continue;
      if (placed.some((p) => (p.x - x) ** 2 + (p.z - z) ** 2 < MEMBER_SEPARATION ** 2)) continue;
      if (site.nearestPlayerDistance(x, z, this.opts.playerClearance) < this.opts.playerClearance) continue;
      return { x, z };
    }
    return undefined;
  }
}
