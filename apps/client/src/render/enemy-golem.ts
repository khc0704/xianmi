// 石魈 (stoneGolem) — ~3 m elite, toon shaded: faceted blue-grey boulders, moss on top facets, lava cracks that
// spread as hp drops. Owners: technical artist #2 (creatures), #7 (toon look). See docs/tech/creatures.md §7.
import {
  Group,
  IcosahedronGeometry,
  Mesh,
  Quaternion,
  Vector3,
  Vector4,
  type BufferGeometry,
  type MeshBasicNodeMaterial,
} from 'three/webgpu';
import { dot, float, fract, fwidth, length, max, mix, sin, smoothstep, step, time, vec3 } from 'three/tsl';
import type { CharacterAnimState, CharacterVisual } from './characters';
import { blend, ellipsoid, limb, mergeParts, noise3, paint, rock, skinBy, skinRigid, type Surface, type Vec3 } from './character-geometry';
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
import { attachCreatureOutline, createCreatureToonMaterials, lookNodes, mixLook, smoothHullGeometry } from './toon-creature';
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
const PELVIS = 1;
const CHEST = 2;
const HEAD = 3;
const ARM_L = 4;
const FORE_L = 5;
const ARM_R = 6;
const FORE_R = 7;
const THIGH_L = 8;
const SHIN_L = 9;
const THIGH_R = 10;
const SHIN_R = 11;

const J = {
  pelvis: [0, 1.2, -0.1],
  chest: [0, 1.5, -0.05],
  neck: [0, 2.42, 0.32],
  shoulderL: [0.92, 2.28, 0.0],
  elbowL: [1.22, 1.55, 0.12],
  wristL: [1.28, 0.88, 0.32],
  hipL: [0.42, 1.1, -0.1],
  kneeL: [0.52, 0.62, 0.06],
  ankleL: [0.56, 0.16, -0.06],
} as const satisfies Record<string, Vec3>;

const CORE: Vec3 = [0, 2.0, 0.58];

const mirror = (p: Vec3): Vec3 => [-p[0], p[1], p[2]];

const BONES: BoneDef[] = [
  { parent: -1, at: [0, 0, 0] },
  { parent: ROOT, at: J.pelvis },
  { parent: PELVIS, at: J.chest },
  { parent: CHEST, at: J.neck },
  { parent: CHEST, at: J.shoulderL },
  { parent: ARM_L, at: J.elbowL },
  { parent: CHEST, at: mirror(J.shoulderL) },
  { parent: ARM_R, at: mirror(J.elbowL) },
  { parent: PELVIS, at: J.hipL },
  { parent: THIGH_L, at: J.kneeL },
  { parent: PELVIS, at: mirror(J.hipL) },
  { parent: THIGH_R, at: mirror(J.kneeL) },
];

const S = {
  stone: { color: '#4f5b69', rough: 0.86, aux: 1 },
  darkStone: { color: '#3a4350', rough: 0.9, aux: 1 },
  crystal: { color: '#2e2440', rough: 0.25, metal: 0.1, glow: 0.3 },
  eye: { color: '#ffb36b', rough: 0.3, glow: 1 },
  core: { color: '#ffc27a', rough: 0.2, glow: 1.2 },
} satisfies Record<string, Surface>;

const LOOK = {
  stone: { edge: 0.08, soft: 0.03, rim: 0.3, unlit: 0, gloss: 0.4, bleed: 0.15, shade: '#8f96c4' },
  moss: { edge: -0.02, soft: 0.05, rim: 0.5, unlit: 0, gloss: 0, bleed: 0.3, shade: '#8fb0b4' },
  crystal: { edge: 0.1, soft: 0.03, rim: 0.8, unlit: 0, gloss: 1, bleed: 0, shade: '#8a7cb0' },
  glow: { edge: 0, soft: 0.2, rim: 0, unlit: 1, gloss: 0, bleed: 0, shade: '#ffffff' },
};

const Y = new Vector3(0, 1, 0);

function boulderMass(a: Vec3, b: Vec3, r0: number, r1: number, seed: number, overlap = 0.12): BufferGeometry {
  const from = new Vector3(...a);
  const dir = new Vector3(...b).sub(from);
  const len = dir.length();
  const half = len * 0.5 + overlap;
  const geo = new IcosahedronGeometry(1, 2);
  geo.deleteAttribute('uv');
  const pos = geo.getAttribute('position');
  const p = new Vector3();
  for (let i = 0; i < pos.count; i++) {
    p.fromBufferAttribute(pos, i);
    const h = Math.hypot(p.x, p.z) || 1e-6;
    const t = (p.y + 1) * 0.5;
    const bulge = Math.pow(h, 0.45);
    const lump = 1 + (noise3(p.x * 1.6 + seed, p.y * 2.4 - seed, p.z * 1.6 + seed * 0.5) - 0.5) * 0.55;
    const r = (r0 + (r1 - r0) * t) * bulge * lump;
    pos.setXYZ(i, (p.x / h) * r, p.y * half * (1 + (lump - 1) * 0.3), (p.z / h) * r * 0.92);
  }
  geo.computeVertexNormals();
  geo.applyQuaternion(new Quaternion().setFromUnitVectors(Y, dir.normalize()));
  const mid = from.addScaledVector(dir, len * 0.5);
  geo.translate(mid.x, mid.y, mid.z);
  return geo;
}

function bodyGeometry(): BufferGeometry {
  const parts: BufferGeometry[] = [];
  parts.push(skinRigid(paint(rock(1, [0.88, 0.72, 0.64], 0.16, 1, [0, 2.0, 0.0], [0.22, 0, 0], 2), S.stone), CHEST));
  parts.push(skinRigid(paint(rock(1, [0.72, 0.42, 0.52], 0.22, 2, [0, 2.38, -0.28], [0.45, 0, 0]), S.darkStone), CHEST));
  parts.push(skinBy(paint(rock(1, [0.6, 0.42, 0.5], 0.2, 3, [0, 1.52, 0.04]), S.stone), (p) => blend(PELVIS, CHEST, p.y, 1.35, 1.7)));
  parts.push(skinRigid(paint(rock(1, [0.58, 0.34, 0.44], 0.2, 4, [0, 1.12, -0.1]), S.darkStone), PELVIS));
  parts.push(skinRigid(paint(ellipsoid([0.17, 0.21, 0.1], CORE, [0.2, 0, 0], 12, 10), S.core), CHEST));
  for (const [i, x, y, z, lean] of [
    [0, 0.0, 2.62, -0.42, 0.6],
    [1, 0.32, 2.5, -0.5, 0.9],
    [2, -0.3, 2.48, -0.46, 0.8],
  ] as const) {
    const tip: Vec3 = [x * 1.5, y + 0.42 - i * 0.06, z - lean * 0.35];
    parts.push(skinRigid(paint(limb([x, y - 0.1, z + 0.08], tip, 0.12 - i * 0.015, 0.01, 5), S.crystal), CHEST));
  }

  const head: BufferGeometry[] = [
    paint(rock(1, [0.34, 0.27, 0.34], 0.14, 5, [0, 2.5, 0.48]), S.stone),
    paint(rock(1, [0.36, 0.1, 0.18], 0.2, 6, [0, 2.66, 0.68], [-0.25, 0, 0], 1), S.darkStone),
    paint(rock(1, [0.24, 0.12, 0.16], 0.2, 7, [0, 2.36, 0.68], [0.3, 0, 0], 1), S.darkStone),
  ];
  for (const side of [1, -1]) {
    head.push(paint(ellipsoid([0.075, 0.028, 0.03], [side * 0.13, 2.56, 0.79], [0, side * 0.3, side * -0.25], 10, 6), S.eye));
  }
  for (const g of head) parts.push(skinRigid(g, HEAD));

  for (const side of [1, -1]) {
    const L = side > 0;
    const sh: Vec3 = L ? J.shoulderL : mirror(J.shoulderL);
    const el: Vec3 = L ? J.elbowL : mirror(J.elbowL);
    const wr: Vec3 = L ? J.wristL : mirror(J.wristL);
    const arm = L ? ARM_L : ARM_R;
    const fore = L ? FORE_L : FORE_R;
    const sd = L ? 0 : 20;
    const fist: Vec3 = [wr[0] + side * 0.03, wr[1] - 0.3, wr[2] + 0.08];
    parts.push(skinRigid(paint(rock(1, [0.5, 0.42, 0.5], 0.22, 8 + sd, [sh[0] + side * 0.08, sh[1] + 0.1, sh[2] - 0.02], [0, 0, side * 0.35]), S.darkStone), arm));
    parts.push(skinRigid(paint(boulderMass(sh, el, 0.34, 0.27, 9 + sd), S.stone), arm));
    parts.push(skinRigid(paint(boulderMass(el, fist, 0.27, 0.42, 11 + sd, 0.16), S.stone), fore));
    parts.push(skinRigid(paint(rock(1, [0.26, 0.2, 0.28], 0.25, 12 + sd, [fist[0] + side * 0.12, fist[1] + 0.12, fist[2] - 0.05], [0.4, 0, side * 0.6]), S.darkStone), fore));

    const hip: Vec3 = L ? J.hipL : mirror(J.hipL);
    const knee: Vec3 = L ? J.kneeL : mirror(J.kneeL);
    const ankle: Vec3 = L ? J.ankleL : mirror(J.ankleL);
    const thigh = L ? THIGH_L : THIGH_R;
    const shin = L ? SHIN_L : SHIN_R;
    parts.push(skinRigid(paint(boulderMass(hip, knee, 0.36, 0.3, 13 + sd), S.stone), thigh));
    parts.push(skinRigid(paint(boulderMass(knee, [ankle[0], 0.05, ankle[2] + 0.04], 0.29, 0.36, 14 + sd, 0.08), S.darkStone), shin));
  }
  return mergeParts(parts);
}

const FX: CreatureFxOptions = {
  name: 'creature-golem-fx',
  shadowRadius: 1.7,
  shadowAlpha: 0.4,
  runeOrbit: 1.0,
  runeHeight: 3.35,
  runeSize: 0.26,
};

interface Assets {
  body: BufferGeometry;
  hull: BufferGeometry;
  bodyMat: ToonNodeMaterial;
  outlineMat: ToonNodeMaterial;
  fx: BufferGeometry;
  fxMat: MeshBasicNodeMaterial;
}

let assets: Assets | null = null;

function getAssets(): Assets {
  if (assets) return assets;
  const mats = createCreatureToonMaterials({
    name: 'creature-golem',
    height: 3.0,
    dissolveScale: 0.75,
    emberColor: '#ff6a1f',
    selfShadow: 5,
    surface: (i) => {
      const stoneMask = i.surf.w;
      const facet = fract(sin(dot(i.n, vec3(12.9898, 78.233, 37.719))).mul(43758.5453));
      const broad = triplanar(i.p, i.n, 0.55, i.seed.mul(5));
      const cells = triplanar(i.p, i.n, 0.3, 0.71);
      const damage = i.fx.z;

      const nearCore = smoothstep(1.6, 0.2, length(i.p.sub(vec3(...CORE))));
      const region = broad.r.add(nearCore.mul(0.45));
      const front = float(0.95).sub(damage.mul(0.75));
      const reach = smoothstep(front, front.add(0.1), region);
      const hint = smoothstep(front.sub(0.3), front.sub(0.05), region);
      const aa = fwidth(cells.a).max(1e-4);
      const width = float(0.06).add(damage.mul(0.035));
      const crack = smoothstep(width.add(aa), width.sub(aa), cells.a).mul(stoneMask);
      const glowing = crack.mul(reach);
      const seam = smoothstep(aa.add(0.035), float(0.035).sub(aa), cells.a).mul(stoneMask).mul(hint);
      const scar = max(glowing, seam);

      const moss = step(0.66, i.n.y.add(facet.sub(0.5).mul(0.3))).mul(stoneMask).mul(float(1).sub(scar));
      const mossColor = mix(vcol('#2f5426'), vcol('#41682c'), facet);
      const stoneColor = i.color.mul(mix(float(0.93), float(1.07), facet));
      const flicker = sin(time.mul(2.3).add(i.p.y.mul(3.1)).add(i.seed.mul(9))).mul(0.25).add(0.75);
      const crackGlow = vec3(1, 0.32, 0.08).mul(glowing.mul(float(0.8).sub(damage.mul(0.2))).mul(flicker));
      const corePulse = sin(time.mul(2.0).add(i.seed.mul(6))).mul(0.18).add(0.9);

      const glowPart = step(0.5, i.surf.z);
      const crystal = step(0.1, i.surf.z).mul(float(1).sub(glowPart));
      const rockLook = mixLook(lookNodes(LOOK.stone), lookNodes(LOOK.moss), moss);
      const look = mixLook(mixLook(rockLook, lookNodes(LOOK.crystal), crystal), lookNodes(LOOK.glow), glowPart);
      return {
        albedo: mix(mix(stoneColor, mossColor, moss), vcol('#1e1416'), scar),
        emissive: vcol('#ff5a1c').mul(i.surf.z.mul(4)).mul(corePulse).add(crackGlow),
        look,
        outlineWidth: mix(float(1), float(0.4), glowPart),
      };
    },
  });
  const body = bodyGeometry();
  assets = {
    body,
    hull: smoothHullGeometry(body),
    bodyMat: mats.body,
    outlineMat: mats.outline,
    fx: createFxGeometry(FX),
    fxMat: createFxMaterial(FX),
  };
  return assets;
}

export function disposeGolemAssets(): void {
  if (!assets) return;
  assets.body.dispose();
  assets.hull.dispose();
  assets.bodyMat.dispose();
  assets.outlineMat.dispose();
  assets.fx.dispose();
  assets.fxMat.dispose();
  assets = null;
}

const GROUND_SPEED = 6;
const WALK_SPEED = 1.9;
const STRIDE = 1.25;
const FALLBACK = { windup: 0.7, active: 0.1, recovery: 0.6 };
const KNOCKDOWN_TIME = 2.5;
const DEATH_TIME = 1.3;

type Move = 'slam' | 'sweep' | 'other';
const moveOf = (id: string | undefined): Move => (id?.includes('slam') ? 'slam' : id?.includes('sweep') ? 'sweep' : 'other');

export function createGolem(): CharacterVisual {
  const a = getAssets();
  const seed = instanceSeed();
  const root = new Group();
  root.name = 'stoneGolem';
  const rig = new Rig(a.body, a.bodyMat, BONES, new Sphere(new Vector3(0, 1.5, 0.3), 2.9));
  rig.mesh.scale.setScalar(0.97 + seed * 0.06);
  const fxData = new Vector4(0, 0, 0, seed);
  const glowData = new Vector4(1, 1, 0, 0);
  rig.mesh.userData[FX_KEY] = fxData;
  rig.mesh.userData[GLOW_KEY] = glowData;
  root.add(rig.mesh);
  const releaseOutline = attachCreatureOutline(rig, a.hull, a.outlineMat, true);

  const runes = new RuneOrbit(seed * Math.PI * 2, 1.4);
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
  let damage = 0;

  const arms = (lx: number, lz: number, fl: number, rx = lx, rz = lz, fr = fl) => {
    rig.rot(ARM_L, lx, 0, lz);
    rig.rot(ARM_R, rx, 0, -rz);
    rig.rot(FORE_L, fl);
    rig.rot(FORE_R, fr);
  };
  const legs = (l: number, r: number, bend = 0) => {
    rig.rot(THIGH_L, l - bend);
    rig.rot(SHIN_L, -l * 0.4 + bend * 1.7);
    rig.rot(THIGH_R, r - bend);
    rig.rot(SHIN_R, -r * 0.4 + bend * 1.7);
  };
  const crouch = (depth: number) => {
    rig.move(PELVIS, 0, -depth, 0);
    legs(0, 0, depth * 1.5);
  };

  const windup = (move: Move, k: number, t: number) => {
    if (move === 'slam') {
      crouch(0.12 * k);
      rig.move(PELVIS, 0, 0.1 * smooth(t * 1.4 - 0.4), -0.08 * k);
      rig.rot(CHEST, -0.42 * k);
      rig.rot(HEAD, 0.25 * k);
      arms(-2.8 * k, 0.12 * k, -0.95 * k);
    } else if (move === 'sweep') {
      crouch(0.22 * k);
      rig.rot(PELVIS, 0, 0.35 * k);
      rig.rot(CHEST, -0.12 * k, 0.95 * k, 0.12 * k);
      rig.rot(HEAD, 0, -0.6 * k);
      rig.rot(ARM_R, -0.4 * k, 0.5 * k, -1.25 * k);
      rig.rot(FORE_R, -0.25 * k);
      rig.rot(ARM_L, -0.6 * k, 0, 0.35 * k);
      rig.rot(FORE_L, -1.1 * k);
    } else {
      crouch(0.14 * k);
      rig.rot(CHEST, -0.3 * k);
      arms(-1.6 * k, 0.55 * k, -0.7 * k);
    }
  };

  const active = (move: Move, k: number) => {
    if (move === 'slam') {
      crouch(0.42);
      rig.move(PELVIS, 0, 0, 0.18);
      rig.rot(PELVIS, 0.25);
      rig.rot(CHEST, 0.75 * k + 0.2);
      rig.rot(HEAD, -0.35);
      arms(-0.95 - 0.4 * (1 - k), 0.12, -0.3);
    } else if (move === 'sweep') {
      const swing = 0.95 - 2.2 * k;
      crouch(0.24);
      rig.rot(PELVIS, 0, 0.35 - 0.8 * k);
      rig.rot(CHEST, 0.05, swing, -0.1 * k);
      rig.rot(HEAD, 0, -0.3 * swing);
      rig.rot(ARM_R, -1.2 + 0.2 * k, 0.4 - 0.4 * k, -1.35);
      rig.rot(FORE_R, -0.1);
      rig.rot(ARM_L, -0.3, 0, 0.6);
      rig.rot(FORE_L, -1.2);
    } else {
      crouch(0.3);
      rig.rot(CHEST, 0.55);
      arms(-1.25, 0.2, -0.2);
    }
  };

  const recovery = (move: Move, k: number, elapsed: number) => {
    const settle = Math.sin(elapsed * 14) * Math.exp(-elapsed * 7);
    if (move === 'slam') {
      crouch(0.42 * k + 0.03 * settle);
      rig.move(PELVIS, 0, 0, 0.18 * k);
      rig.rot(PELVIS, 0.25 * k);
      rig.rot(CHEST, 0.95 * k);
      rig.rot(HEAD, -0.35 * k);
      arms(-1.0 * k, 0.12 * k, -0.3 * k);
    } else if (move === 'sweep') {
      crouch(0.24 * k);
      rig.rot(PELVIS, 0, -0.45 * k);
      rig.rot(CHEST, 0.05 * k, -1.35 * k + 0.05 * settle, -0.1 * k);
      rig.rot(ARM_R, -1.0 * k, 0, -1.1 * k);
      rig.rot(ARM_L, -0.3 * k, 0, 0.6 * k);
      rig.rot(FORE_L, -1.2 * k);
    } else {
      crouch(0.3 * k);
      rig.rot(CHEST, 0.55 * k);
      arms(-1.2 * k, 0.2 * k, -0.2 * k);
    }
  };

  const update = (dt: number, state: CharacterAnimState) => {
    const s = readAnim(state, anim);
    clock += dt;
    const t = s.actionTime;
    rig.clear();

    const free = s.action === 'idle' || s.action === 'move';
    const v = s.speed01 * GROUND_SPEED;
    gait = damp(gait, free ? Math.min(1.2, v / WALK_SPEED) : 0, 6, dt);
    step += dt * Math.PI * (v / STRIDE) * (free ? 1 : 0);

    const breathe = Math.sin(clock * 1.3 + seed * 6);
    rig.move(CHEST, 0, breathe * 0.02, 0);
    rig.scale(CHEST, 1 + breathe * 0.012);
    rig.rot(CHEST, 0.12);
    rig.rot(HEAD, -0.05 + wiggle(clock * 0.35, seed) * 0.08, wiggle(clock * 0.25, seed + 1) * 0.35 * (1 - gait));
    arms(0.08 + breathe * 0.02, 0.1, -0.2);
    legs(0, 0, 0.08);

    if (gait > 0.01) {
      const sw = Math.sin(step);
      const plant = Math.abs(Math.cos(step));
      const thud = Math.pow(1 - plant, 6);
      rig.move(PELVIS, sw * 0.06 * gait, (plant * 0.07 - 0.08 - thud * 0.05) * gait, 0);
      rig.rot(PELVIS, 0.06 * gait, sw * 0.16 * gait, -sw * 0.09 * gait);
      rig.rot(CHEST, 0.16 * gait, -sw * 0.24 * gait, sw * 0.12 * gait);
      rig.rot(HEAD, -0.08 * gait, sw * 0.1 * gait);
      legs(sw * 0.5 * gait, -sw * 0.5 * gait, 0.12 * gait);
      arms(-sw * 0.42 * gait - 0.1 * gait, 0.12, -0.3 * gait, sw * 0.42 * gait - 0.1 * gait);
      rig.shakeMove(CHEST, 0, -thud * 0.03 * gait, 0);
    }

    let rate = 8;
    let glow = 1;
    let dissolve = 0;
    let shadow = 1;
    let crackBoost = 0;

    if (s.action === 'cast') {
      const move = moveOf(s.skillId);
      skillProgress(s.skillId, s.skillPhase, t, FALLBACK, prog);
      if (prog.phase === 'windup') {
        const k = easeOut(prog.t * 1.15);
        windup(move, k, prog.t);
        const tremble = prog.t * prog.t * 0.02;
        rig.shakeMove(PELVIS, Math.sin(clock * 63) * tremble, 0, Math.sin(clock * 47) * tremble);
        rig.shakeRot(CHEST, 0, Math.sin(clock * 55) * tremble, 0);
        glow = 1 + 1.6 * prog.t;
        crackBoost = 0.35 * prog.t;
        rate = 7;
      } else if (prog.phase === 'active') {
        active(move, smooth(prog.t * 1.2));
        glow = 2.6;
        crackBoost = 0.35;
        rate = 45;
      } else {
        const k = 1 - smooth(prog.t * 1.1 - 0.15);
        recovery(move, k, prog.elapsed);
        glow = 1 + 1.4 * k;
        crackBoost = 0.25 * k;
        rate = 6;
      }
    } else if (s.action === 'hitstun') {
      const r = t < 0.05 ? t / 0.05 : Math.exp(-(t - 0.05) * 5);
      rig.move(PELVIS, 0, -0.04 * r, -0.08 * r);
      rig.rot(CHEST, -0.18 * r, 0.1 * r);
      rig.rot(HEAD, -0.3 * r, 0, 0.15 * r);
      arms(-0.3 * r, 0.35 * r, -0.2 * r, 0.1 * r, 0.2 * r);
      glow = 1 + 0.8 * r;
      rate = 30;
    } else if (s.action === 'stunned') {
      const k = easeOut(t / 0.5);
      const sway = Math.sin(t * 2.1 + seed * 3);
      const nod = Math.sin(t * 4.3) * 0.5 + 0.5;
      crouch(0.32 * k);
      rig.rot(PELVIS, 0.1 * k, 0, sway * 0.08);
      rig.rot(CHEST, 0.5 * k + nod * 0.05, sway * 0.18, -sway * 0.12);
      rig.rot(HEAD, 0.6 * k + nod * 0.12, -sway * 0.25, sway * 0.2);
      arms(0.15 * k, 0.05, -0.05, -0.55 * k, 0.15, -0.5 * k);
      glow = 0.35 + 0.65 * Math.max(0, Math.sin(clock * 11 + seed)) ** 4;
      rate = 6;
    } else if (s.action === 'knockdown') {
      const fall = easeIn(t / 0.42);
      const impact = t > 0.42 ? Math.sin((t - 0.42) * 22) * Math.exp(-(t - 0.42) * 8) : 0;
      const rise = smooth((t - (KNOCKDOWN_TIME - 0.65)) / 0.65);
      const down = fall * (1 - rise * 0.55);
      rig.move(PELVIS, 0, -0.82 * down + 0.05 * impact, -0.35 * down);
      rig.rot(PELVIS, -1.38 * down + 0.06 * impact);
      rig.rot(CHEST, -0.1 * down + 0.15 * rise);
      rig.rot(HEAD, 0.55 * down + 0.08 * impact, 0, 0.25 * down);
      rig.rot(ARM_L, -0.4 * down - 0.9 * rise, 0, 1.05 * down);
      rig.rot(ARM_R, -0.2 * down - 0.9 * rise, 0, -1.2 * down);
      rig.rot(FORE_L, -0.3 * down);
      rig.rot(FORE_R, -0.45 * down);
      rig.rot(THIGH_L, 1.15 * down - 0.4 * rise, 0, 0.12 * down);
      rig.rot(SHIN_L, 0.25 * down + 0.6 * rise);
      rig.rot(THIGH_R, 0.9 * down, 0, -0.12 * down);
      rig.rot(SHIN_R, 0.55 * down + 0.3 * rise);
      if (t > 0.42) rig.shakeMove(CHEST, 0, 0.04 * impact, 0);
      glow = 0.55 + 0.5 * rise;
      rate = t < 0.5 ? 30 : 8;
    } else if (s.action === 'dodge') {
      crouch(0.1);
      rig.rot(CHEST, -0.15);
      rate = 15;
    } else if (s.action === 'dead') {
      const buckle = easeIn(t / 0.4);
      const crumble = smooth((t - 0.38) / 0.7);
      const r = t < 0.05 ? t / 0.05 : Math.exp(-(t - 0.05) * 8);
      rig.move(PELVIS, 0, -0.62 * buckle - 0.35 * crumble, 0.2 * buckle);
      rig.rot(PELVIS, 0.2 * buckle);
      legs(0, 0, 0.95 * buckle);
      rig.rot(CHEST, 0.55 * buckle - 0.2 * r + 0.2 * crumble);
      rig.move(CHEST, 0, -0.25 * crumble, 0);
      rig.rot(HEAD, 0.55 * buckle + 0.6 * crumble, 0, 0.5 * crumble);
      rig.move(HEAD, 0.15 * crumble, -0.75 * crumble, 0.25 * crumble);
      arms(-0.3 * buckle, 0.35 * buckle + 0.5 * crumble, -0.2, -0.45 * buckle, 0.5 * buckle + 0.45 * crumble);
      rig.move(FORE_L, 0.12 * crumble, -0.45 * crumble, 0);
      rig.move(FORE_R, -0.1 * crumble, -0.55 * crumble, 0.05 * crumble);
      rig.move(ARM_L, 0.1 * crumble, -0.3 * crumble, 0);
      rig.move(ARM_R, -0.1 * crumble, -0.25 * crumble, 0);
      rig.shakeMove(CHEST, Math.sin(clock * 57) * 0.025 * r, 0, Math.sin(clock * 41) * 0.025 * r);
      glow = Math.max(0, 1.8 * r + 1 - crumble);
      crackBoost = 0.4 * (1 - crumble);
      dissolve = clamp01((t - 0.35) / (DEATH_TIME - 0.4));
      shadow = 1 - smooth((t - 0.4) / (DEATH_TIME - 0.4));
      rate = 22;
    }

    rig.apply(dt, rate);
    damage = damp(damage, clamp01(1 - s.hp01 + crackBoost), 10, dt);
    fxData.set(s.hitFlash * 0.85, dissolve, Math.min(1, damage), seed);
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
