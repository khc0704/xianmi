import {
  BufferAttribute,
  BufferGeometry,
  CatmullRomCurve3,
  DataTexture,
  LinearFilter,
  LinearMipmapLinearFilter,
  RGBAFormat,
  SRGBColorSpace,
  UnsignedByteType,
  Vector3,
} from 'three/webgpu';
import { mergeGeometries, tube } from './geometry';
import { rng } from './random';

const ATLAS = 1024;
const CELL = ATLAS / 2;

export type FoliageCell = 'pineTop' | 'pineSide' | 'bamboo' | 'peach';

const CELLS: Record<FoliageCell, readonly [number, number]> = {
  pineTop: [0, 0],
  pineSide: [1, 0],
  bamboo: [0, 1],
  peach: [1, 1],
};

type Ctx = CanvasRenderingContext2D;
type Rand = () => number;

function lerpColor(a: readonly number[], b: readonly number[], t: number): string {
  const k = Math.min(1, Math.max(0, t));
  const c = a.map((v, i) => Math.round(v + (b[i]! - v) * k));
  return `rgb(${c[0]},${c[1]},${c[2]})`;
}

const NEEDLE_DARK = [26, 54, 40];
const NEEDLE_MID = [52, 96, 62];
const NEEDLE_LIGHT = [128, 174, 104];

function needle(ctx: Ctx, x: number, y: number, ang: number, len: number, width: number, t0: number, t1: number): void {
  const mx = x + Math.cos(ang) * len * 0.5;
  const my = y + Math.sin(ang) * len * 0.5;
  ctx.lineWidth = width;
  ctx.strokeStyle = lerpColor(NEEDLE_DARK, NEEDLE_MID, t0 * 2);
  ctx.beginPath();
  ctx.moveTo(x, y);
  ctx.lineTo(mx, my);
  ctx.stroke();
  ctx.lineWidth = width * 0.8;
  ctx.strokeStyle = lerpColor(NEEDLE_MID, NEEDLE_LIGHT, t1);
  ctx.beginPath();
  ctx.moveTo(mx, my);
  ctx.lineTo(x + Math.cos(ang) * len, y + Math.sin(ang) * len);
  ctx.stroke();
}

function twig(ctx: Ctx, pts: [number, number][], w0: number, w1: number): void {
  for (let i = 1; i < pts.length; i++) {
    ctx.lineWidth = w0 + (w1 - w0) * (i / pts.length);
    ctx.strokeStyle = 'rgb(74,52,38)';
    ctx.beginPath();
    ctx.moveTo(pts[i - 1]![0], pts[i - 1]![1]);
    ctx.lineTo(pts[i]![0], pts[i]![1]);
    ctx.stroke();
  }
}

function tuft(ctx: Ctx, x: number, y: number, size: number, light: number, r: Rand): void {
  for (let i = 0; i < 30; i++) {
    const a = r() * Math.PI * 2;
    needle(ctx, x, y, a, size * (0.55 + r() * 0.45), 2.6, 0.1, light + (r() - 0.5) * 0.3);
  }
}

function drawPineTop(ctx: Ctx, ox: number, oy: number, r: Rand): void {
  const cx = ox + CELL / 2;
  const cy = oy + CELL / 2;
  for (let k = 0; k < 7; k++) {
    const a = (k / 7) * Math.PI * 2 + r();
    twig(ctx, [[cx, cy], [cx + Math.cos(a) * 90, cy + Math.sin(a) * 90], [cx + Math.cos(a + 0.3) * 160, cy + Math.sin(a + 0.3) * 160]], 4, 2);
  }
  for (let k = 0; k < 30; k++) {
    const a = r() * Math.PI * 2;
    const d = Math.sqrt(r()) * 150;
    tuft(ctx, cx + Math.cos(a) * d, cy + Math.sin(a) * d, 70 - d * 0.15, 0.25 + (1 - d / 150) * 0.15, r);
  }
  for (let k = 0; k < 22; k++) {
    const a = r() * Math.PI * 2;
    const d = 120 + r() * 50;
    tuft(ctx, cx + Math.cos(a) * d, cy + Math.sin(a) * d, 55, 0.7 + r() * 0.3, r);
  }
}

function drawPineSide(ctx: Ctx, ox: number, oy: number, r: Rand): void {
  const pts: [number, number][] = [];
  for (let s = 0; s <= 6; s++) {
    const t = s / 6;
    pts.push([ox + 50 + t * 412, oy + 400 - Math.sin(t * Math.PI) * 30]);
  }
  for (let s = 0; s < 60; s++) {
    const t = s / 60;
    const x = ox + 60 + t * 392;
    const y = oy + 400 - Math.sin(t * Math.PI) * 30;
    const envelope = 0.45 + Math.sin(t * Math.PI) * 0.55;
    for (let k = 0; k < 3; k++) {
      const ang = -Math.PI / 2 + (r() - 0.5) * 2.3;
      needle(ctx, x, y, ang, (80 + r() * 110) * envelope, 3, 0.2, 0.5 + r() * 0.5);
    }
    needle(ctx, x, y, Math.PI / 2 + (r() - 0.5) * 1.6, 25 + r() * 30, 2.6, 0, 0.2);
  }
  twig(ctx, pts, 6, 3);
}

function drawBamboo(ctx: Ctx, ox: number, oy: number, r: Rand): void {
  const pts: [number, number][] = [];
  for (let s = 0; s <= 5; s++) {
    const t = s / 5;
    pts.push([ox + 250 + Math.sin(t * 2) * 50, oy + 30 + t * 300]);
  }
  ctx.lineCap = 'round';
  for (let k = 0; k < 9; k++) {
    const t = 0.1 + (k / 9) * 0.9;
    const bx = ox + 250 + Math.sin(t * 2) * 50;
    const by = oy + 30 + t * 300;
    const ang = Math.PI / 2 + (k % 2 ? 1 : -1) * (0.35 + r() * 0.6);
    const len = 170 + r() * 70;
    const w = 20 + r() * 9;
    const dx = Math.cos(ang);
    const dy = Math.sin(ang);
    const tx = bx + dx * len;
    const ty = by + dy * len;
    const grad = ctx.createLinearGradient(bx, by, tx, ty);
    grad.addColorStop(0, 'rgb(46,86,44)');
    grad.addColorStop(0.6, 'rgb(98,140,70)');
    grad.addColorStop(1, 'rgb(150,182,98)');
    ctx.fillStyle = grad;
    ctx.beginPath();
    ctx.moveTo(bx, by);
    ctx.quadraticCurveTo(bx + dx * len * 0.35 - dy * w, by + dy * len * 0.35 + dx * w, tx, ty);
    ctx.quadraticCurveTo(bx + dx * len * 0.35 + dy * w, by + dy * len * 0.35 - dx * w, bx, by);
    ctx.fill();
    ctx.lineWidth = 1.5;
    ctx.strokeStyle = 'rgba(190,214,140,0.8)';
    ctx.beginPath();
    ctx.moveTo(bx, by);
    ctx.lineTo(bx + dx * len * 0.9, by + dy * len * 0.9);
    ctx.stroke();
  }
  twig(ctx, pts, 5, 3);
}

function drawPeach(ctx: Ctx, ox: number, oy: number, r: Rand): void {
  const cx = ox + CELL / 2;
  const cy = oy + CELL / 2;
  twig(ctx, [[ox + 70, oy + 470], [cx - 40, cy + 60], [cx + 60, cy - 40], [ox + 430, oy + 90]], 9, 4);
  twig(ctx, [[cx - 40, cy + 60], [cx - 120, cy - 60], [cx - 150, oy + 90]], 6, 3);
  twig(ctx, [[cx + 60, cy - 40], [cx + 150, cy + 60], [ox + 450, cy + 120]], 5, 3);
  for (let k = 0; k < 5; k++) {
    const a = r() * Math.PI * 2;
    const x = cx + Math.cos(a) * 150;
    const y = cy + Math.sin(a) * 150;
    ctx.fillStyle = lerpColor([60, 104, 52], [120, 160, 80], r());
    ctx.beginPath();
    ctx.ellipse(x, y, 34, 12, a, 0, Math.PI * 2);
    ctx.fill();
  }
  for (let k = 0; k < 16; k++) {
    const a = r() * Math.PI * 2;
    const d = Math.sqrt(r()) * 175;
    const x = cx + Math.cos(a) * d;
    const y = cy + Math.sin(a) * d;
    const size = k < 12 ? 30 + r() * 16 : 12 + r() * 6;
    const spin = r() * Math.PI;
    for (let p = 0; p < 5; p++) {
      const pa = spin + (p / 5) * Math.PI * 2;
      const px = x + Math.cos(pa) * size * 0.55;
      const py = y + Math.sin(pa) * size * 0.55;
      const grad = ctx.createRadialGradient(x, y, size * 0.1, x, y, size * 1.1);
      grad.addColorStop(0, 'rgb(214,96,132)');
      grad.addColorStop(0.55, 'rgb(244,170,192)');
      grad.addColorStop(1, 'rgb(253,232,238)');
      ctx.fillStyle = grad;
      ctx.beginPath();
      ctx.ellipse(px, py, size * 0.55, size * 0.42, pa, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.fillStyle = 'rgb(240,196,90)';
    ctx.beginPath();
    ctx.arc(x, y, size * 0.14, 0, Math.PI * 2);
    ctx.fill();
  }
}

function bleed(data: Uint8ClampedArray): void {
  for (const [cx, cy] of Object.values(CELLS)) {
    let sr = 0;
    let sg = 0;
    let sb = 0;
    let n = 0;
    const each = (fn: (i: number) => void) => {
      for (let y = cy * CELL; y < (cy + 1) * CELL; y++) {
        for (let x = cx * CELL; x < (cx + 1) * CELL; x++) fn((y * ATLAS + x) * 4);
      }
    };
    each((i) => {
      if (data[i + 3]! > 200) {
        sr += data[i]!;
        sg += data[i + 1]!;
        sb += data[i + 2]!;
        n++;
      }
    });
    if (n === 0) continue;
    each((i) => {
      if (data[i + 3]! < 60) {
        data[i] = sr / n;
        data[i + 1] = sg / n;
        data[i + 2] = sb / n;
      }
    });
  }
}

let atlas: DataTexture | null = null;

export function foliageAtlas(): DataTexture {
  if (atlas) return atlas;
  const canvas = document.createElement('canvas');
  canvas.width = ATLAS;
  canvas.height = ATLAS;
  const ctx = canvas.getContext('2d')!;
  ctx.lineCap = 'round';
  const r = rng(0xf011);
  drawPineTop(ctx, 0, 0, r);
  drawPineSide(ctx, CELL, 0, r);
  drawBamboo(ctx, 0, CELL, r);
  drawPeach(ctx, CELL, CELL, r);
  const img = ctx.getImageData(0, 0, ATLAS, ATLAS);
  bleed(img.data);
  atlas = new DataTexture(new Uint8Array(img.data.buffer), ATLAS, ATLAS, RGBAFormat, UnsignedByteType);
  atlas.colorSpace = SRGBColorSpace;
  atlas.generateMipmaps = true;
  atlas.minFilter = LinearMipmapLinearFilter;
  atlas.magFilter = LinearFilter;
  atlas.anisotropy = 4;
  atlas.needsUpdate = true;
  return atlas;
}

type Sway = (p: Vector3) => number;

const UP = new Vector3(0, 1, 0);

function card(
  center: Vector3,
  normal: Vector3,
  up: Vector3,
  width: number,
  height: number,
  cell: FoliageCell,
  dome: Vector3,
  tone: number,
  sway: Sway,
): BufferGeometry {
  const n = normal.clone().normalize();
  const b = up.clone().addScaledVector(n, -up.dot(n));
  if (b.lengthSq() < 1e-6) b.set(1, 0, 0).addScaledVector(n, -n.x);
  b.normalize();
  const t = b.clone().cross(n).normalize();
  const [cx, cy] = CELLS[cell];
  const pos: number[] = [];
  const nrm: number[] = [];
  const uv: number[] = [];
  const ink: number[] = [];
  const p = new Vector3();
  const d = new Vector3();
  for (const [a, c] of [[-0.5, -0.5], [0.5, -0.5], [0.5, 0.5], [-0.5, 0.5]] as const) {
    p.copy(center).addScaledVector(t, a * width).addScaledVector(b, c * height);
    d.copy(p).sub(dome).normalize();
    pos.push(p.x, p.y, p.z);
    nrm.push(d.x, d.y, d.z);
    uv.push((cx + a + 0.5) / 2, (cy + 0.5 - c) / 2);
    ink.push(Math.min(1, Math.max(0, tone + c * 0.3)), 1, sway(p));
  }
  const g = new BufferGeometry();
  g.setAttribute('position', new BufferAttribute(new Float32Array(pos), 3));
  g.setAttribute('normal', new BufferAttribute(new Float32Array(nrm), 3));
  g.setAttribute('uv', new BufferAttribute(new Float32Array(uv), 2));
  g.setAttribute('ink', new BufferAttribute(new Float32Array(ink), 3));
  g.setIndex([0, 1, 2, 0, 2, 3]);
  return g;
}

const swayBy = (height: number, power = 2): Sway => (p) => Math.pow(Math.max(0, p.y) / height, power);

function needlePad(parts: BufferGeometry[], center: Vector3, radius: number, r: Rand, sway: Sway): void {
  const dome = center.clone().add(new Vector3(0, -radius * 0.9, 0));
  const count = Math.round(9 + radius * 9);
  for (let k = 0; k < count; k++) {
    const a = r() * Math.PI * 2;
    const d = Math.sqrt(r()) * radius * 0.8;
    const under = k % 3 === 0 ? -0.28 : 0;
    const c = new Vector3(center.x + Math.cos(a) * d * 1.15, center.y + under + (r() - 0.4) * 0.26 - (d / radius) * 0.18, center.z + Math.sin(a) * d);
    const lean = (d / radius) * 0.55;
    const normal = new Vector3(Math.cos(a) * lean + (r() - 0.5) * 0.3, 1, Math.sin(a) * lean + (r() - 0.5) * 0.3);
    const spin = r() * Math.PI * 2;
    const size = 0.75 + r() * 0.45;
    const tone = 0.5 + (c.y - center.y) * 1.2 + (d / radius) * 0.25;
    parts.push(card(c, normal, new Vector3(Math.cos(spin), 0, Math.sin(spin)), size, size, 'pineTop', dome, tone, sway));
  }
  const rim = Math.max(3, Math.round(radius * 3));
  for (let k = 0; k < rim; k++) {
    const a = (k / rim) * Math.PI * 2 + r() * 0.6;
    const c = new Vector3(center.x + Math.cos(a) * radius * 0.85, center.y - 0.05, center.z + Math.sin(a) * radius * 0.75);
    const w = 0.9 + r() * 0.5;
    parts.push(card(c, new Vector3(Math.cos(a), 0.3, Math.sin(a)), UP, w, w * 0.6, 'pineSide', dome, 0.35, sway));
  }
}

export function pineGeometry(seed: number): BufferGeometry {
  const r = rng(seed);
  const H = 6.5 + r() * 2.5;
  const sway = swayBy(H, 2);
  const parts: BufferGeometry[] = [];
  const lean = new Vector3((r() - 0.5) * 1.6, 0, (r() - 0.5) * 1.1);
  const trunkPts: Vector3[] = [];
  for (let i = 0; i <= 6; i++) {
    const t = i / 6;
    trunkPts.push(
      new Vector3(
        lean.x * t * t + Math.sin(t * 5.1 + seed) * 0.38 * t,
        t * H,
        lean.z * t * t + Math.cos(t * 4.3 + seed * 0.7) * 0.32 * t,
      ),
    );
  }
  parts.push(tube(trunkPts, 0.36, 0.1, (t) => 0.42 - 0.12 * t, sway, 8, 18));
  parts.push(tube([new Vector3(0, -0.1, 0), new Vector3(0, 0.3, 0), new Vector3(lean.x * 0.02, 0.7, 0)], 0.55, 0.33, () => 0.36, sway, 8, 3));
  const trunk = new CatmullRomCurve3(trunkPts);
  const tiers = 5 + Math.floor(r() * 2);
  for (let i = 0; i < tiers; i++) {
    const t = 0.36 + (i / (tiers - 1)) * 0.52;
    const base = trunk.getPointAt(t);
    const ang = i * 2.4 + seed + r() * 0.7;
    const len = (1 - t) * 4.6 + 1.1 + r() * 0.8;
    const dir = new Vector3(Math.cos(ang), 0.04 + r() * 0.08, Math.sin(ang)).normalize();
    const mid = base.clone().addScaledVector(dir, len * 0.5).add(new Vector3(0, -0.2 - r() * 0.2, 0));
    const end = base.clone().addScaledVector(dir, len).add(new Vector3(0, 0.25 + r() * 0.2, 0));
    parts.push(tube([base, mid, end], 0.14 * (1.2 - t), 0.04, () => 0.3, sway, 5, 7));
    needlePad(parts, end.clone().add(new Vector3(0, 0.12, 0)), 0.85 + len * 0.3, r, sway);
    if (len > 2.6) needlePad(parts, mid.clone().add(new Vector3(0, 0.3, 0)), 0.75, r, sway);
  }
  needlePad(parts, trunk.getPointAt(1).add(new Vector3(0, 0.15, 0)), 1.35, r, sway);
  return mergeGeometries(parts);
}

export function bambooGeometry(seed: number): BufferGeometry {
  const r = rng(seed);
  const parts: BufferGeometry[] = [];
  const culms = 7 + Math.floor(r() * 3);
  for (let c = 0; c < culms; c++) {
    const ox = (r() - 0.5) * 1.4;
    const oz = (r() - 0.5) * 1.4;
    const H = 5.5 + r() * 3.5;
    const bend = new Vector3((r() - 0.5) * 1.4, 0, (r() - 0.5) * 1.4);
    const pts = [0, 0.33, 0.66, 1].map((t) => new Vector3(ox + bend.x * t * t, t * H, oz + bend.z * t * t));
    const sway = swayBy(H, 1.6);
    const nodes = Math.round(H / 0.55);
    parts.push(
      tube(pts, 0.06, 0.035, (t) => ((t * nodes) % 1 < 0.1 ? 0.18 : 0.5 - t * 0.08), sway, 5, nodes * 2),
    );
    const curve = new CatmullRomCurve3(pts);
    const leaves = 9 + Math.floor(r() * 5);
    for (let l = 0; l < leaves; l++) {
      const t = 0.42 + (l / leaves) * 0.58;
      const at = curve.getPointAt(t);
      const ang = r() * Math.PI * 2;
      const out = new Vector3(Math.cos(ang), 0, Math.sin(ang));
      const h = 0.9 + r() * 0.35;
      const center = at.clone().addScaledVector(out, 0.3).add(new Vector3(0, -h * 0.3, 0));
      const dome = at.clone().addScaledVector(out, -0.4).add(new Vector3(0, 0.4, 0));
      const up = UP.clone().addScaledVector(out, 0.35);
      parts.push(card(center, out.clone().add(new Vector3(0, 0.35, 0)), up, h * 0.8, h, 'bamboo', dome, 0.35 + t * 0.5, sway));
    }
  }
  return mergeGeometries(parts);
}

export function peachGeometry(seed: number): BufferGeometry {
  const r = rng(seed);
  const parts: BufferGeometry[] = [];
  const H = 4.2;
  const sway = swayBy(H + 1, 2);
  const crown = new Vector3(0.3, 2.6, 0.1);
  const trunkPts = [
    new Vector3(0, 0, 0),
    new Vector3(0.5, 1.2, 0.1),
    new Vector3(-0.2, 2.2, 0.3),
    new Vector3(0.4, 3.3, -0.1),
    new Vector3(1.0, H, 0.2),
  ];
  parts.push(tube(trunkPts, 0.3, 0.08, (t) => 0.3 - 0.1 * t, sway, 7, 12));
  const trunk = new CatmullRomCurve3(trunkPts);
  const blossomAt = (p: Vector3) => {
    const out = p.clone().sub(crown);
    out.y = Math.max(0.2, out.y + 0.6);
    const normal = out.normalize().add(new Vector3((r() - 0.5) * 0.8, (r() - 0.5) * 0.4, (r() - 0.5) * 0.8));
    const s = 0.85 + r() * 0.5;
    parts.push(card(p, normal, UP, s, s, 'peach', crown, 0.5 + (p.y - crown.y) * 0.15, sway));
  };
  const branch = (from: Vector3, dir: Vector3, len: number, depth: number) => {
    const p1 = from.clone().addScaledVector(dir, len * 0.5);
    p1.x += (r() - 0.5) * 0.4;
    p1.y += (r() - 0.5) * 0.3;
    const dir2 = dir.clone().add(new Vector3((r() - 0.5) * 0.9, (r() - 0.3) * 0.5, (r() - 0.5) * 0.9)).normalize();
    const p2 = p1.clone().addScaledVector(dir2, len * 0.5);
    parts.push(tube([from, p1, p2], 0.07 * (depth + 1), 0.025, () => 0.24, sway, 4, 4));
    const nb = 3 + Math.floor(r() * 3);
    for (let i = 0; i < nb; i++) blossomAt(p1.clone().lerp(p2, r()).add(new Vector3((r() - 0.5) * 0.3, r() * 0.15, (r() - 0.5) * 0.3)));
    blossomAt(p2);
    if (depth > 0) {
      for (let i = 0; i < 2; i++) {
        const d = dir2.clone().add(new Vector3((r() - 0.5) * 1.4, r() * 0.4, (r() - 0.5) * 1.4)).normalize();
        branch(p2, d, len * 0.6, depth - 1);
      }
    }
  };
  for (let i = 0; i < 26; i++) {
    const a = r() * Math.PI * 2;
    const d = Math.sqrt(r());
    const p = new Vector3(crown.x + Math.cos(a) * d * 2.1, crown.y + 0.7 + (r() - 0.35) * 1.3, crown.z + Math.sin(a) * d * 2.1);
    blossomAt(p);
  }
  for (let i = 0; i < 5; i++) {
    const from = trunk.getPointAt(Math.min(1, 0.35 + i * 0.14));
    const ang = (i / 5) * Math.PI * 2 + r();
    branch(from, new Vector3(Math.cos(ang), 0.45 + r() * 0.3, Math.sin(ang)).normalize(), 1.8 + r() * 0.8, 1);
  }
  return mergeGeometries(parts);
}
