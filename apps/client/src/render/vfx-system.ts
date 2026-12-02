import type { Scene } from 'three/webgpu';
import {
  ENTITY_STATS,
  MOVEMENT,
  getSkill,
  type CombatEvent,
  type EntityId,
  type EntityKind,
  type SkillDef,
} from '@xianmi/shared';
import type { QualitySettings } from '../platform/quality';
import { rng } from './random';
import { createCameraBasis, createClock, type InstancePool, type VfxClock } from './vfx-pool';
import { DecalKind, DecalLayer, createDecalMaterial } from './vfx-ground';
import { Recipes, WEIGHT_INDEX, elementPigment, pigment } from './vfx-recipes';
import { SpriteLayer, createInkSpriteMaterial, createLightSpriteMaterial } from './vfx-sprites';
import { StrokeLayer, StrokeStyle, createStrokeMaterial } from './vfx-strokes';
import { TelegraphLayer, createTelegraphMaterial } from './vfx-telegraph';

export interface VfxContextLike {
  positionOf(id: EntityId): { x: number; y: number; z: number } | undefined;
}

export interface VfxStats {
  sprites: number;
  strokes: number;
  decals: number;
  telegraphs: number;
  capacity: number;
  drawLayers: number;
}

const BODY_HEIGHT: Readonly<Record<EntityKind, number>> = { cultivator: 1.7, inkling: 0.9, stoneGolem: 3.0 };
const DEFAULT_KIND: EntityKind = 'cultivator';
const TICK = 1 / MOVEMENT.tickRate;
const VFX_BUDGET_SHARE = 0.7;
const MEDIUM_VFX_BUDGET = 560;

const Strike = { Generic: 0, Heaven: 1 } as const;

interface Pending {
  active: boolean;
  at: number;
  kind: number;
  caster: EntityId;
  casterKind: EntityKind;
  skill: SkillDef | undefined;
  x: number;
  z: number;
  facing: number;
}

interface Trail {
  active: boolean;
  caster: EntityId;
  start: number;
  end: number;
  started: boolean;
  lastX: number;
  lastY: number;
  lastZ: number;
  sinceFigure: number;
  dirX: number;
  dirZ: number;
}

interface Attachment {
  active: boolean;
  layer: SpriteLayer;
  slot: number;
  birth: number;
  entity: EntityId;
  dy: number;
}

const PENDING_SLOTS = 48;
const TRAIL_SLOTS = 8;
const ATTACH_SLOTS = 96;

export class VfxSystem {
  readonly clock: VfxClock = createClock();
  private readonly ink: SpriteLayer;
  private readonly light: SpriteLayer;
  private readonly strokes: StrokeLayer;
  private readonly decals: DecalLayer;
  private readonly telegraphs: TelegraphLayer;
  private readonly pools: InstancePool[];
  private readonly fx: Recipes;
  private readonly rand: () => number;
  private readonly kinds = new Map<EntityId, EntityKind>();
  private readonly sweepSign = new Map<EntityId, number>();
  private readonly pending: Pending[] = [];
  private readonly trails: Trail[] = [];
  private readonly attachments: Attachment[] = [];
  private readonly capacity: number;

  constructor(
    private readonly scene: Scene,
    quality: QualitySettings,
  ) {
    const budget = Math.max(120, Math.round(quality.particleBudget * VFX_BUDGET_SHARE));
    const density = Math.min(1.6, Math.max(0.3, budget / MEDIUM_VFX_BUDGET));
    this.ink = new SpriteLayer(Math.max(48, Math.round(budget * 0.45)));
    this.light = new SpriteLayer(Math.max(32, Math.round(budget * 0.2)));
    this.strokes = new StrokeLayer(Math.max(48, Math.round(budget * 0.35)));
    this.decals = new DecalLayer(quality.tier === 'high' ? 96 : quality.tier === 'medium' ? 48 : 24);
    this.telegraphs = new TelegraphLayer(32);
    this.capacity = this.ink.pool.capacity + this.light.pool.capacity + this.strokes.pool.capacity;

    const cam = createCameraBasis();
    scene.add(this.decals.pool.attach(createDecalMaterial(this.decals, this.clock), 'vfx-ground', 20));
    scene.add(this.telegraphs.pool.attach(createTelegraphMaterial(this.telegraphs, this.clock), 'vfx-telegraph', 21));
    scene.add(this.ink.pool.attach(createInkSpriteMaterial(this.ink, this.clock, cam), 'vfx-ink', 30));
    scene.add(this.strokes.pool.attach(createStrokeMaterial(this.strokes, this.clock), 'vfx-strokes', 31));
    scene.add(this.light.pool.attach(createLightSpriteMaterial(this.light, this.clock, cam), 'vfx-light', 32));
    this.pools = [this.decals.pool, this.telegraphs.pool, this.ink.pool, this.strokes.pool, this.light.pool];

    this.rand = rng(0x51a4e7);
    this.fx = new Recipes(
      { ink: this.ink, light: this.light, strokes: this.strokes, decals: this.decals },
      this.clock,
      this.rand,
      density,
    );
    for (let i = 0; i < PENDING_SLOTS; i++) {
      this.pending.push({
        active: false,
        at: 0,
        kind: 0,
        caster: '',
        casterKind: DEFAULT_KIND,
        skill: undefined,
        x: 0,
        z: 0,
        facing: 0,
      });
    }
    for (let i = 0; i < TRAIL_SLOTS; i++) {
      this.trails.push({
        active: false,
        caster: '',
        start: 0,
        end: 0,
        started: false,
        lastX: 0,
        lastY: 0,
        lastZ: 0,
        sinceFigure: 0,
        dirX: 0,
        dirZ: 1,
      });
    }
    for (let i = 0; i < ATTACH_SLOTS; i++) {
      this.attachments.push({ active: false, layer: this.ink, slot: 0, birth: 0, entity: '', dy: 0 });
    }
  }

  onEvents(events: readonly CombatEvent[], ctx: VfxContextLike): void {
    for (const e of events) {
      switch (e.type) {
        case 'spawn':
          this.kinds.set(e.id, e.kind);
          this.onSpawn(e.x, e.z, e.kind);
          break;
        case 'skillStart':
          this.onSkillStart(e.caster, e.skillId, e.x, e.z, e.facing, ctx);
          break;
        case 'hit':
          this.onHit(e, ctx);
          break;
        case 'evade':
          this.onEvade(e.target, e.attacker, ctx);
          break;
        case 'thunderMark':
          if (e.stacks > 0) this.onThunderMark(e.target, e.stacks, ctx);
          break;
        case 'thunderBurst': {
          const p = ctx.positionOf(e.target);
          const h = this.height(e.target);
          this.fx.thunderBurst(e.x, (p?.y ?? 0) + h * 0.55, e.z);
          break;
        }
        case 'stun':
          this.interrupt(e.target);
          this.onStun(e.target, e.duration, ctx);
          break;
        case 'poiseBreak':
          this.interrupt(e.target);
          this.onPoiseBreak(e.target, ctx);
          break;
        case 'telegraph':
          this.telegraphs.show(this.clock.now, e.caster, e.shape, e.duration, this.rand());
          break;
        case 'death':
          this.interrupt(e.target);
          this.onDeath(e.x, e.z, e.kind, ctx.positionOf(e.target)?.y ?? 0);
          this.kinds.delete(e.target);
          this.sweepSign.delete(e.target);
          break;
      }
    }
    this.flush();
  }

  update(dt: number, ctx: VfxContextLike): void {
    this.clock.now += Math.max(0, dt);
    const now = this.clock.now;
    for (const p of this.pending) {
      if (p.active && now >= p.at) {
        p.active = false;
        this.strike(p, ctx);
      }
    }
    for (const t of this.trails) if (t.active) this.stepTrail(t, now, ctx);
    for (const a of this.attachments) {
      if (!a.active) continue;
      const d = a.layer.pool.data;
      const stride = a.layer.pool.stride;
      if (!a.layer.pool.isAlive(a.slot, now) || d[a.slot * stride + 3] !== a.birth) {
        a.active = false;
        continue;
      }
      const p = ctx.positionOf(a.entity);
      if (p) a.layer.moveOrigin(a.slot, p.x, p.y + a.dy, p.z);
    }
    for (const pool of this.pools) pool.refresh(now);
    this.flush();
  }

  stats(): VfxStats {
    const now = this.clock.now;
    return {
      sprites: this.ink.pool.live + this.light.pool.live,
      strokes: this.strokes.pool.live,
      decals: this.decals.pool.live,
      telegraphs: this.telegraphs.activeCount(now),
      capacity: this.capacity,
      drawLayers: this.pools.filter((p) => p.mesh?.visible).length,
    };
  }

  dispose(): void {
    for (const pool of this.pools) {
      const mesh = pool.mesh;
      if (mesh) {
        this.scene.remove(mesh);
        (mesh.material as { dispose(): void }).dispose();
      }
      pool.dispose();
    }
  }

  private flush(): void {
    const now = this.clock.now;
    for (const pool of this.pools) pool.flush(now);
  }

  private kindOf(id: EntityId): EntityKind {
    return this.kinds.get(id) ?? DEFAULT_KIND;
  }

  private height(id: EntityId): number {
    return BODY_HEIGHT[this.kindOf(id)];
  }

  private radius(kind: EntityKind): number {
    return ENTITY_STATS[kind]?.bodyRadius ?? 0.5;
  }

  private interrupt(id: EntityId): void {
    const now = this.clock.now;
    this.telegraphs.cancel(id, now);
    for (const p of this.pending) if (p.active && p.caster === id) p.active = false;
    for (const t of this.trails) if (t.active && t.caster === id) t.active = false;
  }

  private schedule(kind: number, delay: number, caster: EntityId, skill: SkillDef | undefined, x: number, z: number, facing: number): void {
    let slot = this.pending[0]!;
    for (const p of this.pending) {
      if (!p.active) {
        slot = p;
        break;
      }
      if (p.at < slot.at) slot = p;
    }
    slot.active = true;
    slot.at = this.clock.now + delay;
    slot.kind = kind;
    slot.caster = caster;
    slot.casterKind = this.kindOf(caster);
    slot.skill = skill;
    slot.x = x;
    slot.z = z;
    slot.facing = facing;
  }

  private attach(layer: SpriteLayer, slot: number, entity: EntityId, dy: number): void {
    let a: Attachment | undefined;
    for (const x of this.attachments) {
      if (!x.active) {
        a = x;
        break;
      }
    }
    if (!a) return;
    a.active = true;
    a.layer = layer;
    a.slot = slot;
    a.birth = layer.pool.data[slot * layer.pool.stride + 3]!;
    a.entity = entity;
    a.dy = dy;
  }

  private onSpawn(x: number, z: number, kind: EntityKind): void {
    const r = this.radius(kind);
    this.fx.decal(DecalKind.Pool, x, z, r * 2 + 0.5, this.rand() * 6.28, 0, 1.7, 0.04, 0.92, null, 0.35);
    this.fx.wisps(x, z, r * 2, kind === 'stoneGolem' ? 8 : 5);
    this.fx.droplets(x, 0.1, z, kind === 'stoneGolem' ? 9 : 6, 1, 0, 6.28, 1.2, 4.2, 0.04, 0.05);
  }

  private onSkillStart(
    caster: EntityId,
    skillId: string,
    x: number,
    z: number,
    facing: number,
    ctx: VfxContextLike,
  ): void {
    for (const p of this.pending) if (p.active && p.caster === caster) p.active = false;
    const skill = getSkill(skillId);
    const dirX = Math.sin(facing);
    const dirZ = Math.cos(facing);
    if (skillId === 'thunder.dashSlash') {
      this.startDash(caster, skill, x, z, dirX, dirZ, ctx);
      return;
    }
    if (skillId === 'thunder.heavenCall') {
      const windup = (skill?.activeFromTick ?? 9) * TICK;
      const p = ctx.positionOf(caster);
      this.fx.heavenCharge(x, (p?.y ?? 0) + this.height(caster) * 0.6, z, windup);
      this.schedule(Strike.Heaven, windup, caster, skill, x, z, facing);
      return;
    }
    if (skill?.actionState === 'dodge') {
      const p = ctx.positionOf(caster);
      this.fx.afterimage(x, p?.y ?? 0, z, this.height(caster), 0.72, 0.32, 0.32);
      return;
    }
    const hb = skill?.hitboxes[0];
    if (skill && hb) this.schedule(Strike.Generic, hb.fromTick * TICK, caster, skill, x, z, facing);
  }

  private startDash(
    caster: EntityId,
    skill: SkillDef | undefined,
    x: number,
    z: number,
    dirX: number,
    dirZ: number,
    ctx: VfxContextLike,
  ): void {
    const motion = skill?.rootMotion[0];
    const from = (motion?.fromTick ?? 3) * TICK;
    const to = (motion?.toTick ?? 9) * TICK;
    const now = this.clock.now;
    let t = this.trails[0]!;
    for (const s of this.trails) {
      if (!s.active) {
        t = s;
        break;
      }
    }
    t.active = true;
    t.caster = caster;
    t.start = now + from - TICK;
    t.end = now + to + 2 * TICK;
    t.started = false;
    t.sinceFigure = 0;
    t.dirX = dirX;
    t.dirZ = dirZ;
    const y = ctx.positionOf(caster)?.y ?? 0;
    const gold = pigment('gamboge');
    this.fx.decal(DecalKind.Burst, x - dirX * 0.3, z - dirZ * 0.3, 1.0, Math.atan2(dirX, dirZ), 0, 0.8, 0.12, 0.7, gold, 0.7, from);
    this.fx.droplets(x, y + 0.2, z, 5, -dirX, -dirZ, 1.2, 4, 2.2, 0.05, from);
    this.fx.sparks(x, y + 0.5, z, Math.atan2(-dirZ, -dirX), 1.6, 5, 0.8, from);
  }

  private stepTrail(t: Trail, now: number, ctx: VfxContextLike): void {
    if (now < t.start) return;
    const p = ctx.positionOf(t.caster);
    if (!p) {
      t.active = false;
      return;
    }
    if (!t.started) {
      t.started = true;
      t.lastX = p.x;
      t.lastY = p.y;
      t.lastZ = p.z;
      return;
    }
    const dx = p.x - t.lastX;
    const dz = p.z - t.lastZ;
    const dist = Math.hypot(dx, dz);
    if (dist >= 0.3) {
      this.fx.dashStroke(t.lastX, t.lastZ, p.x, p.z, p.y + 0.95, t.sinceFigure === 0);
      t.sinceFigure += dist;
      if (t.sinceFigure >= 1.25) {
        this.fx.afterimage(t.lastX, t.lastY, t.lastZ, this.height(t.caster), 0.32, 0.55, 0.45);
        t.sinceFigure = 0.001;
      }
      t.dirX = dx / dist;
      t.dirZ = dz / dist;
      t.lastX = p.x;
      t.lastY = p.y;
      t.lastZ = p.z;
    }
    if (now >= t.end) {
      t.active = false;
      const h = Math.atan2(t.dirZ, t.dirX);
      this.fx.sparks(p.x, p.y + 0.9, p.z, h, 1.8, 7, 1, 0);
      this.fx.droplets(p.x, p.y + 0.8, p.z, 5, t.dirX, t.dirZ, 1.4, 4.5, 2, 0.05, 0);
    }
  }

  private strike(p: Pending, ctx: VfxContextLike): void {
    const skill = p.skill;
    if (p.kind === Strike.Heaven) {
      const hb = skill?.hitboxes[0];
      const radius = hb && hb.shape.kind === 'circle' ? hb.shape.radius : 5;
      const pos = ctx.positionOf(p.caster);
      this.fx.heavenStrike(pos?.x ?? p.x, pos?.z ?? p.z, radius);
      return;
    }
    const hb = skill?.hitboxes[0];
    if (!skill || !hb) return;
    const live = skill.rootMotion.length > 0 ? ctx.positionOf(p.caster) : undefined;
    const x = live?.x ?? p.x;
    const z = live?.z ?? p.z;
    const dirX = Math.sin(p.facing);
    const dirZ = Math.cos(p.facing);
    const subtle = p.casterKind === 'cultivator';
    const pig = elementPigment(hb.element);
    const weight = WEIGHT_INDEX[hb.weight];
    const shape = hb.shape;
    if (shape.kind === 'arc') {
      const off = shape.offset ?? 0;
      const sign = this.sweepSign.get(p.caster) ?? 1;
      this.sweepSign.set(p.caster, -sign);
      this.fx.decal(
        DecalKind.Sweep,
        x + dirX * off,
        z + dirZ * off,
        shape.radius,
        p.facing,
        shape.angle,
        subtle ? 0.55 : 1.0,
        subtle ? 0.5 : 0.12,
        subtle ? 0.45 : 0.85,
        subtle ? null : pig,
        sign,
      );
      if (!subtle) {
        for (let i = 0; i < 5; i++) {
          const a = p.facing + (i / 4 - 0.5) * shape.angle;
          this.fx.dust(x + Math.sin(a) * shape.radius * 0.8, 0, z + Math.cos(a) * shape.radius * 0.8, 1, 0.2, 0.9, pig);
        }
      }
    } else if (shape.kind === 'rect') {
      const back = Math.max(0, shape.back);
      const len = shape.front - back;
      const cx = x + dirX * (back + len / 2);
      const cz = z + dirZ * (back + len / 2);
      this.fx.decal(
        DecalKind.Line,
        cx,
        cz,
        len / 2,
        p.facing,
        shape.width * (subtle ? 0.5 : 0.85),
        subtle ? 0.5 : 0.9,
        subtle ? 0.42 : 0.12,
        subtle ? 0.45 : 0.75,
        subtle ? null : pig,
        0,
      );
      if (hb.element === 'thunder') this.goldThrust(x, z, dirX, dirZ, back, shape.front);
    } else {
      const off = shape.offset ?? 0;
      const cx = x + dirX * off;
      const cz = z + dirZ * off;
      this.fx.decal(DecalKind.Burst, cx, cz, shape.radius * 1.05, this.rand() * 6.28, 0, 1.3, 0.08, 0.85, pig, 0.6);
      if (hb.element === 'earth' || weight >= 2) {
        this.fx.chips(cx, 0.3, cz, Math.round(6 + 4 * weight), shape.radius * 0.5, 0.9);
        this.fx.dust(cx, 0, cz, 6, shape.radius * 0.85, 1.2, pig);
        this.fx.fissures(cx, cz, shape.radius, 5, 0);
        this.fx.whiteFlash(cx, 0.8, cz, shape.radius * 1.2);
      }
    }
  }

  private goldThrust(x: number, z: number, dirX: number, dirZ: number, back: number, front: number): void {
    const st = this.strokes.spec;
    st.ax = x + dirX * (back + 0.4);
    st.ay = 0.045;
    st.az = z + dirZ * (back + 0.4);
    st.bx = x + dirX * front;
    st.by = 0.045;
    st.bz = z + dirZ * front;
    st.delay = 0;
    st.life = 0.5;
    st.widthA = 0.1;
    st.widthB = 0.03;
    st.seed = this.rand();
    st.style = StrokeStyle.Crack;
    st.flat = 1;
    st.reveal = 0.06;
    st.tone = 0.3;
    st.opacity = 0.85;
    this.strokes.emit(this.clock.now);
  }

  private onHit(e: Extract<CombatEvent, { type: 'hit' }>, ctx: VfxContextLike): void {
    if (e.knockback > 0) this.interrupt(e.target);
    const tp = ctx.positionOf(e.target);
    const h = this.height(e.target);
    const y = (tp?.y ?? 0) + h * 0.55;
    this.fx.hit(e.x, y, e.z, e.dirX, e.dirZ, WEIGHT_INDEX[e.weight], e.element, e.crit);
    if (e.skillId === 'thunder.heavenCall') this.fx.bolt(tp?.x ?? e.x, tp?.z ?? e.z, 0.85, 0, false);
  }

  private onEvade(target: EntityId, attacker: EntityId, ctx: VfxContextLike): void {
    const p = ctx.positionOf(target);
    if (!p) return;
    const q = ctx.positionOf(attacker);
    let dx = q ? p.x - q.x : 0;
    let dz = q ? p.z - q.z : 1;
    const l = Math.hypot(dx, dz) || 1;
    dx /= l;
    dz /= l;
    const h = this.height(target);
    this.fx.afterimage(p.x, p.y, p.z, h, 0.74, 0.62, 0.5);
    this.fx.brushFlick(p.x, p.y + h * 0.55, p.z, dx, dz, h / 1.7);
    this.fx.droplets(p.x, p.y + h * 0.5, p.z, 4, dx, dz, 0.8, 4, 1.5, 0.05, 0.02);
    this.fx.whiteFlash(p.x, p.y + h * 0.55, p.z, 1.3);
  }

  private onThunderMark(target: EntityId, stacks: number, ctx: VfxContextLike): void {
    const p = ctx.positionOf(target);
    if (!p) return;
    const dy = this.height(target) + 0.45;
    const slot = this.fx.rune(p.x, p.y + dy, p.z, stacks);
    this.attach(this.light, slot, target, dy);
    this.fx.sparks(p.x, p.y + dy, p.z, 0, 6.28, 3, 0.45, 0);
  }

  private onStun(target: EntityId, duration: number, ctx: VfxContextLike): void {
    const p = ctx.positionOf(target);
    if (!p) return;
    const kind = this.kindOf(target);
    const dy = BODY_HEIGHT[kind] + 0.18;
    const r = Math.max(0.32, this.radius(kind) * 0.6);
    for (let i = 0; i < 3; i++) {
      const slot = this.fx.orbitSpark(p.x, p.y + dy, p.z, r, 7, (i / 3) * 6.28, duration, true);
      this.attach(this.light, slot, target, dy);
    }
    for (let i = 0; i < 2; i++) {
      const slot = this.fx.orbitSpark(p.x, p.y + dy, p.z, r * 0.8, -5, i * 3.14 + 1, duration, false);
      this.attach(this.ink, slot, target, dy);
    }
  }

  private onPoiseBreak(target: EntityId, ctx: VfxContextLike): void {
    const p = ctx.positionOf(target);
    if (!p) return;
    const kind = this.kindOf(target);
    const h = BODY_HEIGHT[kind];
    const r = this.radius(kind);
    const ochre = pigment('ochre');
    this.fx.chips(p.x, p.y + h * 0.5, p.z, Math.round(16), r, 1);
    this.fx.dust(p.x, p.y, p.z, 5, r, 1.3, ochre);
    this.fx.decal(DecalKind.Burst, p.x, p.z, r * 2.2, this.rand() * 6.28, 0, 1.3, 0.15, 0.8, ochre, 0.5);
    this.fx.whiteFlash(p.x, p.y + h * 0.55, p.z, r * 2.4);
  }

  private onDeath(x: number, z: number, kind: EntityKind, y: number): void {
    const h = BODY_HEIGHT[kind];
    const r = this.radius(kind);
    const big = kind === 'stoneGolem';
    this.fx.inkPlume(x, z, h, r, big ? 14 : 8, big ? 1.8 : 0.9);
    this.fx.droplets(x, y + h * 0.5, z, big ? 14 : 9, 1, 0, 6.28, 4.5, 3.5, 0.03, 0);
    this.fx.decal(DecalKind.Stain, x, z, r * 1.7 + 0.4, this.rand() * 6.28, 0, 2.4, 0.1, 0.8, null, 0);
  }
}
