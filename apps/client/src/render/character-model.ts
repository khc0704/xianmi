// Cultivator (修士) model: skinned body in white / azure robes with gold trim, hair crown, sword + scabbard.
// Owner: technical artist #2 (creatures). See docs/tech/creatures.md §5.
import {
  DoubleSide,
  LatheGeometry,
  Quaternion,
  TorusGeometry,
  Vector2,
  Vector3,
  type BufferGeometry,
  type MeshStandardNodeMaterial,
  type Texture,
} from 'three/webgpu';
import { dot, float, mix, normalMap, normalView, normalWorld, smoothstep, step, texture, uv, vec3 } from 'three/tsl';
import {
  ellipsoid,
  joinPlain,
  limb,
  mergeParts,
  paint,
  paintBy,
  skinBy,
  skinRigid,
  tube,
  weldNormals,
  type Influences,
  type Surface,
  type Vec3,
} from './character-geometry';
import { towardSun } from './context';
import { THUNDER_GLOW, createCreatureMaterial, triplanar, type SurfaceInput, type SurfaceOut } from './character-material';
import type { BoneDef } from './character-rig';

export const B = {
  ROOT: 0,
  BODY: 1,
  HIPS: 2,
  SPINE: 3,
  CHEST: 4,
  HEAD: 5,
  HAIR: 6,
  ARM_L: 7,
  FORE_L: 8,
  HAND_L: 9,
  ARM_R: 10,
  FORE_R: 11,
  HAND_R: 12,
  THIGH_L: 13,
  SHIN_L: 14,
  THIGH_R: 15,
  SHIN_R: 16,
  ROBE_F: 17,
  ROBE_B: 18,
} as const;

/** Joints in model space; the character's left is +X (it faces +Z). */
const J = {
  hips: [0, 0.98, 0],
  spine: [0, 1.12, 0],
  chest: [0, 1.3, 0],
  neck: [0, 1.53, 0],
  hair: [0, 1.62, -0.09],
  shoulderL: [0.18, 1.45, -0.01],
  elbowL: [0.205, 1.175, -0.02],
  wristL: [0.215, 0.92, 0.0],
  hipL: [0.095, 0.94, 0],
  kneeL: [0.1, 0.5, 0.01],
  ankleL: [0.1, 0.08, 0.0],
  robeF: [0, 1.0, 0.08],
  robeB: [0, 1.0, -0.08],
} as const satisfies Record<string, Vec3>;

const mirror = (p: Vec3): Vec3 => [-p[0], p[1], p[2]];

export const CULTIVATOR_BONES: BoneDef[] = [
  { parent: -1, at: [0, 0, 0] },
  { parent: B.ROOT, at: [0, 0, 0] },
  { parent: B.BODY, at: J.hips },
  { parent: B.HIPS, at: J.spine },
  { parent: B.SPINE, at: J.chest },
  { parent: B.CHEST, at: J.neck },
  { parent: B.HEAD, at: J.hair },
  { parent: B.CHEST, at: J.shoulderL },
  { parent: B.ARM_L, at: J.elbowL },
  { parent: B.FORE_L, at: J.wristL },
  { parent: B.CHEST, at: mirror(J.shoulderL) },
  { parent: B.ARM_R, at: mirror(J.elbowL) },
  { parent: B.FORE_R, at: mirror(J.wristL) },
  { parent: B.HIPS, at: J.hipL },
  { parent: B.THIGH_L, at: J.kneeL },
  { parent: B.HIPS, at: mirror(J.hipL) },
  { parent: B.THIGH_R, at: mirror(J.kneeL) },
  { parent: B.HIPS, at: J.robeF },
  { parent: B.HIPS, at: J.robeB },
];

export const HAND_SOCKET: Vec3 = [0, -0.075, 0.01];
/** Chest space, relative to the chest joint. */
export const BACK_SOCKET = { at: [-0.15, 0.24, -0.15] as Vec3, dir: [0.42, -0.9, -0.02] as Vec3 };
export const BLADE = { base: 0.34, tip: 0.98 };

export const CULTIVATOR_PALETTE = {
  robe: { color: '#eef1f2', rough: 0.72, aux: 1 },
  robeShade: { color: '#dfe6ea', rough: 0.75, aux: 1 },
  azure: { color: '#5fa6e0', rough: 0.55, aux: 1 },
  deepAzure: { color: '#2a6fb0', rough: 0.5, aux: 1 },
  gold: { color: '#d9a441', rough: 0.32, metal: 0.9 },
  skin: { color: '#e9c3a4', rough: 0.55 },
  hair: { color: '#141012', rough: 0.42 },
  boot: { color: '#1f252d', rough: 0.5 },
  jade: { color: '#bfe8d6', rough: 0.2, glow: 0.25 },
  lacquer: { color: '#1b3550', rough: 0.3, metal: 0.2 },
  blade: { color: '#e4ebf2', rough: 0.16, metal: 1, glow: 0.6 },
  edge: { color: '#f4f8fc', rough: 0.1, metal: 1, glow: 1 },
  grip: { color: '#1b2f47', rough: 0.6 },
} satisfies Record<string, Surface>;

const S = CULTIVATOR_PALETTE;

const smoothstepN = (e0: number, e1: number, x: number) => {
  const t = Math.min(1, Math.max(0, (x - e0) / (e1 - e0)));
  return t * t * (3 - 2 * t);
};

function lapel(p: Vector3, n: Vector3, base: Surface): Surface {
  if (n.z < 0.15 || p.y < 1.08) return base;
  const line = 0.085 - (1.47 - p.y) * 0.72;
  const d = p.x - line;
  if (Math.abs(d) < 0.011) return S.gold;
  if (d > 0.011 && d < 0.045) return S.azure;
  return base;
}

export function ring(at: Vec3, toward: Vec3, radius: number, thickness: number): BufferGeometry {
  const g = new TorusGeometry(radius, thickness, 6, 20);
  g.deleteAttribute('uv');
  const axis = new Vector3(toward[0] - at[0], toward[1] - at[1], toward[2] - at[2]).normalize();
  g.applyQuaternion(new Quaternion().setFromUnitVectors(new Vector3(0, 0, 1), axis));
  g.translate(at[0], at[1], at[2]);
  return g;
}

function torso(): BufferGeometry[] {
  const parts: BufferGeometry[] = [];
  const upper = (p: Vector3): Influences =>
    p.y > 1.3 ? [[B.CHEST, 1]] : [[B.SPINE, 1 - smoothstepN(1.18, 1.3, p.y)], [B.CHEST, smoothstepN(1.18, 1.3, p.y)]];
  const lower = (p: Vector3): Influences => [[B.HIPS, 1 - smoothstepN(1.06, 1.18, p.y)], [B.SPINE, smoothstepN(1.06, 1.18, p.y)]];

  parts.push(skinBy(paintBy(ellipsoid([0.158, 0.2, 0.1], [0, 1.35, 0.0], [0, 0, 0], 20, 14), (p, n) => lapel(p, n, S.robe)), upper));
  parts.push(skinBy(paintBy(ellipsoid([0.136, 0.13, 0.092], [0, 1.15, 0.0], [0, 0, 0], 18, 10), (p, n) => lapel(p, n, S.robe)), (p) => (p.y > 1.12 ? upper(p) : lower(p))));
  parts.push(
    skinBy(
      paintBy(ellipsoid([0.142, 0.045, 0.098], [0, 1.07, 0.0], [0, 0, 0], 20, 6), (p) =>
        Math.abs(p.y - 1.07) > 0.033 ? S.gold : S.deepAzure,
      ),
      lower,
    ),
  );
  parts.push(skinRigid(paint(ellipsoid([0.03, 0.026, 0.012], [0.0, 1.07, 0.097], [0, 0, 0], 10, 6), S.jade), B.HIPS));
  parts.push(skinRigid(paint(ring([0, 1.485, 0.0], [0, 1.7, 0.0], 0.085, 0.014), S.gold), B.CHEST));
  parts.push(skinRigid(paintBy(ellipsoid([0.13, 0.045, 0.1], [0, 1.468, -0.005], [0, 0, 0], 18, 8), (p) => (p.y < 1.44 ? S.gold : S.azure)), B.CHEST));
  for (const side of [1, -1]) {
    parts.push(
      skinRigid(
        paintBy(ellipsoid([0.085, 0.066, 0.082], [side * 0.165, 1.46, -0.01], [0, 0, side * 0.3], 14, 9), (p) =>
          p.y < 1.425 ? S.gold : S.azure,
        ),
        B.CHEST,
      ),
    );
  }
  parts.push(
    skinBy(
      paintBy(limb([0, 1.45, -0.005], [0, 1.6, 0.0], 0.06, 0.042, 12), (p) => (p.y > 1.5 ? S.skin : p.y > 1.488 ? S.gold : S.azure)),
      (p) => (p.y > 1.52 ? [[B.HEAD, 1]] : [[B.CHEST, 1]]),
    ),
  );
  return parts;
}

function skirt(): BufferGeometry {
  const prof: Vector2[] = [];
  const rows = 12;
  for (let i = 0; i <= rows; i++) {
    const t = i / rows;
    const y = 1.08 - t * 1.03;
    const r = 0.135 + 0.16 * t ** 1.15 + 0.012 * Math.sin(t * Math.PI);
    prof.push(new Vector2(r, y));
  }
  prof.reverse();
  const g = new LatheGeometry(prof, 28);
  g.deleteAttribute('uv');
  g.scale(1, 1, 0.82);
  g.computeVertexNormals();
  weldNormals(g);
  paintBy(g, (p) => {
    if (p.y < 0.075) return S.gold;
    if (p.y < 0.15) return S.azure;
    if (p.z > 0 && Math.abs(p.x + 0.03 + (1.06 - p.y) * 0.03) < 0.012) return S.gold;
    return p.z < 0 ? S.robeShade : S.robe;
  });
  return skinBy(g, (p) => {
    const h = smoothstepN(1.02, 0.1, p.y);
    const r = Math.hypot(p.x, p.z / 0.82) || 1;
    const side = p.x / r;
    const front = p.z / 0.82 / r;
    const left = smoothstepN(-0.6, 0.6, side);
    const leg = h * 0.42;
    const back = h * 0.55 * smoothstepN(0.05, 0.8, -front);
    const fwd = h * 0.3 * smoothstepN(0.05, 0.8, front);
    const inf: [number, number][] = [
      [B.HIPS, Math.max(0, 1 - leg - back - fwd)],
      [B.THIGH_L, leg * left],
      [B.THIGH_R, leg * (1 - left)],
      [back > fwd ? B.ROBE_B : B.ROBE_F, Math.max(back, fwd)],
    ];
    return inf;
  });
}

const HEAD_PIVOT: Vec3 = [0, 1.56, 0];
const HEAD_SCALE = 1.12;

function scaleAbout(g: BufferGeometry, at: Vec3, k: number): BufferGeometry {
  g.translate(-at[0], -at[1], -at[2]);
  g.scale(k, k, k);
  g.translate(at[0], at[1], at[2]);
  return g;
}

function head(): BufferGeometry[] {
  const parts: BufferGeometry[] = [];
  parts.push(paint(ellipsoid([0.083, 0.108, 0.098], [0, 1.66, 0.012], [0, 0, 0], 18, 14), S.skin));
  parts.push(paint(ellipsoid([0.058, 0.05, 0.068], [0, 1.592, 0.035], [0.2, 0, 0], 12, 8), S.skin));
  parts.push(paint(ellipsoid([0.09, 0.098, 0.106], [0, 1.695, 0.0], [-0.42, 0, 0], 18, 12), S.hair));
  parts.push(paint(ellipsoid([0.052, 0.05, 0.054], [0, 1.8, -0.03], [0, 0, 0], 12, 8), S.hair));
  parts.push(paint(ellipsoid([0.066, 0.032, 0.068], [0, 1.815, -0.03], [0, 0, 0], 14, 6), S.gold));
  parts.push(paint(ellipsoid([0.034, 0.046, 0.012], [0, 1.845, 0.022], [-0.2, 0, 0], 8, 6), S.gold));
  parts.push(paint(limb([0.11, 1.82, -0.03], [-0.11, 1.82, -0.03], 0.009, 0.007, 6), S.jade));
  for (const side of [1, -1]) {
    parts.push(paint(ellipsoid([0.02, 0.0045, 0.005], [side * 0.032, 1.69, 0.104], [0, 0, side * -0.15], 8, 4), S.hair));
  }
  return parts.map((g) => skinRigid(scaleAbout(g, HEAD_PIVOT, HEAD_SCALE), B.HEAD));
}

function hair(): BufferGeometry[] {
  const fall = tube(
    [
      [0, 1.72, -0.07],
      [0, 1.6, -0.11],
      [0, 1.44, -0.125],
      [0, 1.28, -0.118],
    ],
    0.055,
    0.018,
    8,
    10,
  );
  fall.scale(1, 1, 0.75);
  fall.translate(0, 0, -0.03);
  scaleAbout(fall, HEAD_PIVOT, HEAD_SCALE);
  const ribbons = [1, -1].map((side) =>
    paint(
      tube(
        [
          [side * 0.03, 1.81, -0.08],
          [side * 0.05, 1.72, -0.14],
          [side * 0.06, 1.56, -0.17],
        ],
        0.013,
        0.006,
        5,
        6,
      ),
      S.azure,
    ),
  );
  for (const r of ribbons) scaleAbout(r, HEAD_PIVOT, HEAD_SCALE);
  return [
    skinBy(paint(fall, S.hair), (p) => [
      [B.HEAD, 1 - smoothstepN(1.62, 1.45, p.y)],
      [B.HAIR, smoothstepN(1.62, 1.45, p.y)],
    ]),
    ...ribbons.map((g) => skinBy(g, (p) => [[B.HEAD, 1 - smoothstepN(1.74, 1.6, p.y)], [B.HAIR, smoothstepN(1.74, 1.6, p.y)]])),
  ];
}

function arm(side: 1 | -1): BufferGeometry[] {
  const L = side > 0;
  const sh: Vec3 = L ? J.shoulderL : mirror(J.shoulderL);
  const el: Vec3 = L ? J.elbowL : mirror(J.elbowL);
  const wr: Vec3 = L ? J.wristL : mirror(J.wristL);
  const upper = L ? B.ARM_L : B.ARM_R;
  const fore = L ? B.FORE_L : B.FORE_R;
  const hand = L ? B.HAND_L : B.HAND_R;
  const parts: BufferGeometry[] = [];
  parts.push(skinBy(paint(limb(sh, el, 0.058, 0.056, 12), S.robe), (p) => [[upper, 1 - smoothstepN(el[1] + 0.06, el[1] - 0.02, p.y)], [fore, smoothstepN(el[1] + 0.06, el[1] - 0.02, p.y)]]));
  const cuffA: Vec3 = [wr[0] + side * 0.01, wr[1] + 0.012, wr[2] + 0.01];
  parts.push(skinRigid(paint(ring(cuffA, el, 0.104, 0.009), S.gold), fore));
  const sleeve = joinPlain([
    limb([el[0], el[1] + 0.02, el[2]], [wr[0] + side * 0.01, wr[1] + 0.01, wr[2] + 0.01], 0.06, 0.105, 14),
    ellipsoid([0.075, 0.14, 0.095], [wr[0] + side * 0.012, wr[1] + 0.02, wr[2] - 0.035], [0.12, 0, 0], 14, 10),
  ]);
  parts.push(
    skinBy(
      paintBy(sleeve, (p) => (p.y < wr[1] + 0.09 && p.y > wr[1] + 0.03 ? S.azure : S.robe)),
      (p) => [[fore, 1 - smoothstepN(wr[1] + 0.02, wr[1] - 0.1, p.y) * 0.5], [hand, smoothstepN(wr[1] + 0.02, wr[1] - 0.1, p.y) * 0.5]],
    ),
  );
  parts.push(skinRigid(paint(ellipsoid([0.03, 0.05, 0.04], [wr[0], wr[1] - 0.06, wr[2] + 0.01], [0, 0, 0], 10, 8), S.skin), hand));
  return parts;
}

function legs(side: 1 | -1): BufferGeometry[] {
  const L = side > 0;
  const knee: Vec3 = L ? J.kneeL : mirror(J.kneeL);
  const ankle: Vec3 = L ? J.ankleL : mirror(J.ankleL);
  const shin = L ? B.SHIN_L : B.SHIN_R;
  return [
    skinRigid(paint(limb(knee, ankle, 0.05, 0.042, 10), S.robeShade), shin),
    skinRigid(paint(ellipsoid([0.044, 0.04, 0.105], [ankle[0], 0.042, ankle[2] + 0.04], [0, 0, 0], 12, 8), S.boot), shin),
  ];
}

function scabbard(): BufferGeometry[] {
  const hilt: Vec3 = [J.chest[0] + BACK_SOCKET.at[0], J.chest[1] + BACK_SOCKET.at[1], J.chest[2] + BACK_SOCKET.at[2]];
  const d = BACK_SOCKET.dir;
  const len = Math.hypot(d[0], d[1], d[2]);
  const along = (t: number): Vec3 => [hilt[0] + (d[0] / len) * t, hilt[1] + (d[1] / len) * t, hilt[2] + (d[2] / len) * t];
  return [
    skinRigid(paint(limb(along(0.1), along(0.96), 0.037, 0.026, 8), S.lacquer), B.CHEST),
    skinRigid(paint(limb(along(0.1), along(0.17), 0.041, 0.04, 8), S.gold), B.CHEST),
    skinRigid(paint(limb(along(0.9), along(0.97), 0.03, 0.024, 8), S.gold), B.CHEST),
  ];
}

export function cultivatorBodyGeometry(): BufferGeometry {
  return mergeParts([...torso(), skirt(), ...head(), ...hair(), ...arm(1), ...arm(-1), ...legs(1), ...legs(-1), ...scabbard()]);
}

export function swordGeometry(): BufferGeometry {
  const blade = limb([0, 0.09, 0], [0, BLADE.tip + 0.04, 0], 0.034, 0.003, 4);
  blade.scale(1, 1, 0.22);
  paintBy(blade, (p) => (Math.abs(p.x) > 0.015 ? S.edge : S.blade));
  return mergeParts([
    skinRigid(blade, 0),
    skinRigid(paint(limb([0, -0.085, 0], [0, 0.075, 0], 0.015, 0.016, 8), S.grip), 0),
    skinRigid(paint(ellipsoid([0.02, 0.018, 0.02], [0, -0.1, 0], [0, 0, 0], 8, 6), S.gold), 0),
    skinRigid(paint(ellipsoid([0.075, 0.018, 0.03], [0, 0.088, 0], [0, 0, 0], 12, 6), S.gold), 0),
    skinRigid(paint(ellipsoid([0.01, 0.012, 0.012], [0, 0.088, 0.02], [0, 0, 0], 6, 4), S.jade), 0),
  ]);
}

const CULTIVATOR_LOOK = {
  glowColor: THUNDER_GLOW,
  glowGain: 1.6,
  rimColor: '#d6e6ff',
  rimGain: 0.22,
  rimPower: 3.5,
  emberColor: THUNDER_GLOW,
  height: 1.85,
  dissolveScale: 2,
};

export const HERO_GROUP = { skin: 2, outfit: 3, hair: 4 } as const;

type Mask = SurfaceOut['roughness'];

const inGroup = (w: Mask, group: number): Mask => step(group - 0.5, w).sub(step(group + 0.5, w));

const SKIN_SCATTER = vec3(0.95, 0.32, 0.18);

interface SkinLayer {
  rgb: SurfaceOut['albedo'];
  rough: SurfaceOut['roughness'];
}

const cultivatorSurface =
  (skin: SkinLayer | null) =>
  (i: SurfaceInput, b: SurfaceOut): SurfaceOut => {
    const textured = skin ? inGroup(i.surf.w, HERO_GROUP.skin) : float(0);
    const cloth = i.surf.w.clamp(0, 1).mul(step(i.surf.w, 1.5));
    const blade = step(i.surf.w, -0.5);
    const weave = triplanar(i.p, i.n, 9, 0.3);
    const folds = triplanar(i.p, i.n, 2.6, 0.6);
    const shade = mix(float(1), mix(float(0.9), float(1.04), folds.g).mul(mix(float(0.97), float(1.02), weave.b)), cloth);
    const hemShade = mix(float(1), smoothstep(0.0, 0.35, i.p.y).mul(0.12).add(0.88), cloth);
    const albedo = b.albedo.mul(shade).mul(hemShade);
    const roughness = b.roughness.add(weave.b.sub(0.5).mul(0.12).mul(cloth));
    const emissive = b.emissive.mul(mix(float(1), i.glow.z, blade));
    if (!skin) return { ...b, albedo, roughness, emissive };
    const ndl = dot(normalWorld, towardSun);
    const terminator = ndl.add(0.45).div(1.45).clamp(0, 1).sub(ndl.clamp(0, 1));
    const scatter = skin.rgb.mul(SKIN_SCATTER).mul(terminator.mul(0.6).add(0.12)).mul(textured);
    const catchlight = smoothstep(0.035, 0.015, skin.rough).mul(textured).mul(1.6);
    return {
      ...b,
      albedo: mix(albedo, skin.rgb, textured),
      roughness: mix(roughness, skin.rough.max(0.05), textured),
      emissive: emissive.add(scatter).add(vec3(catchlight)),
      rim: mix(float(1), float(0.15), textured),
    };
  };

export function createCultivatorMaterial(): MeshStandardNodeMaterial {
  return createCreatureMaterial({ name: 'creature-cultivator', ...CULTIVATOR_LOOK, surface: cultivatorSurface(null) });
}

export interface TextureSet {
  map: Texture;
  normalMap: Texture | null;
  orm: Texture | null;
}

export interface HeroMaps {
  skin: Texture;
  outfit: TextureSet | null;
  hair: TextureSet | null;
}

const CAVITY = 0.35;

const WARM_SILVER = vec3(1.0, 0.9, 0.76);

function textureLayer(base: SurfaceOut, set: TextureSet, k: Mask, cutout: boolean): SurfaceOut {
  const color = texture(set.map, uv());
  const orm = set.orm ? texture(set.orm, uv()) : null;
  const chroma = color.r.max(color.g).max(color.b).sub(color.r.min(color.g).min(color.b));
  const silver = orm ? orm.b.mul(smoothstep(0.12, 0.04, chroma)) : float(0);
  const normal = set.normalMap ? mix(base.normal ?? normalView, normalMap(texture(set.normalMap, uv())), k).normalize() : base.normal;
  return {
    ...base,
    albedo: mix(base.albedo, orm ? color.rgb.mul(mix(float(1), orm.r, CAVITY)).mul(mix(vec3(1), WARM_SILVER, silver)) : color.rgb, k),
    roughness: mix(base.roughness, orm ? orm.g.add(silver.mul(0.12)) : float(0.6), k),
    metalness: mix(base.metalness, orm ? orm.b : float(0), k),
    rim: mix(base.rim ?? float(1), float(0.4), k),
    ...(normal ? { normal } : {}),
    ...(orm ? { ao: mix(base.ao ?? float(1), orm.r, k) } : {}),
    ...(cutout ? { cutout: k.lessThan(0.5).or(color.a.greaterThan(0.5)) } : {}),
  };
}

export function createHeroMaterial(maps: HeroMaps): MeshStandardNodeMaterial {
  const skin = texture(maps.skin, uv());
  const layered = cultivatorSurface({ rgb: skin.rgb, rough: skin.a });
  return createCreatureMaterial({
    name: 'creature-hero',
    ...CULTIVATOR_LOOK,
    side: DoubleSide,
    surface: (i, b) => {
      let s = layered(i, b);
      if (maps.outfit) s = textureLayer(s, maps.outfit, inGroup(i.surf.w, HERO_GROUP.outfit), false);
      if (maps.hair) s = textureLayer(s, maps.hair, step(HERO_GROUP.hair - 0.5, i.surf.w), true);
      return s;
    },
  });
}
