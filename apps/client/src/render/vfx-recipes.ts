import { Color } from 'three/webgpu';
import type { ElementKind, HitWeight } from '@xianmi/shared';
import { inkColors, pigmentColor, type PigmentName } from './palette';
import { DecalKind, type DecalLayer } from './vfx-ground';
import { InkShape, LightShape, type SpriteLayer, type SpriteSpec } from './vfx-sprites';
import { StrokeStyle, type StrokeLayer } from './vfx-strokes';
import type { VfxClock } from './vfx-pool';

const TAU = Math.PI * 2;

export const WEIGHT_INDEX: Readonly<Record<HitWeight, number>> = { light: 0, medium: 1, heavy: 2, burst: 3 };
const WEIGHT_SCALE = [0.75, 1, 1.3, 1.65] as const;

const ELEMENT_PIGMENT: Readonly<Record<ElementKind, PigmentName | null>> = {
  none: null,
  thunder: 'gamboge',
  fire: 'cinnabar',
  water: 'azurite',
  wind: 'indigo',
  wood: 'malachite',
  earth: 'ochre',
};

const PIGMENTS: Readonly<Record<PigmentName, Color>> = {
  cinnabar: pigmentColor('cinnabar'),
  gamboge: pigmentColor('gamboge'),
  azurite: pigmentColor('azurite'),
  indigo: pigmentColor('indigo'),
  malachite: pigmentColor('malachite'),
  ochre: pigmentColor('ochre'),
  seal: pigmentColor('seal'),
};

const WHITE = new Color('#fffdf4');
const scratch = new Color();

export function elementPigment(e: ElementKind): Color | null {
  const name = ELEMENT_PIGMENT[e];
  return name ? PIGMENTS[name] : null;
}

export function pigment(name: PigmentName): Color {
  return PIGMENTS[name];
}

function inkColor(v: number, out: Color): Color {
  const x = Math.min(5, Math.max(0, v * 5));
  const i = Math.min(4, Math.floor(x));
  return out.copy(inkColors[i]!).lerp(inkColors[i + 1]!, x - i);
}

function paintInk(s: SpriteSpec, v: number, tint: Color | null = null, amount = 0): void {
  inkColor(v, scratch);
  if (tint && amount > 0) scratch.lerp(tint, amount);
  s.r = scratch.r;
  s.g = scratch.g;
  s.b = scratch.b;
}

function paint(s: SpriteSpec, c: Color): void {
  s.r = c.r;
  s.g = c.g;
  s.b = c.b;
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
  s.wet = 0;
  s.param = 0;
}

export interface FxLayers {
  ink: SpriteLayer;
  light: SpriteLayer;
  strokes: StrokeLayer;
  decals: DecalLayer;
}

/** Effect recipes: each one composes sprites, strokes and decals into a single painted beat. */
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
    element: ElementKind,
    crit: boolean,
  ): void {
    const now = this.clock.now;
    const s = WEIGHT_SCALE[weight]! * (crit ? 1.15 : 1);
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
    const pig = elementPigment(element);
    const thunder = element === 'thunder';
    const inkTint = thunder ? null : pig;

    const ink = this.L.ink;
    const sp = ink.spec;
    const blots = weight >= 1 ? 3 : 2;
    for (let i = 0; i < blots; i++) {
      resetSprite(sp, InkShape.Blot);
      const main = i === 0;
      const side = main ? 0 : (i === 1 ? 1 : -1) * this.r(0.15, 0.35);
      sp.x = x - dirZ * side;
      sp.y = y + this.r(-0.1, 0.15);
      sp.z = z + dirX * side;
      const sp0 = main ? 3.4 : this.r(1.6, 2.6);
      sp.vx = dirX * sp0 * s;
      sp.vy = this.r(0.1, 0.6);
      sp.vz = dirZ * sp0 * s;
      sp.drag = 9;
      sp.life = 0.34 + 0.1 * weight + this.r(0, 0.08);
      sp.size0 = (main ? 0.38 : 0.22) * s;
      sp.size1 = (main ? 0.78 : 0.42) * s;
      sp.stretch = main ? 0.38 : 0.3;
      sp.wet = 1;
      sp.seed = this.rand();
      sp.opacity = main ? 0.94 : 0.85;
      paintInk(sp, main ? 0.06 : 0.14, inkTint, 0.3);
      ink.emit(now);
    }

    const drops = this.count([5, 8, 12, 16][weight]!, ink);
    for (let i = 0; i < drops; i++) {
      resetSprite(sp, InkShape.Blot);
      const a = heading + (this.rand() - 0.5) * 1.5;
      const v = this.r(3, 7.5) * s;
      sp.x = x;
      sp.y = y;
      sp.z = z;
      sp.vx = Math.cos(a) * v;
      sp.vy = this.r(1, 4.2);
      sp.vz = Math.sin(a) * v;
      sp.gravity = 13;
      sp.drag = 1.3;
      sp.life = this.r(0.5, 0.85);
      sp.size0 = this.r(0.05, 0.13) * (0.75 + 0.35 * s);
      sp.size1 = sp.size0 * 1.15;
      sp.stretch = 0.09;
      sp.wet = 0.5;
      sp.seed = this.rand();
      sp.opacity = 0.95;
      paintInk(sp, this.r(0, 0.18), inkTint, 0.45);
      ink.emit(now);
    }

    if (weight >= 2) {
      const puffs = this.count(weight === 3 ? 3 : 2, ink);
      for (let i = 0; i < puffs; i++) {
        resetSprite(sp, InkShape.Smoke);
        sp.x = x + this.r(-0.2, 0.2);
        sp.y = y + this.r(-0.2, 0.3);
        sp.z = z + this.r(-0.2, 0.2);
        sp.vx = dirX * this.r(0.6, 1.4);
        sp.vy = this.r(0.2, 0.6);
        sp.vz = dirZ * this.r(0.6, 1.4);
        sp.drag = 2;
        sp.life = this.r(0.55, 0.8);
        sp.size0 = 0.5 * s;
        sp.size1 = 1.5 * s;
        sp.rot = this.rand() * TAU;
        sp.wet = 1;
        sp.seed = this.rand();
        sp.opacity = 0.5;
        paintInk(sp, 0.45, inkTint, 0.3);
        ink.emit(now);
      }
    }

    if (weight >= 1) {
      const d = this.L.decals.spec;
      d.kind = DecalKind.Stain;
      d.x = x + dirX * 0.45;
      d.y = 0.032;
      d.z = z + dirZ * 0.45;
      d.delay = 0.05;
      d.radius = 0.45 * s + 0.25;
      d.facing = heading;
      d.extent = 0;
      d.life = 1.2 + 0.2 * weight;
      d.seed = this.rand();
      d.tone = 0.12;
      d.opacity = 0.6;
      d.ar = d.ag = d.ab = 0;
      d.param = 0;
      if (inkTint) {
        d.ar = inkTint.r;
        d.ag = inkTint.g;
        d.ab = inkTint.b;
      }
      this.L.decals.emit(now);
    }

    if (thunder && pig) {
      this.sparks(x, y, z, heading, 2.6, this.count([4, 6, 9, 12][weight]!, this.L.light), s, 0);
      this.flash(x, y, z, 0.7 * s, 1.25 * s, 0.09 + 0.03 * weight, pig, 0.9);
      if (weight >= 1) {
        const arcs = weight >= 2 ? 2 : 1;
        for (let i = 0; i < arcs; i++) {
          const a = heading + (this.rand() - 0.5) * 1.6;
          this.zigzag(x, y, z, Math.cos(a), this.r(-0.3, 0.5), Math.sin(a), 0.7 * s, 3, 0.08, 0, 0.22);
        }
      }
    } else if (element === 'earth') {
      this.chips(x, y, z, this.count([2, 3, 5, 7][weight]!, ink), 0.6, 0.6);
    }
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
  ): void {
    const L = this.L.light;
    const sp = L.spec;
    const gold = PIGMENTS.gamboge;
    for (let i = 0; i < n; i++) {
      resetSprite(sp, LightShape.Spark);
      const a = heading + (this.rand() - 0.5) * spread;
      const v = this.r(5.5, 12) * scale;
      sp.x = x;
      sp.y = y;
      sp.z = z;
      sp.vx = Math.cos(a) * v;
      sp.vy = this.r(-0.5, 4.5);
      sp.vz = Math.sin(a) * v;
      sp.gravity = 7;
      sp.drag = 5;
      sp.delay = delay + this.r(0, 0.03);
      sp.life = this.r(0.16, 0.32);
      sp.size0 = 0.1;
      sp.size1 = 0.07;
      sp.stretch = 0.09;
      sp.seed = this.rand();
      paint(sp, gold);
      L.emit(this.clock.now);
    }
  }

  flash(
    x: number,
    y: number,
    z: number,
    size0: number,
    size1: number,
    life: number,
    color: Color,
    opacity: number,
    delay = 0,
  ): void {
    const L = this.L.light;
    const sp = L.spec;
    resetSprite(sp, LightShape.Flash);
    sp.x = x;
    sp.y = y;
    sp.z = z;
    sp.delay = delay;
    sp.life = life;
    sp.size0 = size0;
    sp.size1 = size1;
    sp.seed = this.rand();
    sp.opacity = opacity;
    paint(sp, color);
    L.emit(this.clock.now);
  }

  chips(x: number, y: number, z: number, n: number, spreadR: number, speed: number): void {
    const L = this.L.ink;
    const sp = L.spec;
    const ochre = PIGMENTS.ochre;
    for (let i = 0; i < n; i++) {
      resetSprite(sp, InkShape.Chip);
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
      paintInk(sp, this.r(0.35, 0.6), ochre, this.r(0.25, 0.6));
      L.emit(this.clock.now);
    }
  }

  dust(x: number, y: number, z: number, n: number, radius: number, size: number, tint: Color | null): void {
    const L = this.L.ink;
    const sp = L.spec;
    for (let i = 0; i < n; i++) {
      resetSprite(sp, InkShape.Smoke);
      const a = this.rand() * TAU;
      const rr = radius * this.r(0.5, 1);
      sp.x = x + Math.cos(a) * rr;
      sp.y = y + this.r(0.1, 0.6);
      sp.z = z + Math.sin(a) * rr;
      sp.vx = Math.cos(a) * this.r(0.6, 1.6);
      sp.vy = this.r(0.3, 0.9);
      sp.vz = Math.sin(a) * this.r(0.6, 1.6);
      sp.drag = 1.8;
      sp.delay = this.r(0, 0.08);
      sp.life = this.r(0.8, 1.2);
      sp.size0 = 0.5 * size;
      sp.size1 = 1.7 * size;
      sp.rot = this.rand() * TAU;
      sp.wet = 1;
      sp.seed = this.rand();
      sp.opacity = 0.55;
      paintInk(sp, 0.62, tint, 0.4);
      L.emit(this.clock.now);
    }
  }

  /** Short camera-facing lightning zigzag from a point along a direction. */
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
      st.ax = px;
      st.ay = py;
      st.az = pz;
      st.bx = nx;
      st.by = ny;
      st.bz = nz;
      st.delay = delay + i * 0.006;
      st.life = life;
      st.widthA = width * (1 - (i - 1) / segs * 0.6);
      st.widthB = width * (1 - i / segs * 0.6);
      st.seed = this.rand();
      st.style = StrokeStyle.Lightning;
      st.flat = 0;
      st.reveal = 0;
      st.tone = 0;
      st.opacity = 1;
      this.L.strokes.emit(this.clock.now);
      px = nx;
      py = ny;
      pz = nz;
    }
  }

  /** A jagged bolt from the sky onto a ground point, with branches and an impact. */
  bolt(x: number, z: number, scale: number, delay: number, impact: boolean): void {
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
      st.ax = px;
      st.ay = py;
      st.az = pz;
      st.bx = nx;
      st.by = ny;
      st.bz = nz;
      st.delay = delay + t * 0.035;
      st.life = 0.46;
      st.widthA = (0.12 + 0.1 * (t - 1 / segs)) * scale;
      st.widthB = (0.12 + 0.1 * t) * scale;
      st.seed = this.rand();
      st.style = StrokeStyle.Lightning;
      st.flat = 0;
      st.reveal = 0;
      st.tone = 0;
      st.opacity = 1;
      this.L.strokes.emit(now);
      if (i >= 2 && i <= segs - 2 && this.rand() < 0.35 * Math.min(1, this.density + 0.2)) {
        const ba = this.rand() * TAU;
        this.branch(nx, ny, nz, Math.cos(ba), Math.sin(ba), 1.4 * scale, st.widthB * 0.5, st.delay);
      }
      px = nx;
      py = ny;
      pz = nz;
    }
    if (!impact) return;
    const gold = PIGMENTS.gamboge;
    this.flash(x, 0.6, z, 1.2 * scale, 2.4 * scale, 0.14, gold, 0.95, delay + 0.03);
    this.sparks(x, 0.3, z, 0, TAU, this.count(5, this.L.light), 0.8 * scale, delay + 0.03);
    const d = this.L.decals.spec;
    d.kind = DecalKind.Burst;
    d.x = x;
    d.y = 0.034;
    d.z = z;
    d.delay = delay + 0.03;
    d.radius = 1.25 * scale;
    d.facing = this.rand() * TAU;
    d.extent = 0;
    d.life = 1.2;
    d.seed = this.rand();
    d.tone = 0.05;
    d.opacity = 0.85;
    d.ar = gold.r;
    d.ag = gold.g;
    d.ab = gold.b;
    d.param = 1;
    this.L.decals.emit(now);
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
  ): void {
    const st = this.L.strokes.spec;
    let px = x;
    let py = y;
    let pz = z;
    const segs = 3;
    for (let i = 1; i <= segs; i++) {
      const t = i / segs;
      const nx = x + dx * length * t + this.r(-0.25, 0.25);
      const ny = y - length * 0.9 * t + this.r(-0.2, 0.2);
      const nz = z + dz * length * t + this.r(-0.25, 0.25);
      st.ax = px;
      st.ay = py;
      st.az = pz;
      st.bx = nx;
      st.by = Math.max(0.1, ny);
      st.bz = nz;
      st.delay = delay + t * 0.02;
      st.life = 0.3;
      st.widthA = width * (1.15 - (t - 1 / segs));
      st.widthB = width * (1.15 - t);
      st.seed = this.rand();
      st.style = StrokeStyle.Lightning;
      st.flat = 0;
      st.reveal = 0;
      st.tone = 0;
      st.opacity = 0.9;
      this.L.strokes.emit(this.clock.now);
      px = nx;
      py = Math.max(0.1, ny);
      pz = nz;
    }
  }

  /** Golden crackle web spreading over the ground from a point. */
  crackWeb(x: number, z: number, radius: number, delay: number): void {
    const now = this.clock.now;
    const st = this.L.strokes.spec;
    const arms = Math.max(3, Math.min(9, Math.round(7 * this.density)));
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
        st.ax = px;
        st.ay = 0.045;
        st.az = pz;
        st.bx = nx;
        st.by = 0.045;
        st.bz = nz;
        st.delay = delay + (i - 1) * 0.03;
        st.life = 1.1;
        st.widthA = 0.11 * (1.1 - (i - 1) / segs * 0.7);
        st.widthB = 0.11 * (1.1 - i / segs * 0.7);
        st.seed = this.rand();
        st.style = StrokeStyle.Crack;
        st.flat = 1;
        st.reveal = 0.03;
        st.tone = 0.05;
        st.opacity = 1;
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

  /** Dark radial ground fissures (earth impacts). */
  fissures(x: number, z: number, radius: number, n: number, delay: number): void {
    const st = this.L.strokes.spec;
    for (let k = 0; k < n; k++) {
      let a = this.rand() * TAU;
      let px = x + Math.cos(a) * radius * 0.3;
      let pz = z + Math.sin(a) * radius * 0.3;
      for (let i = 1; i <= 3; i++) {
        a += this.r(-0.45, 0.45);
        const step = radius * this.r(0.2, 0.32);
        const nx = px + Math.cos(a) * step;
        const nz = pz + Math.sin(a) * step;
        st.ax = px;
        st.ay = 0.044;
        st.az = pz;
        st.bx = nx;
        st.by = 0.044;
        st.bz = nz;
        st.delay = delay + i * 0.03;
        st.life = 1.4;
        st.widthA = 0.13 * (1.2 - (i - 1) * 0.3);
        st.widthB = 0.13 * (1.2 - i * 0.3);
        st.seed = this.rand();
        st.style = StrokeStyle.Brush;
        st.flat = 1;
        st.reveal = 0.04;
        st.tone = 0.05;
        st.opacity = 0.9;
        this.L.strokes.emit(this.clock.now);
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
    tone: number,
    opacity: number,
    accent: Color | null,
    param: number,
    delay = 0,
  ): void {
    const d = this.L.decals.spec;
    d.kind = kind;
    d.x = x;
    d.y = kind === DecalKind.Flash ? 0.038 : 0.034;
    d.z = z;
    d.delay = delay;
    d.radius = radius;
    d.facing = facing;
    d.extent = extent;
    d.life = life;
    d.seed = this.rand();
    d.tone = tone;
    d.opacity = opacity;
    d.ar = accent ? accent.r : 0;
    d.ag = accent ? accent.g : 0;
    d.ab = accent ? accent.b : 0;
    d.param = param;
    this.L.decals.emit(this.clock.now);
  }

  heavenCharge(x: number, y: number, z: number, windup: number): void {
    const now = this.clock.now;
    const L = this.L.light;
    const sp = L.spec;
    const n = this.count(10, L);
    const gold = PIGMENTS.gamboge;
    for (let i = 0; i < n; i++) {
      resetSprite(sp, LightShape.Spark);
      const a = (i / n) * TAU + this.r(-0.2, 0.2);
      const rr = this.r(2.2, 3.4);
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
      sp.size0 = 0.09;
      sp.size1 = 0.12;
      sp.stretch = 0.05;
      sp.seed = this.rand();
      paint(sp, gold);
      L.emit(now);
    }
    this.flash(x, y, z, 0.4, 1.6, windup, gold, 0.55);
    this.decal(DecalKind.Pool, x, z, 1.5, 0, 0, windup + 0.5, 0.12, 0.55, null, windup);
  }

  heavenStrike(x: number, z: number, radius: number): void {
    const gold = PIGMENTS.gamboge;
    this.bolt(x, z, 1.35, 0, false);
    const nb = Math.max(2, Math.min(8, Math.round(6 * this.density)));
    const base = this.rand() * TAU;
    for (let i = 0; i < nb; i++) {
      const a = base + (i / nb) * TAU + this.r(-0.3, 0.3);
      const rr = radius * this.r(0.4, 0.92);
      this.bolt(x + Math.cos(a) * rr, z + Math.sin(a) * rr, this.r(0.8, 1.05), 0.03 + this.r(0, 0.14), true);
    }
    this.decal(DecalKind.Burst, x, z, radius * 1.12, this.rand() * TAU, 0, 1.7, 0.04, 0.9, gold, 1);
    this.decal(DecalKind.Flash, x, z, radius * 1.7, 0, 0, 0.34, 0, 0.8, gold, 1);
    this.flash(x, 1.2, z, 5, 7.5, 0.17, gold, 0.85);
    const L = this.L.ink;
    const sp = L.spec;
    const n = this.count(14, L);
    for (let i = 0; i < n; i++) {
      resetSprite(sp, InkShape.Blot);
      const a = this.rand() * TAU;
      const v = this.r(5, 9);
      sp.x = x + Math.cos(a) * 0.8;
      sp.y = 0.5;
      sp.z = z + Math.sin(a) * 0.8;
      sp.vx = Math.cos(a) * v;
      sp.vy = this.r(2, 4.5);
      sp.vz = Math.sin(a) * v;
      sp.gravity = 14;
      sp.drag = 1.1;
      sp.life = this.r(0.6, 0.9);
      sp.size0 = this.r(0.08, 0.18);
      sp.size1 = sp.size0 * 1.2;
      sp.stretch = 0.08;
      sp.wet = 0.5;
      sp.seed = this.rand();
      paintInk(sp, this.r(0, 0.15));
      L.emit(this.clock.now);
    }
    this.dust(x, 0, z, this.count(6, L), radius * 0.8, 1.1, null);
  }

  thunderBurst(x: number, y: number, z: number): void {
    const gold = PIGMENTS.gamboge;
    this.bolt(x, z, 1.15, 0, false);
    this.crackWeb(x, z, 2.4, 0.02);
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
        0.08,
        i * 0.04,
        0.24,
      );
    }
    this.decal(DecalKind.Burst, x, z, 2.3, this.rand() * TAU, 0, 1.1, 0.06, 0.85, gold, 1);
    this.flash(x, y, z, 1.6, 3.2, 0.14, gold, 0.95);
    this.sparks(x, y, z, 0, TAU, this.count(14, this.L.light), 1.1, 0);
  }

  rune(x: number, y: number, z: number, stacks: number): number {
    const L = this.L.light;
    const sp = L.spec;
    resetSprite(sp, LightShape.Rune);
    sp.x = x;
    sp.y = y;
    sp.z = z;
    sp.vy = 0.25;
    sp.drag = 4;
    sp.life = 0.55;
    sp.size0 = 0.5 + 0.08 * stacks;
    sp.size1 = 0.72 + 0.1 * stacks;
    sp.seed = this.rand();
    sp.param = stacks;
    paint(sp, PIGMENTS.gamboge);
    return L.emit(this.clock.now);
  }

  orbitSpark(x: number, y: number, z: number, radius: number, speed: number, phase: number, life: number, light: boolean): number {
    const L = light ? this.L.light : this.L.ink;
    const sp = L.spec;
    resetSprite(sp, light ? LightShape.Spark : InkShape.Blot);
    sp.x = x;
    sp.y = y;
    sp.z = z;
    sp.vx = radius;
    sp.vy = speed;
    sp.vz = phase;
    sp.orbit = 1;
    sp.life = life;
    sp.size0 = sp.size1 = light ? 0.13 : 0.09;
    sp.stretch = light ? 0.45 : 0.25;
    sp.seed = this.rand();
    if (light) paint(sp, PIGMENTS.gamboge);
    else paintInk(sp, 0.05);
    return L.emit(this.clock.now);
  }

  afterimage(x: number, y: number, z: number, height: number, tone: number, opacity: number, life: number, delay = 0): void {
    const L = this.L.ink;
    const sp = L.spec;
    resetSprite(sp, InkShape.Figure);
    sp.x = x;
    sp.y = y + height * 0.5;
    sp.z = z;
    sp.delay = delay;
    sp.life = life;
    sp.size0 = sp.size1 = height / 0.85;
    sp.seed = this.rand();
    sp.opacity = opacity;
    paintInk(sp, tone);
    L.emit(this.clock.now);
  }

  brushFlick(x: number, y: number, z: number, dx: number, dz: number, size: number): void {
    const st = this.L.strokes.spec;
    const side = this.rand() < 0.5 ? -1 : 1;
    let px = x - dz * side * 0.35 * size;
    let py = y + 0.25 * size;
    let pz = z + dx * side * 0.35 * size;
    const segs = 4;
    for (let i = 1; i <= segs; i++) {
      const t = i / segs;
      const curl = Math.sin(t * Math.PI) * 0.3 * size;
      const nx = x - dz * side * (0.35 - t * 0.7) * size + dx * (t * 0.9 * size) + dx * curl * 0.3;
      const ny = y + (0.25 - t * 0.55) * size + curl * 0.4;
      const nz = z + dx * side * (0.35 - t * 0.7) * size + dz * (t * 0.9 * size) + dz * curl * 0.3;
      st.ax = px;
      st.ay = py;
      st.az = pz;
      st.bx = nx;
      st.by = ny;
      st.bz = nz;
      st.delay = (i - 1) * 0.018;
      st.life = 0.42;
      st.widthA = 0.16 * size * (1.05 - (i - 1) / segs * 0.85);
      st.widthB = 0.16 * size * (1.05 - t * 0.85);
      st.seed = this.rand();
      st.style = StrokeStyle.Brush;
      st.flat = 0;
      st.reveal = 0.02;
      st.tone = 0.05;
      st.opacity = 0.95;
      this.L.strokes.emit(this.clock.now);
      px = nx;
      py = ny;
      pz = nz;
    }
  }

  droplets(
    x: number,
    y: number,
    z: number,
    n: number,
    dx: number,
    dz: number,
    spread: number,
    speed: number,
    up: number,
    tone: number,
    delay: number,
  ): void {
    const L = this.L.ink;
    const sp = L.spec;
    const heading = Math.atan2(dz, dx);
    for (let i = 0; i < n; i++) {
      resetSprite(sp, InkShape.Blot);
      const a = heading + (this.rand() - 0.5) * spread;
      const v = speed * this.r(0.5, 1);
      sp.x = x;
      sp.y = y;
      sp.z = z;
      sp.vx = Math.cos(a) * v;
      sp.vy = up * this.r(0.6, 1);
      sp.vz = Math.sin(a) * v;
      sp.gravity = 12;
      sp.drag = 1.2;
      sp.delay = delay + this.r(0, 0.12);
      sp.life = this.r(0.5, 0.9);
      sp.size0 = this.r(0.05, 0.12);
      sp.size1 = sp.size0 * 1.1;
      sp.stretch = 0.09;
      sp.wet = 0.5;
      sp.seed = this.rand();
      paintInk(sp, tone + this.r(0, 0.1));
      L.emit(this.clock.now);
    }
  }

  inkPlume(x: number, z: number, height: number, radius: number, n: number, sizeK: number): void {
    const L = this.L.ink;
    const sp = L.spec;
    for (let i = 0; i < n; i++) {
      resetSprite(sp, InkShape.Smoke);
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
      sp.life = this.r(1.1, 1.9);
      sp.size0 = 0.35 * sizeK;
      sp.size1 = 1.35 * sizeK;
      sp.rot = this.rand() * TAU;
      sp.wet = 1;
      sp.seed = this.rand();
      sp.opacity = 0.78;
      paintInk(sp, this.r(0.08, 0.32));
      L.emit(this.clock.now);
    }
  }

  wisps(x: number, z: number, radius: number, n: number): void {
    const L = this.L.ink;
    const sp = L.spec;
    for (let i = 0; i < n; i++) {
      resetSprite(sp, InkShape.Smoke);
      const a = this.rand() * TAU;
      const rr = radius * 0.6 * this.rand();
      sp.x = x + Math.cos(a) * rr;
      sp.y = 0.15;
      sp.z = z + Math.sin(a) * rr;
      sp.vy = this.r(1.2, 2.3);
      sp.gravity = -0.4;
      sp.drag = 1.2;
      sp.delay = this.r(0.05, 0.3);
      sp.life = this.r(0.6, 1.0);
      sp.size0 = 0.25;
      sp.size1 = 0.75;
      sp.rot = this.rand() * TAU;
      sp.wet = 1;
      sp.seed = this.rand();
      sp.opacity = 0.7;
      paintInk(sp, this.r(0.08, 0.3));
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
    const mid = this.r(-0.22, 0.22);
    const mx = (ax + bx) * 0.5 + nx * mid;
    const mz = (az + bz) * 0.5 + nz * mid;
    const my = y + this.r(-0.12, 0.12);
    for (let i = 0; i < 2; i++) {
      st.ax = i === 0 ? ax : mx;
      st.ay = i === 0 ? y : my;
      st.az = i === 0 ? az : mz;
      st.bx = i === 0 ? mx : bx;
      st.by = i === 0 ? my : y;
      st.bz = i === 0 ? mz : bz;
      st.delay = 0;
      st.life = 0.42;
      st.widthA = first && i === 0 ? 0.08 : 0.17;
      st.widthB = 0.17;
      st.seed = this.rand();
      st.style = StrokeStyle.Lightning;
      st.flat = 0;
      st.reveal = 0;
      st.tone = 0;
      st.opacity = 1;
      this.L.strokes.emit(now);
    }
    st.ax = ax;
    st.ay = 0.042;
    st.az = az;
    st.bx = bx;
    st.by = 0.042;
    st.bz = bz;
    st.life = 0.75;
    st.widthA = first ? 0.2 : 0.42;
    st.widthB = 0.42;
    st.seed = this.rand();
    st.style = StrokeStyle.Brush;
    st.flat = 1;
    st.reveal = 0;
    st.tone = 0.3;
    st.opacity = 0.5;
    this.L.strokes.emit(now);
  }

  whiteFlash(x: number, y: number, z: number, size: number): void {
    this.flash(x, y, z, size * 0.6, size, 0.1, WHITE, 0.7);
  }
}
