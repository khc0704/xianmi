// 小墨妖 (inkling): a living ink blot (~0.9 m). Owner: technical artist #2. See docs/tech/enemies.md.
import {
  Group,
  LatheGeometry,
  Matrix4,
  Mesh,
  SphereGeometry,
  Vector2,
  Vector3,
  Vector4,
  type BufferGeometry,
  type MeshBasicNodeMaterial,
} from 'three/webgpu';
import { sin, time, vec2 } from 'three/tsl';
import type { CharacterAnimState, CharacterVisual } from './characters';
import { blend, mergeSkinned, skinBy, skinRigid, weldNormals, type Influences } from './enemy-geometry';
import {
  FX_KEY,
  RUNE_ANGLE_KEY,
  RUNE_SCALE_KEY,
  createEnemyBodyMaterial,
  createEnemyFxGeometry,
  createEnemyFxMaterial,
  type EnemyFxOptions,
} from './enemy-material';
import {
  Rig,
  RuneOrbit,
  Sphere,
  clamp01,
  damp,
  easeIn,
  easeOut,
  instanceSeed,
  newAnim,
  newProgress,
  readAnim,
  skillProgress,
  smooth,
  wiggle,
  type BoneDef,
} from './enemy-rig';
import { paint, tube } from './geometry';
import { noiseAt, type InkMaterial } from './materials';
import { valueNoise2, valueNoise3 } from './random';

const ROOT = 0;
const BASE = 1;
const BELLY = 2;
const HEAD = 3;
const EYES = 4;
const MOUTH = 5;
const LEGS = [6, 7, 8, 9, 10, 11] as const;
const CROWN = 12;

const LEG_ANGLES = [0.62, -0.62, 1.62, -1.62, 2.55, -2.55];
const LEG_LENGTH = [0.6, 0.58, 0.66, 0.62, 0.56, 0.6];
const TRIPOD = [1, -1, -1, 1, 1, -1];
const LEG_ATTACH_R = 0.24;

const BONES: BoneDef[] = [
  { parent: -1, at: [0, 0, 0] },
  { parent: ROOT, at: [0, 0, 0] },
  { parent: BASE, at: [0, 0.3, 0] },
  { parent: BELLY, at: [0, 0.56, 0.04] },
  { parent: HEAD, at: [0, 0.6, 0.36] },
  { parent: HEAD, at: [0, 0.43, 0.36] },
  ...LEG_ANGLES.map((a) => ({ parent: BASE, at: [Math.sin(a) * LEG_ATTACH_R, 0.1, Math.cos(a) * LEG_ATTACH_R] as const })),
  { parent: HEAD, at: [0, 0.74, -0.12] },
];

const T = { body: 0.24, drip: 0.06, horn: 0.02, leg: 0.1, eye: 1, tooth: 1 } as const;

const PROFILE: readonly (readonly [number, number])[] = [
  [0.0, 0.0],
  [0.36, 0.0],
  [0.52, 0.012],
  [0.5, 0.035],
  [0.43, 0.08],
  [0.395, 0.16],
  [0.385, 0.28],
  [0.372, 0.42],
  [0.342, 0.54],
  [0.29, 0.65],
  [0.21, 0.74],
  [0.11, 0.8],
  [0.0, 0.822],
];

function profileR(y: number): number {
  for (let i = 1; i < PROFILE.length; i++) {
    const [r1, y1] = PROFILE[i]!;
    const [r0, y0] = PROFILE[i - 1]!;
    if (y <= y1) return r0 + ((r1 - r0) * (y - y0)) / Math.max(1e-6, y1 - y0);
  }
  return 0;
}

const hunch = (y: number) => 0.075 * Math.min(1, Math.max(0, (y - 0.3) / 0.5)) ** 1.5;
const lump = (x: number, y: number, z: number) => (valueNoise3(x * 4.2 + 3.1, y * 4.2, z * 4.2 - 1.3) - 0.5) * 0.07;

/** Point on the body surface at azimuth `a` (0 = front, +X = left) and height y, pushed out by `out`. */
function surfaceAt(a: number, y: number, out = 0): Vector3 {
  const r = profileR(y) + out;
  const x = Math.sin(a) * r;
  const z = Math.cos(a) * r;
  const k = 1 + lump(x, y, z) / Math.max(0.05, profileR(y));
  return new Vector3(x * k, y, z * k + hunch(y));
}

function bodyWeights(y: number): Influences {
  return y < 0.34 ? blend(BASE, BELLY, y, 0.08, 0.34) : blend(BELLY, HEAD, y, 0.34, 0.62);
}

function bodyGeometry(): BufferGeometry {
  const parts: BufferGeometry[] = [];

  const lathe = new LatheGeometry(
    PROFILE.map(([r, y]) => new Vector2(r, y)),
    26,
  );
  lathe.rotateY(Math.PI);
  const pos = lathe.getAttribute('position');
  const v = new Vector3();
  for (let i = 0; i < pos.count; i++) {
    v.fromBufferAttribute(pos, i);
    const r = Math.hypot(v.x, v.z);
    if (r < 1e-5) {
      pos.setXYZ(i, 0, v.y, hunch(v.y));
      continue;
    }
    const a = Math.atan2(v.x, v.z);
    let k = 1 + lump(v.x, v.y, v.z) / Math.max(0.05, r);
    if (v.y < 0.05) k *= 1 + (valueNoise2(a * 2.4 + 7, 1.3) - 0.5) * 0.45 * (1 - v.y / 0.05);
    pos.setXYZ(i, v.x * k, v.y, v.z * k + hunch(v.y));
  }
  lathe.computeVertexNormals();
  weldNormals(lathe);
  lathe.deleteAttribute('uv');
  parts.push(skinBy(paint(lathe, T.body), (p) => bodyWeights(p.y)));

  const drips: [number, number, number][] = [
    [0.75, 0.66, 0.05],
    [1.75, 0.58, 0.045],
    [2.7, 0.7, 0.05],
    [3.6, 0.55, 0.04],
    [4.5, 0.64, 0.05],
    [5.45, 0.6, 0.042],
  ];
  for (const [a, top, r] of drips) {
    const pts = [top, top * 0.72, top * 0.45, 0.2, 0.07].map((y, i) => surfaceAt(a + Math.sin(i * 1.7 + a) * 0.06, y, 0.002));
    parts.push(skinBy(tube(pts, r * 0.3, r * 1.1, () => T.drip, () => 0, 7, 10), (p) => bodyWeights(p.y)));
  }

  for (const side of [1, -1]) {
    const base = surfaceAt(side * 0.62, 0.7, -0.04);
    const horn = tube(
      [base, new Vector3(side * 0.25, 0.84, 0.15), new Vector3(side * 0.31, 0.92, 0.06), new Vector3(side * 0.33, 0.96, -0.03)],
      0.075,
      0.01,
      () => T.horn,
      () => 0,
      7,
      9,
    );
    parts.push(skinRigid(horn, HEAD));

    const eye = new SphereGeometry(1, 12, 6);
    eye.deleteAttribute('uv');
    eye.scale(0.078, 0.028, 0.03);
    const at = surfaceAt(side * 0.36, 0.6, 0.004);
    const n = surfaceAt(side * 0.36, 0.6, 0.05).sub(at).normalize().add(new Vector3(0, 0.55, 0)).normalize();
    const xAxis = new Vector3(0, 1, 0).cross(n).normalize();
    const yAxis = n.clone().cross(xAxis);
    const m = new Matrix4().makeBasis(xAxis, yAxis, n).multiply(new Matrix4().makeRotationZ(side * 0.42));
    m.setPosition(at);
    eye.applyMatrix4(m);
    parts.push(skinRigid(paint(eye, T.eye, 0, 1), EYES));
  }

  const teeth: BufferGeometry[] = [];
  for (let i = 0; i < 9; i++) {
    const upper = i % 2 === 0;
    const x = -0.13 + (i / 8) * 0.26;
    const tooth = new SphereGeometry(1, 5, 4);
    tooth.deleteAttribute('uv');
    tooth.scale(0.022, 0.05, 0.016);
    tooth.rotateZ(x * 0.8 * (upper ? 1 : -1));
    tooth.translate(x, upper ? -0.005 : 0.005, -x * x * 2.2);
    teeth.push(skinRigid(paint(tooth, T.tooth, 0, 1), MOUTH));
  }
  const mouthAt = BONES[MOUTH]!.at;
  const mouthLocal = mergeSkinned(teeth);
  mouthLocal.translate(mouthAt[0], mouthAt[1], mouthAt[2] - 0.005);
  parts.push(mouthLocal);

  LEG_ANGLES.forEach((a, i) => {
    const len = LEG_LENGTH[i]!;
    const dir = new Vector3(Math.sin(a), 0, Math.cos(a));
    const side = new Vector3(dir.z, 0, -dir.x).multiplyScalar(0.05 * (i % 2 ? -1 : 1));
    const pts = [
      dir.clone().multiplyScalar(0.22).setY(0.13),
      dir.clone().multiplyScalar(0.4).add(side).setY(0.07),
      dir.clone().multiplyScalar(len * 0.82).sub(side).setY(0.03),
      dir.clone().multiplyScalar(len).setY(0.018),
    ];
    const leg = tube(pts, 0.1, 0.012, () => T.leg, () => 0, 8, 9);
    const pos = leg.getAttribute('position');
    for (let k = 0; k < pos.count; k++) pos.setY(k, 0.02 + (pos.getY(k) - 0.02) * 0.55);
    leg.computeVertexNormals();
    parts.push(skinBy(leg, (p) => blend(BASE, LEGS[i]!, Math.hypot(p.x, p.z), 0.28, 0.42)));
  });

  const crown: [number, number, number, number][] = [
    [0, 0.13, -0.2, 0.05],
    [0.12, 0.09, -0.14, 0.035],
    [-0.13, 0.1, -0.15, 0.04],
    [0.05, 0.06, -0.3, 0.03],
  ];
  for (const [x, h, back, r] of crown) {
    const from = surfaceAt(Math.PI + x * 2.2, 0.72, -0.03);
    const tip = new Vector3(from.x * 1.3, from.y + h, from.z + back * 0.6);
    const mid = from.clone().lerp(tip, 0.5).add(new Vector3(0, 0.02, 0.02));
    const spike = tube([from, mid, tip], r, r * 0.15, () => T.drip, () => 0, 6, 6);
    const drop = new SphereGeometry(r * 0.7, 7, 5);
    drop.deleteAttribute('uv');
    drop.translate(tip.x * 1.08, tip.y + r * 1.3, tip.z + back * 0.2);
    parts.push(skinRigid(spike, CROWN), skinRigid(paint(drop, T.drip), CROWN));
  }

  return mergeSkinned(parts);
}

const FX: EnemyFxOptions = {
  name: 'enemy-inkling-fx',
  shadowRadius: 0.95,
  pool: true,
  runeOrbit: 0.44,
  runeHeight: 1.12,
  runeSize: 0.16,
};

interface Assets {
  body: BufferGeometry;
  bodyMat: InkMaterial;
  fx: BufferGeometry;
  fxMat: MeshBasicNodeMaterial;
}

let assets: Assets | null = null;

function getAssets(): Assets {
  if (assets) return assets;
  const bodyMat = createEnemyBodyMaterial({
    name: 'enemy-inkling',
    shade: 0.24,
    rim: 0.3,
    outline: 1.5,
    pigment: 'indigo',
    softness: 0.12,
    height: 0.85,
    gloss: 0.5,
    dissolveScale: 1.6,
    surface: (p, seed) => {
      const flow = noiseAt(vec2(p.x.add(p.z.mul(0.6)).add(seed.mul(5)), p.y.mul(0.7).add(time.mul(0.06))).mul(1.4), 'g');
      const pulse = sin(time.mul(1.7).add(seed.mul(20)).add(p.y.mul(6))).mul(0.02);
      return flow.sub(0.5).mul(0.16).add(pulse);
    },
  });
  assets = { body: bodyGeometry(), bodyMat, fx: createEnemyFxGeometry(FX), fxMat: createEnemyFxMaterial(FX) };
  return assets;
}

export function disposeInklingAssets(): void {
  if (!assets) return;
  assets.body.dispose();
  assets.bodyMat.dispose();
  assets.fx.dispose();
  assets.fxMat.dispose();
  assets = null;
}

const GROUND_SPEED = 6;
const WALK_SPEED = 3.7;
const STRIDE = 0.5;
const FALLBACK = { windup: 0.4, active: 0.17, recovery: 0.6 };
const DEATH_TIME = 1.0;

export function createInkling(): CharacterVisual {
  const a = getAssets();
  const seed = instanceSeed();
  const root = new Group();
  root.name = 'inkling';
  const rig = new Rig(a.body, a.bodyMat, BONES, new Sphere(new Vector3(0, 0.45, 0.1), 1.25));
  rig.mesh.scale.setScalar(0.92 + seed * 0.16);
  const fxData = new Vector4(0, 0, 0, seed);
  rig.mesh.userData[FX_KEY] = fxData;
  root.add(rig.mesh);

  const runes = new RuneOrbit(seed * Math.PI * 2, 2.4);
  const fx = new Mesh(a.fx, a.fxMat);
  fx.userData[RUNE_SCALE_KEY] = runes.scales;
  fx.userData[RUNE_ANGLE_KEY] = runes.angles;
  fx.renderOrder = 5;
  root.add(fx);

  const anim = newAnim();
  const prog = newProgress();
  let clock = seed * 10;
  let hop = seed * Math.PI;
  let gait = 0;
  let blinkAt = 1 + seed * 3;
  let jitterSlot = -1;
  const jit = [0, 0, 0, 0];

  const update = (dt: number, state: CharacterAnimState) => {
    const s = readAnim(state, anim);
    clock += dt;
    const t = s.actionTime;
    rig.clear();

    const free = s.action === 'idle' || s.action === 'move';
    const v = s.speed01 * GROUND_SPEED;
    gait = damp(gait, free ? Math.min(1.25, v / WALK_SPEED) : 0, 10, dt);
    hop += dt * Math.PI * (1.2 + (v / STRIDE) * (free ? 1 : 0.2));

    const breathe = Math.sin(clock * 2.2 + seed * 6);
    rig.scale(BASE, 1 - breathe * 0.02, 1 + breathe * 0.035, 1 - breathe * 0.02);
    rig.rot(BELLY, 0, 0, Math.sin(clock * 1.3 + seed * 4) * 0.05);
    rig.rot(HEAD, wiggle(clock * 0.6, seed) * 0.08, wiggle(clock * 0.45, seed + 1) * 0.3 * (1 - gait));

    if (gait > 0.01) {
      const h = Math.abs(Math.sin(hop));
      const stretch = 1 + (h - 0.4) * 0.3 * gait;
      rig.move(BASE, 0, h * 0.1 * gait, 0);
      rig.scale(BASE, 1 / Math.sqrt(stretch), stretch, 1 / Math.sqrt(stretch));
      rig.rot(BASE, 0.2 * gait);
      rig.rot(HEAD, -Math.cos(hop * 2) * 0.12 * gait);
      rig.rot(BELLY, 0, Math.sin(hop) * 0.1 * gait);
      LEGS.forEach((leg, i) => {
        const swing = Math.sin(hop) * TRIPOD[i]!;
        legPose(leg, i, swing * 0.5 * gait, Math.max(0, swing) * 0.45 * gait);
      });
      rig.rot(CROWN, -0.25 * gait + Math.cos(hop * 2) * 0.12 * gait);
    }

    blinkAt -= dt;
    if (blinkAt < -0.13) blinkAt = 2 + ((seed * 7.31 + clock * 0.37) % 1) * 3;
    const blink = blinkAt < 0 ? 0.12 : 1;

    let rate = 12;
    let eyes = blink;
    let mouth = 0.001;
    let dissolve = 0;
    let shadow = 0.85;

    if (s.action === 'cast') {
      skillProgress(s.skillId, s.skillPhase, t, FALLBACK, prog);
      if (prog.phase === 'windup') {
        const k = easeOut(prog.t * 1.4);
        rig.scale(BASE, 1 + 0.2 * k, 1 - 0.3 * k, 1 + 0.12 * k);
        rig.move(BASE, 0, 0, -0.1 * k);
        rig.rot(BELLY, -0.25 * k);
        rig.rot(HEAD, -0.3 * k);
        LEGS.forEach((leg, i) => legPose(leg, i, 0, 0.2 * k, 0.25 * k));
        const tremble = prog.t * 0.022;
        rig.shakeMove(BASE, Math.sin(clock * 71) * tremble, 0, Math.sin(clock * 53) * tremble);
        eyes = 1.35;
        mouth = 0.35 * k;
        rate = 16;
      } else if (prog.phase === 'active') {
        const k = smooth(prog.t * 2);
        rig.scale(BASE, 0.84, 0.86 + 0.06 * k, 1.5);
        rig.move(BASE, 0, 0.1, 0.18 + 0.12 * k);
        rig.rot(BASE, 0.22);
        rig.rot(BELLY, 0.42);
        rig.rot(HEAD, 0.25);
        LEGS.forEach((leg, i) => legPose(leg, i, i < 2 ? -0.45 : i < 4 ? 0 : 0.5, i < 2 ? 0.35 : 0.1));
        rig.rot(CROWN, -0.45);
        eyes = 1.4;
        mouth = 1.2;
        rate = 40;
      } else {
        const k = 1 - easeOut(prog.t);
        const wob = Math.sin(prog.elapsed * 20) * Math.exp(-prog.elapsed * 6);
        rig.scale(BASE, 1 - 0.08 * wob, 1 + 0.12 * wob, 1 + 0.2 * k);
        rig.move(BASE, 0, 0, 0.12 * k);
        rig.rot(BELLY, 0.25 * k);
        eyes = 1.1;
        mouth = 0.6 * k;
        rate = 9;
      }
    } else if (s.action === 'hitstun') {
      const r = t < 0.035 ? t / 0.035 : Math.exp(-(t - 0.035) * 7);
      const wob = Math.sin(t * 34) * Math.exp(-t * 9);
      rig.move(BASE, 0, 0, -0.14 * r);
      rig.rot(BASE, -0.38 * r);
      rig.scale(BASE, 1 + 0.18 * r + 0.06 * wob, 1 - 0.24 * r - 0.08 * wob, 1 + 0.1 * r);
      rig.rot(HEAD, -0.35 * r);
      LEGS.forEach((leg, i) => legPose(leg, i, 0, 0.5 * r, 0.3 * r));
      eyes = 1 - 0.75 * r;
      rate = 45;
    } else if (s.action === 'stunned') {
      const slot = Math.floor(clock * 24);
      if (slot !== jitterSlot) {
        jitterSlot = slot;
        for (let i = 0; i < 4; i++) jit[i] = Math.sin(slot * (12.9898 + i * 7.1) + seed * 78.2) * 43758.5453 % 1;
      }
      rig.scale(BASE, 1.08, 0.86, 1.08);
      rig.rot(HEAD, 0.32);
      rig.rot(BELLY, 0.1, 0, Math.sin(clock * 1.9) * 0.08);
      rig.shakeMove(BASE, jit[0]! * 0.035, Math.abs(jit[1]!) * 0.02, jit[2]! * 0.035);
      rig.shakeRot(HEAD, jit[3]! * 0.12, jit[1]! * 0.2, jit[2]! * 0.12);
      LEGS.forEach((leg, i) => rig.shakeRot(leg, jit[(i + 1) % 4]! * 0.25, 0, jit[i]! * 0.25));
      eyes = 0.35;
      mouth = 0.25;
      rate = 14;
    } else if (s.action === 'knockdown') {
      const k = easeOut(t / 0.25);
      rig.scale(BASE, 1 + 0.38 * k, 1 - 0.58 * k, 1 + 0.38 * k);
      rig.rot(BASE, -0.25 * k);
      LEGS.forEach((leg, i) => legPose(leg, i, 0, -0.2 * k, 0.4 * k));
      eyes = 0.25;
      rate = 20;
    } else if (s.action === 'dodge') {
      rig.scale(BASE, 1.1, 0.8, 1.1);
      rig.rot(BASE, -0.2);
      rate = 25;
    } else if (s.action === 'dead') {
      const r = t < 0.04 ? t / 0.04 : Math.exp(-(t - 0.04) * 10);
      const m = easeOut(t / (DEATH_TIME * 0.9));
      rig.rot(BASE, -0.3 * r);
      rig.move(BASE, 0, -0.14 * easeIn(t / DEATH_TIME), 0);
      rig.scale(BASE, 1 + 0.32 * m, Math.max(0.3, 1 - 0.62 * m), 1 + 0.32 * m);
      rig.rot(HEAD, 0.4 * m);
      rig.rot(CROWN, 0.5 * m);
      LEGS.forEach((leg, i) => legPose(leg, i, 0, -0.15 * m, 0.4 * m));
      eyes = Math.max(0.02, 1 - t * 5);
      dissolve = clamp01((t - 0.12) / (DEATH_TIME * 0.85));
      shadow = 0.88 * (1 - smooth((t - 0.2) / DEATH_TIME));
      rate = 30;
    }

    rig.scale(EYES, 1, eyes, 1);
    rig.scale(MOUTH, mouth > 0.01 ? 1 : 0.001, mouth, mouth > 0.01 ? 1 : 0.001);
    rig.move(MOUTH, 0, 0, 0.03 * Math.min(1, mouth));
    rig.apply(dt, rate);
    fx.scale.setScalar(1 + (s.action === 'dead' ? 0.35 * smooth(t / DEATH_TIME) : 0));

    fxData.set(s.hitFlash, dissolve, 0, seed);
    runes.scales.w = shadow;
    runes.update(dt, s.action === 'dead' ? 0 : s.thunderMarks);
  };

  function legPose(leg: number, i: number, sweep: number, lift: number, splay = 0): void {
    const ang = LEG_ANGLES[i]!;
    const sx = Math.sin(ang);
    const sz = Math.cos(ang);
    rig.rot(leg, -lift * sz + splay * sz * 0.3, sweep, lift * sx - splay * sx * 0.3);
  }

  update(0, { speed01: 0, flying: false });

  return {
    root,
    update,
    dispose: () => {
      rig.dispose();
      fx.removeFromParent();
    },
  };
}
