// Robes, hair crown, sword and scabbard for the skinned cultivator, built in rest (T-pose) character space.
// Owner: technical artist #2 (creatures). See docs/tech/creatures.md §5.
import { LatheGeometry, Vector2, Vector3, type BufferGeometry } from 'three/webgpu';
import {
  ellipsoid,
  limb,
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
import { CULTIVATOR_PALETTE as S, ring, swordGeometry } from './character-model';

export interface DressRig {
  joint(name: string): Vec3;
  bone(name: string): number;
}

const ss = (e0: number, e1: number, x: number) => {
  const t = Math.min(1, Math.max(0, (x - e0) / (e1 - e0)));
  return t * t * (3 - 2 * t);
};

export const NECK_Y = 1.49;
const WAIST_Y = 1.075;

export function lapel(p: Vector3, n: Vector3, base: Surface): Surface {
  if (n.z < 0.1 || p.y < WAIST_Y + 0.03 || p.y > NECK_Y + 0.01) return base;
  const line = 0.07 - (NECK_Y - p.y) * 0.62;
  const d = p.x - line;
  return d > -0.005 && d < 0.055 ? S.azure : base;
}

const hairline = (p: Vector3) => 1.6 + 0.155 * ss(-0.08, 0.09, p.z);
const isHair = (bone: string, p: Vector3) => bone === 'Head' && p.y > hairline(p);

export function bodySurface(bone: string, p: Vector3, n: Vector3): Surface {
  if (isHair(bone, p)) return S.hair;
  if (bone === 'Head' || bone === 'neck_01') return p.y < 1.5 ? lapel(p, n, S.robe) : S.skin;
  if (/^(hand|thumb|index|middle|ring|pinky)/.test(bone)) return S.skin;
  if (/^(foot|ball)/.test(bone)) return S.boot;
  if (/^calf/.test(bone)) return p.y < 0.22 ? S.boot : S.robeShade;
  if (/^thigh/.test(bone)) return S.robeShade;
  if (Math.abs(p.y - WAIST_Y) < 0.045) return Math.abs(p.y - WAIST_Y) > 0.033 ? S.gold : S.deepAzure;
  return lapel(p, n, S.robe);
}

export const bodyInflation = (bone: string, p: Vector3): number =>
  isHair(bone, p) ? 0.01 : /^(spine|clavicle|pelvis)/.test(bone) ? 0.014 : /^upperarm/.test(bone) ? 0.018 : /^lowerarm/.test(bone) ? 0.012 : 0;

function skirt(r: DressRig): BufferGeometry {
  const prof: Vector2[] = [];
  const rows = 11;
  const top = WAIST_Y + 0.01;
  const hem = 0.13;
  for (let i = 0; i <= rows; i++) {
    const t = i / rows;
    prof.push(new Vector2(0.152 + 0.15 * t ** 1.1 + 0.012 * Math.sin(t * Math.PI), top - t * (top - hem)));
  }
  prof.reverse();
  const g = new LatheGeometry(prof, 26);
  g.deleteAttribute('uv');
  g.scale(1, 1, 0.84);
  g.translate(0, 0, -0.01);
  g.computeVertexNormals();
  weldNormals(g);
  paintBy(g, (p) => {
    if (p.y < hem + 0.045) return S.gold;
    if (p.y < hem + 0.11) return S.azure;
    return p.z < 0 ? S.robeShade : S.robe;
  });
  const pelvis = r.bone('pelvis');
  const thighL = r.bone('skirt_l');
  const thighR = r.bone('skirt_r');
  const robeF = r.bone('robe_f');
  const robeB = r.bone('robe_b');
  return skinBy(g, (p) => {
    const h = ss(top - 0.02, top - 0.32, p.y);
    const rad = Math.hypot(p.x, p.z / 0.84) || 1;
    const front = p.z / 0.84 / rad;
    const left = ss(-0.55, 0.55, p.x / rad);
    const panel = 0.6 * Math.max(ss(0.2, 0.9, front), ss(0.2, 0.9, -front));
    const inf: Influences = [
      [pelvis, 1 - h],
      [thighL, h * (1 - panel) * left],
      [thighR, h * (1 - panel) * (1 - left)],
      [front > 0 ? robeF : robeB, h * panel],
    ];
    return inf;
  });
}

function sash(r: DressRig): BufferGeometry[] {
  const pelvis = r.bone('pelvis');
  const spine = r.bone('spine_01');
  const blend = (p: Vector3): Influences => [
    [pelvis, 1 - ss(WAIST_Y - 0.03, WAIST_Y + 0.05, p.y)],
    [spine, ss(WAIST_Y - 0.03, WAIST_Y + 0.05, p.y)],
  ];
  return [
    skinBy(
      paintBy(ellipsoid([0.158, 0.05, 0.135], [0, WAIST_Y, -0.004], [0, 0, 0], 22, 6), (p) =>
        Math.abs(p.y - WAIST_Y) > 0.036 ? S.gold : S.deepAzure,
      ),
      blend,
    ),
    skinRigid(paint(ellipsoid([0.032, 0.028, 0.014], [0, WAIST_Y, 0.13], [0, 0, 0], 10, 6), S.jade), pelvis),
    skinRigid(paint(limb([0.05, WAIST_Y - 0.02, 0.125], [0.07, WAIST_Y - 0.3, 0.105], 0.016, 0.01, 6, 2), S.azure), pelvis),
    skinRigid(paint(ellipsoid([0.016, 0.03, 0.01], [0.072, WAIST_Y - 0.32, 0.105], [0, 0, 0], 8, 6), S.jade), pelvis),
  ];
}

function collar(r: DressRig): BufferGeometry[] {
  const chest = r.bone('spine_03');
  const neck = r.bone('neck_01');
  const parts: BufferGeometry[] = [
    skinRigid(paint(ring([0, NECK_Y + 0.005, -0.01], [0, 1.7, -0.01], 0.083, 0.016), S.gold), chest),
    skinRigid(
      paintBy(ellipsoid([0.15, 0.05, 0.13], [0, NECK_Y - 0.03, -0.015], [0, 0, 0], 18, 8), (p) => (p.y < NECK_Y - 0.058 ? S.gold : S.azure)),
      chest,
    ),
    skinBy(
      paintBy(limb([0, NECK_Y - 0.02, -0.01], [0, NECK_Y + 0.07, -0.005], 0.07, 0.06, 12, 2), (p) => (p.y > NECK_Y + 0.02 ? S.robe : S.azure)),
      (p) => [[chest, 1 - ss(NECK_Y, NECK_Y + 0.06, p.y)], [neck, ss(NECK_Y, NECK_Y + 0.06, p.y)]],
    ),
  ];
  for (const side of [1, -1] as const) {
    const clav = r.bone(side > 0 ? 'clavicle_l' : 'clavicle_r');
    const upper = r.bone(side > 0 ? 'upperarm_l' : 'upperarm_r');
    const sh = r.joint(side > 0 ? 'upperarm_l' : 'upperarm_r');
    parts.push(
      skinBy(
        paintBy(ellipsoid([0.095, 0.072, 0.1], [sh[0] + side * 0.005, sh[1] + 0.035, sh[2] + 0.01], [0, 0, side * 0.32], 14, 9), (p) =>
          p.y < sh[1] + 0.0 ? S.gold : S.azure,
        ),
        (p) => [[clav, 1 - ss(sh[0] * side - 0.04, sh[0] * side + 0.06, p.x * side) * 0.7], [upper, ss(sh[0] * side - 0.04, sh[0] * side + 0.06, p.x * side) * 0.7]],
      ),
    );
  }
  return parts;
}

function sleeves(r: DressRig, hands: boolean): BufferGeometry[] {
  const parts: BufferGeometry[] = [];
  for (const side of [1, -1] as const) {
    const s = side > 0 ? 'l' : 'r';
    const el = r.joint(`lowerarm_${s}`);
    const wr = r.joint(`hand_${s}`);
    const fore = r.bone(`lowerarm_${s}`);
    const hand = r.bone(`hand_${s}`);
    const cuff: Vec3 = [wr[0] + side * 0.005, wr[1], wr[2]];
    const bell = limb([el[0] - side * 0.02, el[1], el[2]], cuff, 0.062, 0.115, 14, 2);
    parts.push(
      skinBy(
        paintBy(bell, (p) => (Math.abs(p.x) > Math.abs(cuff[0]) - 0.07 && Math.abs(p.x) < Math.abs(cuff[0]) - 0.025 ? S.azure : S.robe)),
        (p) => {
          const t = ss(Math.abs(wr[0]) - 0.12, Math.abs(wr[0]) + 0.03, Math.abs(p.x));
          return [[fore, 1 - t * 0.45], [hand, t * 0.45]];
        },
      ),
    );
    parts.push(skinRigid(paint(ring([cuff[0] - side * 0.004, cuff[1], cuff[2]], el, 0.112, 0.01), S.gold), fore));
    if (!hands) continue;
    parts.push(skinRigid(paint(ellipsoid([0.058, 0.044, 0.048], [wr[0] + side * 0.065, wr[1] - 0.004, wr[2] + 0.004], [0, 0, 0], 10, 8), S.skin), hand));
    parts.push(
      skinRigid(paint(ellipsoid([0.03, 0.02, 0.022], [wr[0] + side * 0.045, wr[1] - 0.012, wr[2] + 0.045], [0, 0, 0], 8, 6), S.skin), r.bone(`thumb_01_${s}`)),
    );
  }
  return parts;
}

const HEAD_TOP = 1.83;

function hair(r: DressRig, face: boolean): BufferGeometry[] {
  const head = r.bone('Head');
  const tail = r.bone('hair');
  const parts: BufferGeometry[] = [
    paint(ellipsoid([0.058, 0.056, 0.06], [0, HEAD_TOP + 0.04, -0.035], [0, 0, 0], 12, 8), S.hair),
    paint(ellipsoid([0.074, 0.036, 0.076], [0, HEAD_TOP + 0.056, -0.035], [0, 0, 0], 14, 6), S.gold),
    paint(ellipsoid([0.038, 0.05, 0.013], [0, HEAD_TOP + 0.09, 0.022], [-0.2, 0, 0], 8, 6), S.gold),
    paint(limb([0.125, HEAD_TOP + 0.065, -0.035], [-0.125, HEAD_TOP + 0.065, -0.035], 0.01, 0.008, 6, 2), S.jade),
  ];
  for (const side of face ? [1, -1] : []) {
    parts.push(paint(ellipsoid([0.026, 0.0065, 0.008], [side * 0.035, 1.718, 0.108], [0, 0, side * -0.2], 8, 4), S.hair));
    parts.push(paint(ellipsoid([0.012, 0.008, 0.006], [side * 0.033, 1.69, 0.108], [0, 0, 0], 8, 4), S.hair));
  }
  const rigid = parts.map((g) => skinRigid(g, head));
  const fall = tube(
    [
      [0, 1.78, -0.1],
      [0, 1.66, -0.135],
      [0, 1.5, -0.15],
      [0, 1.34, -0.14],
    ],
    0.058,
    0.02,
    8,
    9,
  );
  fall.scale(1, 1, 0.75);
  fall.translate(0, 0, -0.035);
  const ribbons = [1, -1].map((side) =>
    paint(
      tube(
        [
          [side * 0.035, HEAD_TOP + 0.05, -0.09],
          [side * 0.055, HEAD_TOP - 0.05, -0.16],
          [side * 0.065, 1.6, -0.19],
          [side * 0.07, 1.45, -0.2],
        ],
        0.015,
        0.007,
        5,
        7,
      ),
      S.azure,
    ),
  );
  const sway = (from: number, to: number) => (p: Vector3): Influences => [
    [head, 1 - ss(from, to, p.y)],
    [tail, ss(from, to, p.y)],
  ];
  return [
    ...rigid,
    skinBy(paint(fall, S.hair), sway(1.7, 1.5)),
    ...ribbons.map((g) => skinBy(g, sway(HEAD_TOP, 1.68))),
  ];
}

export const BACK_HILT: Vec3 = [-0.15, 1.57, -0.2];
export const BACK_DIR: Vec3 = [0.42, -0.9, -0.02];

function scabbard(r: DressRig): BufferGeometry[] {
  const chest = r.bone('spine_03');
  const d = new Vector3(...BACK_DIR).normalize();
  const along = (t: number): Vec3 => [BACK_HILT[0] + d.x * t, BACK_HILT[1] + d.y * t, BACK_HILT[2] + d.z * t];
  return [
    skinRigid(paint(limb(along(0.1), along(0.96), 0.037, 0.026, 8, 2), S.lacquer), chest),
    skinRigid(paint(limb(along(0.1), along(0.17), 0.041, 0.04, 8, 2), S.gold), chest),
    skinRigid(paint(limb(along(0.9), along(0.97), 0.03, 0.024, 8, 2), S.gold), chest),
  ];
}

export function swordPart(r: DressRig): BufferGeometry {
  const g = swordGeometry();
  const bone = r.bone('sword');
  const idx = g.getAttribute('skinIndex').array as Uint32Array;
  for (let i = 0; i < idx.length; i += 4) idx[i] = bone;
  const surf = g.getAttribute('surf').array as Float32Array;
  for (let i = 3; i < surf.length; i += 4) surf[i] = -1;
  return g;
}

export function weaponParts(r: DressRig): BufferGeometry[] {
  return [...scabbard(r), swordPart(r)];
}

export interface DressOptions {
  hands?: boolean;
  face?: boolean;
}

export function dressParts(r: DressRig, o: DressOptions = {}): BufferGeometry[] {
  return [skirt(r), ...sash(r), ...collar(r), ...sleeves(r, o.hands ?? true), ...hair(r, o.face ?? true), ...scabbard(r), swordPart(r)];
}
