import type { Color } from 'three/webgpu';
import type { HitWeight } from '@xianmi/shared';
import { DecalKind, type DecalLayer } from './vfx-ground';
import { GlowShape, MatterShape, type SpriteLayer, type SpriteSpec } from './vfx-sprites';
import { StrokeStyle, type StrokeLayer, type StrokeSpec } from './vfx-strokes';
import type { VfxClock } from './vfx-pool';
import {
  ELEMENT_LIGHT,
  EMBER_LIGHT,
  GHOST_LIGHT,
  MATTER,
  MIASMA_LIGHT,
  PURIFY_LIGHT,
  type ElementLight,
} from './vfx-style';

const TAU = Math.PI * 2;
const THUNDER = ELEMENT_LIGHT.thunder;

export const WEIGHT_INDEX: Readonly<Record<HitWeight, number>> = { light: 0, medium: 1, heavy: 2, burst: 3 };
const WEIGHT_SCALE = [0.8, 1, 1.3, 1.6] as const;

function lightUp(s: SpriteSpec | StrokeSpec, l: ElementLight): void {
  s.r = l.glow.r;
  s.g = l.glow.g;
  s.b = l.glow.b;
  s.cr = l.core.r;
  s.cg = l.core.g;
  s.cb = l.core.b;
}

function matter(s: SpriteSpec, c: Color, emit: ElementLight | null, emission: number): void {
  s.r = c.r;
  s.g = c.g;
  s.b = c.b;
  s.cr = emit ? emit.glow.r : 0;
  s.cg = emit ? emit.glow.g : 0;
  s.cb = emit ? emit.glow.b : 0;
  s.emission = emit ? emission : 0;
}

function resetSprite(s: SpriteSpec, shape: number): void {
  s.vx = s.vy = s.vz = 0;
  s.delay = 0;
  s.gravity = 0;
  s.drag = 0;
  s.rot = 0;
  s.spin = 0;
  s.shape = shape;
  s.opacity = 1;
  s.stretch = 0;
  s.orbit = 0;
  s.emission = 1;
  s.param = 0;
  s.flicker = 0;
}

function resetStroke(s: StrokeSpec, style: number): void {
  s.delay = 0;
  s.style = style;
  s.flat = 0;
  s.reveal = 0;
  s.intensity = 1;
  s.opacity = 1;
}

export interface FxLayers {
  matter: SpriteLayer;
  glow: SpriteLayer;
  strokes: StrokeLayer;
  decals: DecalLayer;
}

/** Effect recipes: each composes sprites, strokes and ground decals into one readable beat. */
export class Recipes {
  constructor(
    private readonly L: FxLayers,
    private readonly clock: VfxClock,
    private readonly rand: () => number,
    private readonly density: number,
  ) {}

  private count(base: number, layer: { pool: { headroom(): number } }): number {
    const room = Math.min(1, Math.max(0.2, layer.pool.headroom() * 2));
    return Math.max(1, Math.round(base * this.density * room));
  }

  private r(lo: number, hi: number): number {
    return lo + (hi - lo) * this.rand();
  }

  hit(
    x: number,
    y: number,
    z: number,
    dirX: number,
    dirZ: number,
    weight: number,
    light: ElementLight,
    crit: boolean,
    thunder: boolean,
    earth: boolean,
  ): void {
    const s = WEIGHT_SCALE[weight]! * (crit ? 1.2 : 1);
    let dl = Math.hypot(dirX, dirZ);
    if (dl < 1e-4) {
      const a = this.rand() * TAU;
      dirX = Math.cos(a);
      dirZ = Math.sin(a);
      dl = 1;
    }
    dirX /= dl;
    dirZ /= dl;
    const heading = Math.atan2(dirZ, dirX);

    this.flash(x, y, z, 0.8 * s, 1.6 * s, 0.07 + 0.025 * weight, light, crit ? 2.2 : 1.6);
    this.flare(x, y, z, dirX, dirZ, 0.32 * s, light, 0.1 + 0.02 * weight);
    if (weight >= 1) this.flare(x, y, z, -dirX, -dirZ, 0.22 * s, light, 0.08 + 0.02 * weight);
    if (weight >= 2) this.flare(x, y + 0.05, z, -dirZ, dirX, 0.26 * s, light, 0.1);
    this.ring(x, y, z, 0.3 * s, (1.5 + 0.35 * weight) * s, 0.16 + 0.04 * weight, light, 1.2);
    if (weight >= 2) {
      this.decal(DecalKind.Ring, x, z, 1.3 * s + 0.6, 0, 0, 0.36, light, 1.1, 1, 0);
      this.decal(DecalKind.Mark, x + dirX * 0.3, z + dirZ * 0.3, 0.5 * s + 0.3, heading, 0, 1.4, light, 1, 0.8, 0, 0.04);
    }
    this.sparks(x, y, z, heading, 1.7, this.count([6, 10, 14, 20][weight]!, this.L.glow), s, 0, light);
    this.shards(x, y, z, heading, this.count([2, 4, 6, 9][weight]!, this.L.glow), s, light);
    this.motes(x, y, z, 0.4, this.count([2, 3, 5, 7][weight]!, this.L.glow), light, 0, 0.9);
    if (thunder && weight >= 1) {
      const arcs = weight >= 2 ? 3 : 2;
      for (let i = 0; i < arcs; i++) {
        const a = heading + (this.rand() - 0.5) * 2.2;
        this.zigzag(x, y, z, Math.cos(a), this.r(-0.4, 0.6), Math.sin(a), 0.9 * s, 3, 0.22, i * 0.03, 0.2, THUNDER);
      }
    }
    if (earth) {
      this.chips(x, y, z, this.count([2, 3, 5, 7][weight]!, this.L.matter), 0.4, 0.6, ELEMENT_LIGHT.earth);
      this.dust(x, y - 0.4, z, this.count(weight >= 2 ? 2 : 1, this.L.matter), 0.4, 0.8);
    }
  }

  flash(
    x: number,
    y: number,
    z: number,
    size0: number,
    size1: number,
    life: number,
    light: ElementLight,
    emission: number,
    delay = 0,
  ): void {
    const L = this.L.glow;
    const sp = L.spec;
    resetSprite(sp, GlowShape.Flash);
    sp.x = x;
    sp.y = y;
    sp.z = z;
    sp.delay = delay;
    sp.life = life;
    sp.size0 = size0;
    sp.size1 = size1;
    sp.seed = this.rand();
    sp.emission = emission;
    lightUp(sp, light);
    L.emit(this.clock.now);
  }

  private flare(x: number, y: number, z: number, dx: number, dz: number, size: number, light: ElementLight, life: number): void {
    const L = this.L.glow;
    const sp = L.spec;
    resetSprite(sp, GlowShape.Spark);
    sp.x = x;
    sp.y = y;
    sp.z = z;
    sp.vx = dx * 16;
    sp.vz = dz * 16;
    sp.drag = 18;
    sp.life = life;
    sp.size0 = size;
    sp.size1 = size * 0.7;
    sp.stretch = 0.3;
    sp.seed = this.rand();
    sp.emission = 1.8;
    lightUp(sp, light);
    L.emit(this.clock.now);
  }

  ring(x: number, y: number, z: number, size0: number, size1: number, life: number, light: ElementLight, emission: number, delay = 0): void {
    const L = this.L.glow;
    const sp = L.spec;
    resetSprite(sp, GlowShape.Ring);
    sp.x = x;
    sp.y = y;
    sp.z = z;
    sp.delay = delay;
    sp.life = life;
    sp.size0 = size0;
    sp.size1 = size1;
    sp.seed = this.rand();
    sp.emission = emission;
    lightUp(sp, light);
    L.emit(this.clock.now);
  }

  sparks(
    x: number,
    y: number,
    z: number,
    heading: number,
    spread: number,
    n: number,
    scale: number,
    delay: number,
    light: ElementLight,
  ): void {
    const L = this.L.glow;
    const sp = L.spec;
    for (let i = 0; i < n; i++) {
      resetSprite(sp, GlowShape.Spark);
      const a = heading + (this.rand() - 0.5) * spread;
      const v = this.r(6, 14) * scale;
      sp.x = x;
      sp.y = y;
      sp.z = z;
      sp.vx = Math.cos(a) * v;
      sp.vy = this.r(-0.5, 4.5);
      sp.vz = Math.sin(a) * v;
      sp.gravity = 9;
      sp.drag = 3.5;
      sp.delay = delay + this.r(0, 0.03);
      sp.life = this.r(0.2, 0.4);
      sp.size0 = this.r(0.07, 0.1);
      sp.size1 = sp.size0 * 0.7;
      sp.stretch = 0.07;
      sp.seed = this.rand();
      sp.emission = 1.4;
      sp.flicker = 0.4;
      lightUp(sp, light);
      L.emit(this.clock.now);
    }
  }

  private shards(x: number, y: number, z: number, heading: number, n: number, scale: number, light: ElementLight): void {
    const L = this.L.glow;
    const sp = L.spec;
    for (let i = 0; i < n; i++) {
      resetSprite(sp, GlowShape.Shard);
      const a = heading + (this.rand() - 0.5) * 2.0;
      const v = this.r(3, 7) * scale;
      sp.x = x;
      sp.y = y;
      sp.z = z;
      sp.vx = Math.cos(a) * v;
      sp.vy = this.r(0.5, 3.5);
      sp.vz = Math.sin(a) * v;
      sp.gravity = 5;
      sp.drag = 3;
      sp.life = this.r(0.25, 0.45);
      sp.size0 = this.r(0.14, 0.24) * scale;
      sp.size1 = sp.size0 * 0.6;
      sp.stretch = 0.12;
      sp.seed = this.rand();
      sp.emission = 1.3;
      lightUp(sp, light);
      L.emit(this.clock.now);
    }
  }

  motes(
    x: number,
    y: number,
    z: number,
    radius: number,
    n: number,
    light: ElementLight,
    delay: number,
    rise: number,
    flicker = 0.5,
  ): void {
    const L = this.L.glow;
    const sp = L.spec;
    for (let i = 0; i < n; i++) {
      resetSprite(sp, GlowShape.Mote);
      const a = this.rand() * TAU;
      const rr = radius * Math.sqrt(this.rand());
      sp.x = x + Math.cos(a) * rr;
      sp.y = y + this.r(-0.2, 0.3);
      sp.z = z + Math.sin(a) * rr;
      sp.vx = Math.cos(a) * this.r(0.3, 1.2);
      sp.vy = rise * this.r(0.7, 1.6);
      sp.vz = Math.sin(a) * this.r(0.3, 1.2);
      sp.gravity = -0.4;
      sp.drag = 1.4;
      sp.delay = delay + this.r(0, 0.15);
      sp.life = this.r(0.7, 1.2);
      sp.size0 = this.r(0.09, 0.15);
      sp.size1 = sp.size0 * 0.6;
      sp.seed = this.rand();
      sp.emission = 1.1;
      sp.flicker = flicker;
      lightUp(sp, light);
      L.emit(this.clock.now);
    }
  }

  chips(x: number, y: number, z: number, n: number, spreadR: number, speed: number, light: ElementLight): void {
    const L = this.L.matter;
    const sp = L.spec;
    for (let i = 0; i < n; i++) {
      resetSprite(sp, MatterShape.Chip);
      const a = this.rand() * TAU;
      const v = this.r(2.5, 6) * speed;
      sp.x = x + Math.cos(a) * spreadR * this.rand();
      sp.y = y + this.r(-0.3, 0.5);
      sp.z = z + Math.sin(a) * spreadR * this.rand();
      sp.vx = Math.cos(a) * v;
      sp.vy = this.r(2, 6) * Math.max(0.6, speed);
      sp.vz = Math.sin(a) * v;
      sp.gravity = 16;
      sp.drag = 0.6;
      sp.life = this.r(1.0, 1.6);
      sp.size0 = sp.size1 = this.r(0.16, 0.38);
      sp.rot = this.rand() * TAU;
      sp.spin = this.r(-9, 9);
      sp.seed = this.rand();
      matter(sp, MATTER.stone, light, 0.9);
      L.emit(this.clock.now);
    }
  }

  dust(x: number, y: number, z: number, n: number, radius: number, size: number): void {
    const L = this.L.matter;
    const sp = L.spec;
    for (let i = 0; i < n; i++) {
      resetSprite(sp, MatterShape.Smoke);
      const a = this.rand() * TAU;
      const rr = radius * this.r(0.5, 1);
      sp.x = x + Math.cos(a) * rr;
      sp.y = Math.max(0.2, y + this.r(0.1, 0.6));
      sp.z = z + Math.sin(a) * rr;
      sp.vx = Math.cos(a) * this.r(0.6, 1.6);
      sp.vy = this.r(0.3, 0.9);
      sp.vz = Math.sin(a) * this.r(0.6, 1.6);
      sp.drag = 1.8;
      sp.delay = this.r(0, 0.08);
      sp.life = this.r(0.8, 1.2);
      sp.size0 = 0.5 * size;
      sp.size1 = 1.3 * size;
      sp.rot = this.rand() * TAU;
      sp.seed = this.rand();
      sp.opacity = 0.28;
      matter(sp, MATTER.dust, null, 0);
      L.emit(this.clock.now);
    }
  }

  zigzag(
    x: number,
    y: number,
    z: number,
    dx: number,
    dy: number,
    dz: number,
    length: number,
    segs: number,
    width: number,
    delay: number,
    life: number,
    light: ElementLight,
  ): void {
    const dl = Math.hypot(dx, dy, dz) || 1;
    dx /= dl;
    dy /= dl;
    dz /= dl;
    const st = this.L.strokes.spec;
    let px = x;
    let py = y;
    let pz = z;
    const step = length / segs;
    for (let i = 1; i <= segs; i++) {
      const j = i === segs ? 0.3 : 1;
      const nx = x + dx * step * i + this.r(-0.5, 0.5) * step * j;
      const ny = y + dy * step * i + this.r(-0.5, 0.5) * step * j;
      const nz = z + dz * step * i + this.r(-0.5, 0.5) * step * j;
      resetStroke(st, StrokeStyle.Bolt);
      st.ax = px;
      st.ay = py;
      st.az = pz;
      st.bx = nx;
      st.by = ny;
      st.bz = nz;
      st.delay = delay + i * 0.006;
      st.life = life;
      st.widthA = width * (1 - ((i - 1) / segs) * 0.6);
      st.widthB = width * (1 - (i / segs) * 0.6);
      st.seed = this.rand();
      st.intensity = 1.3;
      lightUp(st, light);
      this.L.strokes.emit(this.clock.now);
      px = nx;
      py = ny;
      pz = nz;
    }
  }

  /** A jagged bolt from the sky onto a ground point, with branches and an optional impact. */
  bolt(x: number, z: number, scale: number, delay: number, impact: boolean, light: ElementLight = THUNDER): void {
    const now = this.clock.now;
    const st = this.L.strokes.spec;
    const segs = Math.round(5 + 6 * Math.min(1, this.density));
    const top = 12.5;
    const tx = x + this.r(-1.6, 1.6);
    const tz = z + this.r(-1.2, 0.6);
    let px = tx;
    let py = top;
    let pz = tz;
    let ox = 0;
    let oz = 0;
    const jag = 0.75 * scale;
    for (let i = 1; i <= segs; i++) {
      const t = i / segs;
      ox = ox * 0.45 + (this.rand() - 0.5) * jag * 2;
      oz = oz * 0.45 + (this.rand() - 0.5) * jag * 2;
      const pin = i === segs ? 0 : 1 - t * t;
      const nx = tx + (x - tx) * t + ox * pin;
      const ny = top + (0.05 - top) * t;
      const nz = tz + (z - tz) * t + oz * pin;
      resetStroke(st, StrokeStyle.Bolt);
      st.ax = px;
      st.ay = py;
      st.az = pz;
      st.bx = nx;
      st.by = ny;
      st.bz = nz;
      st.delay = delay + t * 0.035;
      st.life = 0.46;
      st.widthA = (0.26 + 0.14 * (t - 1 / segs)) * scale;
      st.widthB = (0.26 + 0.14 * t) * scale;
      st.seed = this.rand();
      st.intensity = 1.2;
      lightUp(st, light);
      this.L.strokes.emit(now);
      const branchChance = 0.35 * Math.min(1, this.density + 0.2);
      if (i >= 2 && i <= segs - 2 && this.rand() < branchChance) {
        const ba = this.rand() * TAU;
        this.branch(nx, ny, nz, Math.cos(ba), Math.sin(ba), 1.5 * scale, st.widthB * 0.55, st.delay, light);
      }
      px = nx;
      py = ny;
      pz = nz;
    }
    if (!impact) return;
    const d = delay + 0.03;
    this.flash(x, 0.7, z, 1.0 * scale, 2.0 * scale, 0.14, light, 1.2, d);
    this.sparks(x, 0.3, z, 0, TAU, this.count(7, this.L.glow), 0.8 * scale, d, light);
    this.motes(x, 0.3, z, 0.8 * scale, this.count(3, this.L.glow), light, d + 0.05, 1.2);
    this.decal(DecalKind.Burst, x, z, 1.4 * scale, this.rand() * TAU, 0, 1.3, light, 1.0, 0.9, 0, d);
    if (scale >= 1.1) this.decal(DecalKind.Ring, x, z, 2.4 * scale, 0, 0, 0.32, light, 0.8, 0.8, 0, d);
  }

  private branch(
    x: number,
    y: number,
    z: number,
    dx: number,
    dz: number,
    length: number,
    width: number,
    delay: number,
    light: ElementLight,
  ): void {
    const st = this.L.strokes.spec;
    let px = x;
    let py = y;
    let pz = z;
    const segs = 3;
    for (let i = 1; i <= segs; i++) {
      const t = i / segs;
      const nx = x + dx * length * t + this.r(-0.25, 0.25);
      const ny = Math.max(0.1, y - length * 0.9 * t + this.r(-0.2, 0.2));
      const nz = z + dz * length * t + this.r(-0.25, 0.25);
      resetStroke(st, StrokeStyle.Bolt);
      st.ax = px;
      st.ay = py;
      st.az = pz;
      st.bx = nx;
      st.by = ny;
      st.bz = nz;
      st.delay = delay + t * 0.02;
      st.life = 0.3;
      st.widthA = width * (1.15 - (t - 1 / segs));
      st.widthB = width * (1.15 - t);
      st.seed = this.rand();
      st.intensity = 1.2;
      lightUp(st, light);
      this.L.strokes.emit(this.clock.now);
      px = nx;
      py = ny;
      pz = nz;
    }
  }

  /** Glowing crack web spreading over the ground from a point; cools into scorch lines. */
  crackWeb(x: number, z: number, radius: number, delay: number, light: ElementLight, arms0 = 7): void {
    const now = this.clock.now;
    const st = this.L.strokes.spec;
    const arms = Math.max(3, Math.min(9, Math.round(arms0 * this.density)));
    const base = this.rand() * TAU;
    for (let k = 0; k < arms; k++) {
      const a0 = base + (k / arms) * TAU + this.r(-0.25, 0.25);
      const len = radius * this.r(0.65, 1.05);
      const segs = 4;
      let px = x + Math.cos(a0) * 0.25;
      let pz = z + Math.sin(a0) * 0.25;
      let a = a0;
      for (let i = 1; i <= segs; i++) {
        a += this.r(-0.5, 0.5);
        const step = len / segs;
        const nx = px + Math.cos(a) * step;
        const nz = pz + Math.sin(a) * step;
        resetStroke(st, StrokeStyle.Crack);
        st.ax = px;
        st.ay = 0.045;
        st.az = pz;
        st.bx = nx;
        st.by = 0.045;
        st.bz = nz;
        st.delay = delay + (i - 1) * 0.03;
        st.life = 1.2;
        st.widthA = 0.2 * (1.1 - ((i - 1) / segs) * 0.7);
        st.widthB = 0.2 * (1.1 - (i / segs) * 0.7);
        st.seed = this.rand();
        st.flat = 1;
        st.reveal = 0.03;
        st.intensity = 1.3;
        st.opacity = 0.9;
        lightUp(st, light);
        this.L.strokes.emit(now);
        if (i === 2 && this.rand() < 0.6) {
          const ba = a + (this.rand() < 0.5 ? -1 : 1) * this.r(0.6, 1.1);
          st.ax = nx;
          st.az = nz;
          st.bx = nx + Math.cos(ba) * step * 0.9;
          st.bz = nz + Math.sin(ba) * step * 0.9;
          st.delay = delay + i * 0.03;
          st.widthA = st.widthB;
          st.widthB *= 0.4;
          st.seed = this.rand();
          this.L.strokes.emit(now);
        }
        px = nx;
        pz = nz;
      }
    }
  }

  decal(
    kind: number,
    x: number,
    z: number,
    radius: number,
    facing: number,
    extent: number,
    life: number,
    light: ElementLight,
    intensity: number,
    opacity: number,
    param: number,
    delay = 0,
  ): void {
    const d = this.L.decals.spec;
    d.kind = kind;
    d.x = x;
    d.y = kind === DecalKind.Flash ? 0.04 : kind === DecalKind.Ring ? 0.038 : 0.034;
    d.z = z;
    d.delay = delay;
    d.radius = radius;
    d.facing = facing;
    d.extent = extent;
    d.life = life;
    d.seed = this.rand();
    d.intensity = intensity;
    d.opacity = opacity;
    d.r = light.glow.r;
    d.g = light.glow.g;
    d.b = light.glow.b;
    d.param = param;
    this.L.decals.emit(this.clock.now);
  }

  heavenCharge(x: number, y: number, z: number, windup: number, radius: number): void {
    const now = this.clock.now;
    const L = this.L.glow;
    const sp = L.spec;
    const n = this.count(12, L);
    for (let i = 0; i < n; i++) {
      resetSprite(sp, GlowShape.Spark);
      const a = (i / n) * TAU + this.r(-0.2, 0.2);
      const rr = this.r(2.2, 3.6);
      const sy = this.r(0.2, 2.6);
      sp.x = x + Math.cos(a) * rr;
      sp.y = sy;
      sp.z = z + Math.sin(a) * rr;
      const t = windup * this.r(0.7, 1);
      sp.vx = (x - sp.x) / t;
      sp.vy = (y - sy) / t;
      sp.vz = (z - sp.z) / t;
      sp.drag = 0.001;
      sp.delay = windup - t;
      sp.life = t;
      sp.size0 = 0.08;
      sp.size1 = 0.12;
      sp.stretch = 0.05;
      sp.seed = this.rand();
      sp.emission = 1.3;
      lightUp(sp, THUNDER);
      L.emit(now);
    }
    this.flash(x, y, z, 0.4, 1.4, windup, THUNDER, 0.8);
    this.decal(DecalKind.Sigil, x, z, radius, this.rand() * TAU, 0, windup + 0.08, THUNDER, 0.55, 1, this.rand() * TAU);
  }

  heavenStrike(x: number, z: number, radius: number): void {
    this.bolt(x, z, 1.2, 0, false);
    const nb = Math.max(2, Math.min(6, Math.round(4 * this.density)));
    const base = this.rand() * TAU;
    for (let i = 0; i < nb; i++) {
      const a = base + (i / nb) * TAU + this.r(-0.3, 0.3);
      const rr = radius * this.r(0.4, 0.92);
      this.bolt(x + Math.cos(a) * rr, z + Math.sin(a) * rr, this.r(0.8, 1.05), 0.03 + this.r(0, 0.14), true);
    }
    this.decal(DecalKind.Burst, x, z, radius * 1.1, this.rand() * TAU, 0, 1.8, THUNDER, 0.45, 1, 0);
    this.decal(DecalKind.Ring, x, z, radius * 1.45, 0, 0, 0.45, THUNDER, 0.6, 1, 0);
    this.decal(DecalKind.Flash, x, z, radius * 1.15, 0, 0, 0.3, THUNDER, 0.3, 0, 0);
    this.flash(x, 1.2, z, 1.8, 3.6, 0.16, THUNDER, 0.7);
    this.sparks(x, 0.6, z, 0, TAU, this.count(18, this.L.glow), 1.2, 0, THUNDER);
    this.motes(x, 0.3, z, radius * 0.8, this.count(10, this.L.glow), THUNDER, 0.1, 1.3);
    this.dust(x, 0, z, this.count(6, this.L.matter), radius * 0.85, 1.2);
  }

  thunderBurst(x: number, y: number, z: number): void {
    this.bolt(x, z, 1.15, 0, false);
    this.crackWeb(x, z, 2.5, 0.02, THUNDER);
    for (let i = 0; i < 3; i++) {
      const a = this.rand() * TAU;
      this.zigzag(
        x + Math.cos(a) * 0.35,
        y * this.r(0.4, 1.3),
        z + Math.sin(a) * 0.35,
        Math.cos(a + 1.6),
        this.r(-0.8, 0.8),
        Math.sin(a + 1.6),
        this.r(0.8, 1.2),
        3,
        0.24,
        i * 0.04,
        0.26,
        THUNDER,
      );
    }
    this.decal(DecalKind.Burst, x, z, 2.2, this.rand() * TAU, 0, 1.2, THUNDER, 1.2, 0.9, 0);
    this.ring(x, y, z, 0.5, 3.2, 0.24, THUNDER, 1.0);
    this.flash(x, y, z, 1.6, 3.4, 0.15, THUNDER, 2.2);
    this.sparks(x, y, z, 0, TAU, this.count(16, this.L.glow), 1.1, 0, THUNDER);
  }

  rune(x: number, y: number, z: number, stacks: number): number {
    const L = this.L.glow;
    const sp = L.spec;
    resetSprite(sp, GlowShape.Rune);
    sp.x = x;
    sp.y = y;
    sp.z = z;
    sp.life = 0.6;
    sp.size0 = 0.55 + 0.08 * stacks;
    sp.size1 = 0.8 + 0.1 * stacks;
    sp.seed = this.rand();
    sp.param = stacks;
    sp.emission = 1.3;
    lightUp(sp, THUNDER);
    return L.emit(this.clock.now);
  }

  orbit(x: number, y: number, z: number, radius: number, speed: number, phase: number, life: number, spark: boolean): number {
    const L = this.L.glow;
    const sp = L.spec;
    resetSprite(sp, spark ? GlowShape.Spark : GlowShape.Mote);
    sp.x = x;
    sp.y = y;
    sp.z = z;
    sp.vx = radius;
    sp.vy = speed;
    sp.vz = phase;
    sp.orbit = 1;
    sp.life = life;
    sp.size0 = sp.size1 = (spark ? 0.2 : 0.16) + radius * 0.08;
    sp.stretch = spark ? 0.5 : 0;
    sp.seed = this.rand();
    sp.emission = 1.8;
    sp.flicker = spark ? 0.6 : 0.3;
    lightUp(sp, spark ? THUNDER : PURIFY_LIGHT);
    return L.emit(this.clock.now);
  }

  ghost(x: number, y: number, z: number, height: number, light: ElementLight, opacity: number, life: number, delay = 0): void {
    const L = this.L.matter;
    const sp = L.spec;
    resetSprite(sp, MatterShape.Ghost);
    sp.x = x;
    sp.y = y + height * 0.5;
    sp.z = z;
    sp.delay = delay;
    sp.life = life;
    sp.size0 = sp.size1 = height / 0.85;
    sp.seed = this.rand();
    sp.opacity = opacity;
    matter(sp, MATTER.ghost, light, 0.9 * opacity);
    L.emit(this.clock.now);
  }

  flick(x: number, y: number, z: number, dx: number, dz: number, size: number): void {
    const st = this.L.strokes.spec;
    const side = this.rand() < 0.5 ? -1 : 1;
    let px = x - dz * side * 0.4 * size;
    let py = y + 0.3 * size;
    let pz = z + dx * side * 0.4 * size;
    const segs = 4;
    for (let i = 1; i <= segs; i++) {
      const t = i / segs;
      const curl = Math.sin(t * Math.PI) * 0.35 * size;
      const nx = x - dz * side * (0.4 - t * 0.8) * size + dx * (t * 0.9 * size + curl * 0.3);
      const ny = y + (0.3 - t * 0.6) * size + curl * 0.4;
      const nz = z + dx * side * (0.4 - t * 0.8) * size + dz * (t * 0.9 * size + curl * 0.3);
      resetStroke(st, StrokeStyle.Streak);
      st.ax = px;
      st.ay = py;
      st.az = pz;
      st.bx = nx;
      st.by = ny;
      st.bz = nz;
      st.delay = (i - 1) * 0.015;
      st.life = 0.34;
      st.widthA = 0.26 * size * (1.05 - ((i - 1) / segs) * 0.8);
      st.widthB = 0.26 * size * (1.05 - t * 0.8);
      st.seed = this.rand();
      st.reveal = 0.02;
      st.intensity = 1.5;
      lightUp(st, GHOST_LIGHT);
      this.L.strokes.emit(this.clock.now);
      px = nx;
      py = ny;
      pz = nz;
    }
  }

  miasmaPlume(x: number, z: number, height: number, radius: number, n: number, sizeK: number): void {
    const L = this.L.matter;
    const sp = L.spec;
    for (let i = 0; i < n; i++) {
      resetSprite(sp, MatterShape.Smoke);
      const a = this.rand() * TAU;
      const rr = radius * 0.8 * Math.sqrt(this.rand());
      sp.x = x + Math.cos(a) * rr;
      sp.y = 0.2 + height * 0.85 * this.rand();
      sp.z = z + Math.sin(a) * rr;
      sp.vx = Math.cos(a) * this.r(0.1, 0.5);
      sp.vy = this.r(0.7, 1.5);
      sp.vz = Math.sin(a) * this.r(0.1, 0.5);
      sp.gravity = -1.3;
      sp.drag = 0.8;
      sp.delay = this.r(0, 0.18);
      sp.life = this.r(1.0, 1.7);
      sp.size0 = 0.35 * sizeK;
      sp.size1 = 1.35 * sizeK;
      sp.rot = this.rand() * TAU;
      sp.seed = this.rand();
      sp.opacity = 0.85;
      matter(sp, MATTER.miasma, EMBER_LIGHT, 0.9);
      L.emit(this.clock.now);
    }
  }

  embers(x: number, y: number, z: number, radius: number, n: number, delay: number): void {
    this.motes(x, y, z, radius, n, EMBER_LIGHT, delay, 1.6, 0.8);
  }

  purify(x: number, z: number, radius: number, height: number, n: number, delay: number): void {
    this.motes(x, height * 0.4, z, radius, n, PURIFY_LIGHT, delay, 1.1, 0.3);
    this.decal(DecalKind.Ring, x, z, radius * 2.2 + 0.8, 0, 0, 0.6, PURIFY_LIGHT, 1, 0.3, 0, delay);
    this.flash(x, height * 0.5, z, height * 0.5, height * 1.1, 0.35, PURIFY_LIGHT, 0.7, delay);
  }

  miasmaWisps(x: number, z: number, radius: number, n: number): void {
    const L = this.L.matter;
    const sp = L.spec;
    for (let i = 0; i < n; i++) {
      resetSprite(sp, MatterShape.Smoke);
      const a = this.rand() * TAU;
      const rr = radius * 0.6 * this.rand();
      sp.x = x + Math.cos(a) * rr;
      sp.y = 0.2;
      sp.z = z + Math.sin(a) * rr;
      sp.vx = -Math.sin(a) * 0.6;
      sp.vy = this.r(1.2, 2.3);
      sp.vz = Math.cos(a) * 0.6;
      sp.gravity = -0.4;
      sp.drag = 1.2;
      sp.delay = this.r(0.05, 0.35);
      sp.life = this.r(0.7, 1.1);
      sp.size0 = 0.3;
      sp.size1 = 0.9;
      sp.rot = this.rand() * TAU;
      sp.seed = this.rand();
      sp.opacity = 0.8;
      matter(sp, MATTER.miasma, MIASMA_LIGHT, 0.6);
      L.emit(this.clock.now);
    }
  }

  converge(x: number, y: number, z: number, radius: number, n: number, time: number, light: ElementLight): void {
    const L = this.L.glow;
    const sp = L.spec;
    for (let i = 0; i < n; i++) {
      resetSprite(sp, GlowShape.Mote);
      const a = this.rand() * TAU;
      const sx = x + Math.cos(a) * radius;
      const sy = y + this.r(0, 1.2);
      const sz = z + Math.sin(a) * radius;
      const t = time * this.r(0.7, 1);
      sp.x = sx;
      sp.y = sy;
      sp.z = sz;
      sp.vx = (x - sx) / t;
      sp.vy = (y - sy) / t;
      sp.vz = (z - sz) / t;
      sp.drag = 0.001;
      sp.life = t;
      sp.size0 = 0.14;
      sp.size1 = 0.08;
      sp.seed = this.rand();
      sp.emission = 1.2;
      lightUp(sp, light);
      L.emit(this.clock.now);
    }
  }

  dashStroke(ax: number, az: number, bx: number, bz: number, y: number, first: boolean): void {
    const st = this.L.strokes.spec;
    const now = this.clock.now;
    const dx = bx - ax;
    const dz = bz - az;
    const len = Math.hypot(dx, dz) || 1;
    const nx = -dz / len;
    const nz = dx / len;
    const mid = this.r(-0.25, 0.25);
    const mx = (ax + bx) * 0.5 + nx * mid;
    const mz = (az + bz) * 0.5 + nz * mid;
    const my = y + this.r(-0.15, 0.15);
    resetStroke(st, StrokeStyle.Streak);
    st.ax = ax;
    st.ay = y;
    st.az = az;
    st.bx = bx;
    st.by = y;
    st.bz = bz;
    st.life = 0.3;
    st.widthA = first ? 0.3 : 0.85;
    st.widthB = 0.85;
    st.seed = this.rand();
    st.intensity = 0.7;
    lightUp(st, THUNDER);
    this.L.strokes.emit(now);
    for (let i = 0; i < 2; i++) {
      resetStroke(st, StrokeStyle.Bolt);
      st.ax = i === 0 ? ax : mx;
      st.ay = i === 0 ? y : my;
      st.az = i === 0 ? az : mz;
      st.bx = i === 0 ? mx : bx;
      st.by = i === 0 ? my : y;
      st.bz = i === 0 ? mz : bz;
      st.life = 0.42;
      st.widthA = first && i === 0 ? 0.16 : 0.36;
      st.widthB = 0.36;
      st.seed = this.rand();
      st.intensity = 1.4;
      lightUp(st, THUNDER);
      this.L.strokes.emit(now);
    }
    resetStroke(st, StrokeStyle.Scorch);
    st.ax = ax;
    st.ay = 0.042;
    st.az = az;
    st.bx = bx;
    st.by = 0.042;
    st.bz = bz;
    st.life = 1.0;
    st.widthA = first ? 0.22 : 0.48;
    st.widthB = 0.48;
    st.seed = this.rand();
    st.flat = 1;
    st.intensity = 1.2;
    st.opacity = 0.55;
    lightUp(st, THUNDER);
    this.L.strokes.emit(now);
  }

  thrustLine(x: number, z: number, dirX: number, dirZ: number, from: number, to: number, light: ElementLight): void {
    const st = this.L.strokes.spec;
    resetStroke(st, StrokeStyle.Streak);
    st.ax = x + dirX * from;
    st.ay = 0.05;
    st.az = z + dirZ * from;
    st.bx = x + dirX * to;
    st.by = 0.05;
    st.bz = z + dirZ * to;
    st.life = 0.32;
    st.widthA = st.widthB = 0.3;
    st.seed = this.rand();
    st.flat = 1;
    st.reveal = 0.06;
    st.intensity = 0.9;
    lightUp(st, light);
    this.L.strokes.emit(this.clock.now);
  }
}
