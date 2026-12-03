// 小墨妖 (inkling) — a shadow imp (~0.9 m), toon shaded: violet-black hide, crimson veins, eyes, maw and chest core.
// Owners: technical artist #2 (creatures), #7 (toon look). See docs/tech/creatures.md §6.
import { Group, Mesh, Vector3, Vector4, type BufferGeometry, type MeshBasicNodeMaterial } from 'three/webgpu';
import { float, fwidth, mix, sin, smoothstep, step, time } from 'three/tsl';
import type { CharacterAnimState, CharacterVisual } from './characters';
import { renderState } from './context';
import {
  blend,
  ellipsoid,
  limb,
  mergeParts,
  paint,
  paintBy,
  skinBy,
  skinRigid,
  tube,
  type Surface,
  type Vec3,
} from './character-geometry';
import {
  FX_KEY,
  GLOW_KEY,
  RUNE_ANGLE_KEY,
  RUNE_SCALE_KEY,
  createFxGeometry,
  createFxMaterial,
  triplanar,
  vcol,
  type CreatureFxOptions,
} from './character-material';
import { attachCreatureOutline, createCreatureToonMaterials, lookNodes, mixLook } from './toon-creature';
import type { ToonNodeMaterial } from './toon-material';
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
} from './character-rig';

const ROOT = 0;
const HIPS = 1;
const CHEST = 2;
const HEAD = 3;
const JAW = 4;
const ARM_L = 5;
const FORE_L = 6;
const ARM_R = 7;
const FORE_R = 8;
const THIGH_L = 9;
const SHIN_L = 10;
const THIGH_R = 11;
const SHIN_R = 12;
const TAIL1 = 13;
const TAIL2 = 14;

const J = {
  hips: [0, 0.36, -0.03],
  chest: [0, 0.47, 0.0],
  neck: [0, 0.6, 0.1],
  jaw: [0, 0.665, 0.17],
  shoulderL: [0.15, 0.585, 0.05],
  elbowL: [0.25, 0.44, 0.1],
  wristL: [0.27, 0.25, 0.2],
  hipL: [0.085, 0.35, -0.04],
  kneeL: [0.13, 0.22, 0.09],
  ankleL: [0.13, 0.07, -0.03],
  toeL: [0.14, 0.02, 0.09],
  tail1: [0, 0.33, -0.12],
  tail2: [0, 0.29, -0.3],
} as const satisfies Record<string, Vec3>;

const mirror = (p: Vec3): Vec3 => [-p[0], p[1], p[2]];

const BONES: BoneDef[] = [
  { parent: -1, at: [0, 0, 0] },
  { parent: ROOT, at: J.hips },
  { parent: HIPS, at: J.chest },
  { parent: CHEST, at: J.neck },
  { parent: HEAD, at: J.jaw },
  { parent: CHEST, at: J.shoulderL },
  { parent: ARM_L, at: J.elbowL },
  { parent: CHEST, at: mirror(J.shoulderL) },
  { parent: ARM_R, at: mirror(J.elbowL) },
  { parent: HIPS, at: J.hipL },
  { parent: THIGH_L, at: J.kneeL },
  { parent: HIPS, at: mirror(J.hipL) },
  { parent: THIGH_R, at: mirror(J.kneeL) },
  { parent: HIPS, at: J.tail1 },
  { parent: TAIL1, at: J.tail2 },
];

const S = {
  hide: { color: '#251b33', rough: 0.5, aux: 1 },
  belly: { color: '#3d2c52', rough: 0.55, aux: 1 },
  horn: { color: '#4a3b58', rough: 0.4 },
  bone: { color: '#e6dccb', rough: 0.4 },
  claw: { color: '#b7a8c4', rough: 0.4 },
  eye: { color: '#ff3a24', rough: 0.3, glow: 1 },
  maw: { color: '#ff3a24', rough: 0.6, glow: 0.7 },
  core: { color: '#ff5a2a', rough: 0.3, glow: 1 },
  tip: { color: '#ff3a24', rough: 0.35, glow: 0.8 },
} satisfies Record<string, Surface>;

const LOOK = {
  hide: { edge: 0.0, soft: 0.05, rim: 0.3, unlit: 0, gloss: 0.08, bleed: 0.5, shade: '#9284c4' },
  bone: { edge: 0.06, soft: 0.04, rim: 0.5, unlit: 0, gloss: 0.6, bleed: 0.2, shade: '#a497c6' },
  glow: { edge: 0, soft: 0.2, rim: 0, unlit: 1, gloss: 0, bleed: 0, shade: '#ffffff' },
};

const glowingTip =
  (tip: Vec3, reach: number) =>
  (p: Vector3): Surface =>
    Math.hypot(p.x - tip[0], p.y - tip[1], p.z - tip[2]) < reach ? S.tip : S.horn;

function bodyGeometry(): BufferGeometry {
  const parts: BufferGeometry[] = [];
  const torsoW = (p: Vector3) => blend(HIPS, CHEST, p.y, 0.4, 0.53);

  parts.push(skinBy(paint(ellipsoid([0.15, 0.17, 0.13], [0, 0.5, 0.02], [0.4, 0, 0], 9, 6), S.hide), torsoW));
  parts.push(skinBy(paint(ellipsoid([0.13, 0.11, 0.12], [0, 0.42, 0.06], [0, 0, 0], 9, 6), S.belly), torsoW));
  parts.push(skinRigid(paint(ellipsoid([0.11, 0.08, 0.1], [0, 0.35, -0.04], [0, 0, 0], 9, 6), S.hide), HIPS));
  parts.push(skinRigid(paint(ellipsoid([0.045, 0.055, 0.03], [0, 0.53, 0.145], [0.3, 0, 0], 8, 6), S.core), CHEST));
  for (const [i, z] of [
    [0, -0.1],
    [1, -0.06],
    [2, -0.0],
  ] as const) {
    const y = 0.62 - i * 0.07;
    const tip: Vec3 = [0, y + 0.09 - i * 0.015, z - 0.16];
    const spike = limb([0, y, z - 0.06], tip, 0.034, 0.004, 6, 2);
    parts.push(skinRigid(paintBy(spike, glowingTip(tip, 0.05)), i === 2 ? HIPS : CHEST));
  }

  const head: BufferGeometry[] = [];
  head.push(paint(ellipsoid([0.14, 0.12, 0.14], [0, 0.72, 0.15], [0, 0, 0], 9, 6), S.hide));
  head.push(paint(ellipsoid([0.12, 0.04, 0.06], [0, 0.765, 0.25], [-0.35, 0, 0], 9, 6), S.horn));
  head.push(paint(ellipsoid([0.075, 0.03, 0.04], [0, 0.66, 0.27], [0.1, 0, 0], 12, 6), S.maw));
  for (const side of [1, -1]) {
    head.push(paint(ellipsoid([0.04, 0.014, 0.02], [side * 0.06, 0.73, 0.28], [-0.4, side * 0.35, side * 0.45], 6, 4), S.eye));
    head.push(
      paintBy(
        tube(
          [
            [side * 0.08, 0.79, 0.13],
            [side * 0.15, 0.88, 0.08],
            [side * 0.2, 0.95, -0.02],
            [side * 0.21, 0.99, -0.12],
          ],
          0.04,
          0.005,
          6,
          6,
        ),
        glowingTip([side * 0.21, 0.99, -0.12], 0.06),
      ),
    );
    head.push(paint(limb([side * 0.12, 0.72, 0.13], [side * 0.26, 0.79, 0.05], 0.035, 0.004, 6, 2), S.hide));
    head.push(paint(limb([side * 0.04, 0.675, 0.29], [side * 0.035, 0.625, 0.3], 0.012, 0.002, 5, 2), S.bone));
  }
  for (const g of head) parts.push(skinRigid(g, HEAD));
  parts.push(skinRigid(paint(ellipsoid([0.1, 0.04, 0.1], [0, 0.625, 0.2], [0.15, 0, 0], 9, 6), S.hide), JAW));
  for (const side of [1, -1]) parts.push(skinRigid(paint(limb([side * 0.05, 0.64, 0.27], [side * 0.045, 0.69, 0.285], 0.011, 0.002, 5, 2), S.bone), JAW));

  for (const side of [1, -1]) {
    const L = side > 0;
    const sh: Vec3 = L ? J.shoulderL : mirror(J.shoulderL);
    const el: Vec3 = L ? J.elbowL : mirror(J.elbowL);
    const wr: Vec3 = L ? J.wristL : mirror(J.wristL);
    const arm = L ? ARM_L : ARM_R;
    const fore = L ? FORE_L : FORE_R;
    parts.push(skinBy(paint(ellipsoid([0.06, 0.06, 0.06], sh, [0, 0, 0], 9, 6), S.hide), () => [[CHEST, 0.5], [arm, 0.5]]));
    parts.push(skinRigid(paint(limb(sh, el, 0.045, 0.034, 6, 2), S.hide), arm));
    parts.push(skinBy(paint(ellipsoid([0.036, 0.036, 0.036], el, [0, 0, 0], 6, 4), S.hide), () => [[arm, 0.5], [fore, 0.5]]));
    parts.push(skinRigid(paint(limb(el, wr, 0.034, 0.026, 6, 2), S.hide), fore));
    parts.push(skinRigid(paint(ellipsoid([0.04, 0.03, 0.05], [wr[0], wr[1] - 0.01, wr[2] + 0.02], [0, 0, 0], 9, 6), S.hide), fore));
    for (const k of [-1, 0, 1]) {
      const base: Vec3 = [wr[0] + k * 0.022, wr[1] - 0.02, wr[2] + 0.05];
      const tip: Vec3 = [wr[0] + k * 0.035, wr[1] - 0.09, wr[2] + 0.11];
      parts.push(skinRigid(paint(tube([base, [base[0], base[1] - 0.025, base[2] + 0.05], tip], 0.011, 0.002, 4, 3), S.claw), fore));
    }

    const hip: Vec3 = L ? J.hipL : mirror(J.hipL);
    const knee: Vec3 = L ? J.kneeL : mirror(J.kneeL);
    const ankle: Vec3 = L ? J.ankleL : mirror(J.ankleL);
    const toe: Vec3 = L ? J.toeL : mirror(J.toeL);
    const thigh = L ? THIGH_L : THIGH_R;
    const shin = L ? SHIN_L : SHIN_R;
    parts.push(skinRigid(paint(limb(hip, knee, 0.065, 0.042, 6, 2), S.hide), thigh));
    parts.push(skinBy(paint(ellipsoid([0.042, 0.042, 0.042], knee, [0, 0, 0], 6, 4), S.hide), () => [[thigh, 0.5], [shin, 0.5]]));
    parts.push(skinRigid(paint(limb(knee, ankle, 0.04, 0.028, 6, 2), S.hide), shin));
    parts.push(skinRigid(paint(limb(ankle, toe, 0.032, 0.026, 6, 2), S.hide), shin));
    for (const k of [-1, 1]) {
      const tip: Vec3 = [toe[0] + k * 0.025, 0.006, toe[2] + 0.06];
      parts.push(skinRigid(paint(limb([toe[0] + k * 0.015, 0.02, toe[2]], tip, 0.012, 0.002, 5, 2), S.claw), shin));
    }
  }

  const tail = tube([J.tail1, [0, 0.29, -0.28], [0, 0.36, -0.44], [0, 0.5, -0.5], [0, 0.6, -0.47]], 0.035, 0.012, 6, 8);
  parts.push(
    skinBy(paint(tail, S.hide), (p) =>
      -p.z < 0.2 ? blend(HIPS, TAIL1, -p.z, 0.1, 0.2) : blend(TAIL1, TAIL2, -p.z, 0.27, 0.38),
    ),
  );
  parts.push(skinRigid(paint(limb([0, 0.58, -0.47], [0, 0.68, -0.44], 0.04, 0.004, 6, 2), S.horn), TAIL2));

  return mergeParts(parts);
}

const FX: CreatureFxOptions = {
  name: 'creature-inkling-fx',
  shadowRadius: 0.6,
  shadowAlpha: 0.4,
  runeOrbit: 0.42,
  runeHeight: 1.12,
  runeSize: 0.14,
};

interface Assets {
  body: BufferGeometry;
  bodyMat: ToonNodeMaterial;
  outlineMat: ToonNodeMaterial;
  fx: BufferGeometry;
  fxMat: MeshBasicNodeMaterial;
}

let assets: Assets | null = null;

function getAssets(): Assets {
  if (assets) return assets;
  const mats = createCreatureToonMaterials({
    name: 'creature-inkling',
    height: 0.95,
    dissolveScale: 1.3,
    emberColor: '#ff4a1a',
    aura: { color: '#ff2440', gain: 0.35, edge: 0.6 },
    selfShadow: 0.6,
    surface: (i) => {
      const skin = i.surf.w;
      const glowing = step(0.5, i.surf.z);
      const t = triplanar(i.p, i.n, 1.1, i.seed.mul(3));
      const width = float(0.12);
      const aa = fwidth(t.a).max(1e-4);
      const veins = smoothstep(width.add(aa), width.sub(aa), t.a).mul(smoothstep(0.56, 0.6, t.r)).mul(skin);
      const pulse = sin(time.mul(3.1).add(i.seed.mul(17)).add(i.p.y.mul(9))).mul(0.35).add(0.65);
      const look = mixLook(mixLook(lookNodes(LOOK.bone), lookNodes(LOOK.hide), skin), lookNodes(LOOK.glow), glowing);
      return {
        albedo: mix(i.color, vcol('#8a1026'), veins),
        emissive: vcol('#ff2a14').mul(i.surf.z.mul(4)).add(vcol('#ff1e10').mul(veins.mul(pulse).mul(0.9))),
        look,
        outlineWidth: mix(float(1), float(0.4), glowing),
      };
    },
  });
  assets = { body: bodyGeometry(), bodyMat: mats.body, outlineMat: mats.outline, fx: createFxGeometry(FX), fxMat: createFxMaterial(FX) };
  return assets;
}

export function disposeInklingAssets(): void {
  if (!assets) return;
  assets.body.dispose();
  assets.bodyMat.dispose();
  assets.outlineMat.dispose();
  assets.fx.dispose();
  assets.fxMat.dispose();
  assets = null;
}

const GROUND_SPEED = 6;
const WALK_SPEED = 3.7;
const STRIDE = 0.55;
const FALLBACK = { windup: 0.4, active: 0.17, recovery: 0.6 };
const DEATH_TIME = 1.0;

export function createInkling(): CharacterVisual {
  const a = getAssets();
  const seed = instanceSeed();
  const root = new Group();
  root.name = 'inkling';
  const rig = new Rig(a.body, a.bodyMat, BONES, new Sphere(new Vector3(0, 0.45, 0.05), 1.1));
  rig.mesh.scale.setScalar(0.94 + seed * 0.12);
  rig.mesh.castShadow = renderState.tier === 'high';
  const fxData = new Vector4(0, 0, 0, seed);
  const glowData = new Vector4(1, 1, 0, 0);
  rig.mesh.userData[FX_KEY] = fxData;
  rig.mesh.userData[GLOW_KEY] = glowData;
  root.add(rig.mesh);
  const releaseOutline = attachCreatureOutline(rig, a.body, a.outlineMat, false);

  const runes = new RuneOrbit(seed * Math.PI * 2, 2.4);
  const fx = new Mesh(a.fx, a.fxMat);
  fx.userData[RUNE_SCALE_KEY] = runes.scales;
  fx.userData[RUNE_ANGLE_KEY] = runes.angles;
  fx.renderOrder = 5;
  root.add(fx);

  const anim = newAnim();
  const prog = newProgress();
  let clock = seed * 10;
  let step = seed * Math.PI;
  let gait = 0;
  let jitterSlot = -1;
  const jit = [0, 0, 0, 0];

  const arms = (lx: number, lz: number, fx_: number, rx = lx, rz = lz, frx = fx_) => {
    rig.rot(ARM_L, lx, 0, lz);
    rig.rot(ARM_R, rx, 0, -rz);
    rig.rot(FORE_L, fx_);
    rig.rot(FORE_R, frx);
  };
  const legs = (l: number, r: number, bend = 0) => {
    rig.rot(THIGH_L, l - bend);
    rig.rot(SHIN_L, -l * 0.6 + bend * 1.6);
    rig.rot(THIGH_R, r - bend);
    rig.rot(SHIN_R, -r * 0.6 + bend * 1.6);
  };

  const update = (dt: number, state: CharacterAnimState) => {
    const s = readAnim(state, anim);
    clock += dt;
    const t = s.actionTime;
    rig.clear();

    const free = s.action === 'idle' || s.action === 'move';
    const v = s.speed01 * GROUND_SPEED;
    gait = damp(gait, free ? Math.min(1.25, v / WALK_SPEED) : 0, 10, dt);
    step += dt * Math.PI * (1.3 + (v / STRIDE) * (free ? 1 : 0.2));

    const breathe = Math.sin(clock * 2.6 + seed * 6);
    rig.scale(CHEST, 1 + breathe * 0.025, 1 + breathe * 0.03, 1 + breathe * 0.025);
    rig.rot(HEAD, wiggle(clock * 0.7, seed) * 0.12, wiggle(clock * 0.5, seed + 1) * 0.35 * (1 - gait), wiggle(clock * 0.4, seed + 2) * 0.12);
    rig.rot(JAW, Math.max(0, wiggle(clock * 0.9, seed + 3)) * 0.18);
    rig.rot(TAIL1, 0.1, Math.sin(clock * 2.1 + seed) * 0.35);
    rig.rot(TAIL2, 0.15, Math.sin(clock * 2.1 + seed - 0.9) * 0.45);
    arms(0.05 + breathe * 0.03, 0.12, -0.25);
    legs(0, 0, 0.12);

    if (gait > 0.01) {
      const sw = Math.sin(step);
      const bounce = Math.abs(Math.cos(step));
      rig.move(HIPS, 0, bounce * 0.05 * gait - 0.03 * gait, 0);
      rig.scale(CHEST, 1, 1 + (bounce - 0.5) * 0.12 * gait, 1);
      rig.rot(HIPS, 0.25 * gait, sw * 0.12 * gait);
      rig.rot(CHEST, 0.2 * gait, -sw * 0.18 * gait);
      rig.rot(HEAD, -0.35 * gait);
      legs(sw * 0.75 * gait, -sw * 0.75 * gait, 0.15 * gait);
      arms(-sw * 0.8 * gait - 0.3 * gait, 0.15, -0.4 * gait, sw * 0.8 * gait - 0.3 * gait);
      rig.rot(TAIL1, -0.4 * gait, 0);
      rig.rot(TAIL2, -0.3 * gait + Math.sin(step * 2) * 0.15 * gait);
    }

    let rate = 12;
    let glow = 1 + Math.max(0, wiggle(clock * 0.8, seed + 5)) * 0.25;
    let dissolve = 0;
    let shadow = 1;

    if (s.action === 'cast') {
      skillProgress(s.skillId, s.skillPhase, t, FALLBACK, prog);
      if (prog.phase === 'windup') {
        const k = easeOut(prog.t * 1.3);
        rig.move(HIPS, 0, -0.08 * k, -0.06 * k);
        rig.rot(CHEST, -0.35 * k);
        rig.rot(HEAD, -0.3 * k);
        rig.rot(JAW, 0.65 * k);
        arms(-1.5 * k, 0.6 * k, -0.9 * k);
        legs(0.15 * k, 0.15 * k, 0.45 * k);
        rig.rot(TAIL1, -0.5 * k);
        const tremble = prog.t * 0.012;
        rig.shakeMove(HIPS, Math.sin(clock * 71) * tremble, 0, Math.sin(clock * 53) * tremble);
        glow = 1 + 2.2 * prog.t;
        rate = 16;
      } else if (prog.phase === 'active') {
        const k = smooth(prog.t * 1.5);
        rig.move(HIPS, 0, 0.08, 0.18 + 0.12 * k);
        rig.rot(HIPS, 0.35);
        rig.rot(CHEST, 0.45);
        rig.rot(HEAD, 0.15);
        rig.rot(JAW, 0.7 * (1 - k));
        arms(-1.55, 0.25, -0.15);
        legs(-0.75, -0.6, 0);
        rig.rot(TAIL1, -0.6);
        glow = 3.2;
        rate = 40;
      } else {
        const k = 1 - easeOut(prog.t);
        const wob = Math.sin(prog.elapsed * 18) * Math.exp(-prog.elapsed * 6);
        rig.move(HIPS, 0, -0.04 * k - 0.02 * wob, 0.1 * k);
        rig.rot(CHEST, 0.3 * k + 0.08 * wob);
        arms(-0.6 * k, 0.2, -0.3 * k);
        legs(0.2 * k, 0.1 * k, 0.35 * k);
        glow = 1 + 1.2 * k;
        rate = 9;
      }
    } else if (s.action === 'hitstun') {
      const r = t < 0.035 ? t / 0.035 : Math.exp(-(t - 0.035) * 7);
      rig.move(HIPS, 0, -0.03 * r, -0.1 * r);
      rig.rot(HIPS, -0.25 * r);
      rig.rot(CHEST, -0.45 * r);
      rig.rot(HEAD, -0.5 * r, 0, 0.2 * r);
      rig.rot(JAW, 0.5 * r);
      arms(-0.9 * r, 0.9 * r, -0.5 * r, -0.5 * r, 1.1 * r, -0.8 * r);
      legs(-0.2 * r, 0.25 * r, 0.2 * r);
      glow = 1 + 0.8 * r;
      rate = 45;
    } else if (s.action === 'stunned') {
      const slot = Math.floor(clock * 26);
      if (slot !== jitterSlot) {
        jitterSlot = slot;
        for (let i = 0; i < 4; i++) jit[i] = (Math.sin(slot * (12.9898 + i * 7.1) + seed * 78.2) * 43758.5453) % 1;
      }
      rig.move(HIPS, 0, -0.04, 0);
      rig.rot(CHEST, 0.25);
      rig.rot(HEAD, 0.45, 0, Math.sin(clock * 2) * 0.2);
      rig.rot(JAW, 0.35);
      arms(-0.35, 0.75, -0.2);
      legs(0, 0, 0.3);
      rig.shakeMove(HIPS, jit[0]! * 0.02, Math.abs(jit[1]!) * 0.012, jit[2]! * 0.02);
      rig.shakeRot(CHEST, jit[3]! * 0.12, jit[1]! * 0.15, jit[2]! * 0.1);
      rig.shakeRot(ARM_L, jit[1]! * 0.3, 0, jit[0]! * 0.3);
      rig.shakeRot(ARM_R, jit[2]! * 0.3, 0, jit[3]! * 0.3);
      rig.shakeRot(HEAD, jit[0]! * 0.15, jit[3]! * 0.2, 0);
      glow = 0.4 + Math.abs(jit[0]!) * 1.6;
      rate = 14;
    } else if (s.action === 'knockdown') {
      const k = easeOut(t / 0.3);
      rig.move(HIPS, 0, -0.24 * k, -0.1 * k);
      rig.rot(HIPS, -1.35 * k);
      rig.rot(HEAD, 0.4 * k);
      arms(-1.6 * k, 0.9 * k, -0.3);
      legs(-0.6 * k, -1.0 * k, 0.3 * k);
      glow = 0.6;
      rate = 20;
    } else if (s.action === 'dodge') {
      rig.move(HIPS, 0, -0.05, 0);
      rig.rot(CHEST, -0.2);
      rate = 25;
    } else if (s.action === 'dead') {
      const r = t < 0.04 ? t / 0.04 : Math.exp(-(t - 0.04) * 9);
      const fall = easeIn(t / 0.45);
      rig.move(HIPS, 0, -0.26 * fall - 0.05 * easeIn(t / DEATH_TIME), 0.06 * fall);
      rig.rot(HIPS, 0.5 * fall - 0.3 * r);
      rig.rot(CHEST, 0.6 * fall - 0.4 * r);
      rig.rot(HEAD, 0.5 * fall - 0.4 * r);
      rig.rot(JAW, 0.6 * r + 0.3 * fall);
      arms(-0.4 * fall, 0.9 * r + 0.3, -0.2);
      legs(0.9 * fall, 0.7 * fall, 0.5 * fall);
      glow = Math.max(0, 2.5 * r + (1 - t * 2));
      dissolve = clamp01((t - 0.15) / (DEATH_TIME * 0.85));
      shadow = 1 - smooth((t - 0.2) / DEATH_TIME);
      rate = 30;
    }

    rig.apply(dt, rate);
    fxData.set(s.hitFlash, dissolve, 0, seed);
    glowData.set(glow, 1, 0, 0);
    runes.scales.w = shadow;
    runes.update(dt, s.action === 'dead' ? 0 : s.thunderMarks);
  };

  update(0, { speed01: 0, flying: false });

  return {
    root,
    update,
    dispose: () => {
      releaseOutline();
      rig.dispose();
      fx.removeFromParent();
    },
  };
}
