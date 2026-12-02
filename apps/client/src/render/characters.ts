// Character visuals (placeholder procedural models until real assets exist).
// Owner: technical artist (render team).
// CONTRACT: `createCultivator` + `CharacterVisual` are consumed by main.ts and game/.
//
// The cultivator (修士): long robe, wide sleeves, hair bun with pin, long hair, 朱砂 sash, sword in a
// scabbard on the back. Readable as a silhouette at ~60 px tall. Six draw calls:
// robe (vertex-shader sway), upper body, two sleeves, sword, contact shadow.
// Flying (御劍): the sword leaps from the scabbard over the head and settles flat under the feet,
// growing as it goes; the pose changes to one hand in 劍指 at the chest, the other behind the back.
import {
  BufferGeometry,
  CircleGeometry,
  CylinderGeometry,
  DoubleSide,
  Group,
  LatheGeometry,
  Matrix4,
  Mesh,
  MeshBasicNodeMaterial,
  Quaternion,
  SphereGeometry,
  BoxGeometry,
  Vector2,
  Vector3,
} from 'three/webgpu';
import {
  clamp,
  float,
  length,
  max,
  positionLocal,
  pow,
  sin,
  smoothstep,
  time,
  uniform,
  uv,
  vec3,
  atan,
} from 'three/tsl';
import { applyTransparentMRT, colorUniform, createInkMaterial, noiseAt, type InkMaterial } from './materials';
import { mergeGeometries, paint, paintBy, place, tube } from './geometry';
import { inkColors } from './palette';

export interface CharacterAnimState {
  /** 0 = idle, 1 = full speed of the current movement mode. */
  speed01: number;
  /** True while in flight (御劍) mode; the model should show the flying sword under its feet. */
  flying: boolean;
}

export interface CharacterVisual {
  /** Root object. game/ sets its position (feet at origin) and rotation.y (facing). */
  readonly root: Group;
  update(dt: number, anim: CharacterAnimState): void;
  dispose(): void;
}

// Ink tones used on the figure (0 焦 … 1 paper).
const T = {
  robe: 0.76,
  hem: 0.26,
  inner: 0.95,
  skin: 0.93,
  hair: 0.04,
  sash: 0.6,
  scabbard: 0.18,
  blade: 0.5,
  grip: 0.12,
  guard: 0.3,
} as const;

const strip = (geo: BufferGeometry) => {
  geo.deleteAttribute('uv');
  return geo;
};

// ---------------------------------------------------------------------------------------------
// Geometry
// ---------------------------------------------------------------------------------------------

/** Robe skirt from waist to hem (+ sash tails). Local origin = feet. */
function robeGeometry(): BufferGeometry {
  const profile = [
    [0.305, 0.0],
    [0.315, 0.05],
    [0.29, 0.3],
    [0.25, 0.6],
    [0.2, 0.86],
    [0.165, 1.0],
    [0.158, 1.06],
  ].map(([r, y]) => new Vector2(r, y));
  const skirt = strip(new LatheGeometry(profile, 18));
  skirt.scale(1.05, 1, 0.88);
  paintBy(skirt, (p) => [p.y < 0.09 ? T.hem : T.robe, 0, 0]);
  // Sash tails hanging at the front-left.
  const tailA = strip(new BoxGeometry(0.05, 0.5, 0.012));
  place(tailA, [-0.06, 0.73, 0.175], [0.08, 0, 0.06]);
  paint(tailA, T.sash, 1);
  const tailB = strip(new BoxGeometry(0.045, 0.42, 0.012));
  place(tailB, [-0.115, 0.77, 0.165], [0.06, 0.2, 0.14]);
  paint(tailB, T.sash, 1);
  return mergeGeometries([skirt, tailA, tailB]);
}

/** Torso, collar, sash, head, hair, scabbard. Local origin = waist pivot (y = 1.0 in body space). */
function upperGeometry(): BufferGeometry {
  const parts: BufferGeometry[] = [];
  const torsoProfile = [
    [0.158, -0.04],
    [0.17, 0.1],
    [0.19, 0.28],
    [0.2, 0.4],
    [0.17, 0.46],
    [0.07, 0.5],
    [0.05, 0.52],
  ].map(([r, y]) => new Vector2(r, y));
  const torso = strip(new LatheGeometry(torsoProfile, 16));
  torso.scale(1.18, 1, 0.78);
  parts.push(paint(torso, T.robe));
  // Cross collar (交領): paper-white inner robe showing as a V.
  const colL = strip(new BoxGeometry(0.045, 0.34, 0.02));
  place(colL, [0.05, 0.33, 0.15], [-0.12, 0, -0.42]);
  parts.push(paint(colL, T.inner));
  const colR = strip(new BoxGeometry(0.045, 0.3, 0.02));
  place(colR, [-0.045, 0.35, 0.152], [-0.12, 0, 0.5]);
  parts.push(paint(colR, T.inner));
  // Sash (朱砂) with a knot.
  const sash = strip(new CylinderGeometry(0.172, 0.168, 0.1, 18, 1));
  sash.scale(1.08, 1, 0.9);
  parts.push(paint(place(sash, [0, 0.0, 0]), T.sash, 1));
  const knot = strip(new SphereGeometry(0.04, 8, 6));
  parts.push(paint(place(knot, [-0.07, 0.0, 0.16]), T.sash, 1));
  // Neck + head.
  const neck = strip(new CylinderGeometry(0.045, 0.05, 0.12, 8));
  parts.push(paint(place(neck, [0, 0.54, 0]), T.skin));
  const head = strip(new SphereGeometry(0.105, 14, 10));
  parts.push(paint(place(head, [0, 0.64, 0.01], [0, 0, 0], [0.92, 1.06, 0.98]), T.skin));
  // Hair: cap set back so the face shows, a high bun (髮髻), a white jade pin (簪).
  const cap = strip(new SphereGeometry(0.115, 14, 10));
  parts.push(paint(place(cap, [0, 0.682, -0.016], [-0.35, 0, 0], [0.98, 1.0, 1.02]), T.hair));
  const bun = strip(new SphereGeometry(0.058, 10, 8));
  parts.push(paint(place(bun, [0, 0.8, -0.03], [0, 0, 0], [1, 0.9, 1]), T.hair));
  const pin = strip(new CylinderGeometry(0.008, 0.008, 0.2, 5));
  parts.push(paint(place(pin, [0, 0.81, -0.03], [0, 0, Math.PI / 2 - 0.25]), T.inner));
  // Long hair falling down the back.
  const hair = tube(
    [new Vector3(0, 0.66, -0.075), new Vector3(0, 0.5, -0.135), new Vector3(0, 0.3, -0.16), new Vector3(0, 0.08, -0.17)],
    0.075,
    0.03,
    () => T.hair,
    () => 0,
    6,
    8,
  );
  hair.scale(1.15, 1, 0.55);
  hair.translate(0, 0, -0.065);
  parts.push(hair);
  // Scabbard across the back: mouth above the right shoulder, tip at the left hip.
  const scab = strip(new BoxGeometry(0.062, 0.86, 0.034));
  const mouth = new Vector3(0.17, 0.6, -0.205);
  const tip = new Vector3(-0.2, -0.17, -0.2);
  const mid = mouth.clone().add(tip).multiplyScalar(0.5);
  const ang = Math.atan2(mouth.x - tip.x, mouth.y - tip.y);
  parts.push(paint(place(scab, [mid.x, mid.y, mid.z], [0, 0, -ang]), T.scabbard));
  return mergeGeometries(parts);
}

/** Wide sleeve (大袖) hanging from the shoulder pivot (origin), with the hand inside the cuff. */
function sleeveGeometry(): BufferGeometry {
  const profile = [
    [0.06, 0.02],
    [0.085, -0.08],
    [0.13, -0.25],
    [0.175, -0.45],
    [0.19, -0.6],
    [0.17, -0.66],
  ].map(([r, y]) => new Vector2(r, y));
  const sleeve = strip(new LatheGeometry(profile, 14));
  sleeve.scale(0.85, 1, 0.62);
  paintBy(sleeve, (p) => [p.y < -0.6 ? T.hem : T.robe, 0, 0]);
  const hand = strip(new SphereGeometry(0.04, 8, 6));
  place(hand, [0, -0.6, 0.02], [0, 0, 0], [0.8, 1.2, 0.9]);
  paint(hand, T.skin);
  return mergeGeometries([sleeve, hand]);
}

/** Sword along +Y from the guard (origin): blade up, grip / pommel / tassel down. */
function swordGeometry(): BufferGeometry {
  const parts: BufferGeometry[] = [];
  const blade = strip(new BoxGeometry(0.05, 0.72, 0.012));
  parts.push(paint(place(blade, [0, 0.38, 0]), T.blade));
  const tipG = strip(new CylinderGeometry(0, 0.025, 0.08, 4));
  parts.push(paint(place(tipG, [0, 0.775, 0], [0, Math.PI / 4, 0], [1, 1, 0.37]), T.blade));
  const guard = strip(new BoxGeometry(0.13, 0.026, 0.04));
  parts.push(paint(guard, T.guard));
  const grip = strip(new CylinderGeometry(0.016, 0.018, 0.18, 6));
  parts.push(paint(place(grip, [0, -0.1, 0]), T.grip));
  const pommel = strip(new SphereGeometry(0.026, 8, 6));
  parts.push(paint(place(pommel, [0, -0.2, 0]), T.guard));
  const tassel = strip(new BoxGeometry(0.018, 0.09, 0.01));
  parts.push(paint(place(tassel, [0.025, -0.25, 0], [0, 0, 0.5]), T.sash, 1));
  return mergeGeometries(parts);
}

// ---------------------------------------------------------------------------------------------

const ease = (t: number) => t * t * (3 - 2 * t);
const damp = (current: number, target: number, rate: number, dt: number) =>
  current + (target - current) * (1 - Math.exp(-rate * dt));

/** Procedural placeholder cultivator. Feet at the origin, facing +Z. */
export function createCultivator(): CharacterVisual {
  const root = new Group();
  root.name = 'cultivator';

  // Robe sway uniforms (local space: +Z forward).
  const swayBack = uniform(0); // trailing (metres at the hem)
  const swaySide = uniform(0); // step sway
  const flutter = uniform(0); // high-frequency hem flutter (flight)
  const w = pow(clamp(float(1.02).sub(positionLocal.y), 0, 1), float(1.4));
  const angle = atan(positionLocal.x, positionLocal.z);
  const flutterWave = sin(time.mul(13).add(angle.mul(3))).mul(flutter).mul(w).mul(w).mul(0.05);
  const robeOffset = vec3(
    swaySide.mul(w).add(sin(angle).mul(flutterWave)),
    max(float(0), swayBack.mul(w).mul(0.35)),
    swayBack.negate().mul(w).add(sin(time.mul(1.7)).mul(0.008).mul(w)).add(float(0).add(flutterWave)),
  );

  const common = {
    vertexInk: true,
    shade: 0.4,
    brush: 0.02,
    brushScale: 3,
    rim: 0.42,
    softness: 0.12,
    pigment: 'cinnabar' as const,
    outline: 1.8,
  };
  const robeMat = createInkMaterial({ ...common, name: 'ink-robe', positionNode: positionLocal.add(robeOffset) });
  const bodyMat = createInkMaterial({ ...common, name: 'ink-body' });
  const sleeveMat = createInkMaterial({ ...common, name: 'ink-sleeve', side: DoubleSide });
  const swordMat = createInkMaterial({ ...common, name: 'ink-sword', shade: 0.3, rim: 0.5 });
  const materials: InkMaterial[] = [robeMat, bodyMat, sleeveMat, swordMat];

  // Hierarchy: root > body (lean pivot at feet) > robe, torso (waist pivot) > sleeves.
  const body = new Group();
  root.add(body);
  const robe = new Mesh(robeGeometry(), robeMat);
  body.add(robe);
  const torso = new Group();
  torso.position.y = 1.0;
  body.add(torso);
  const upper = new Mesh(upperGeometry(), bodyMat);
  torso.add(upper);
  const sleeveGeo = sleeveGeometry();
  const sleeveL = new Group();
  sleeveL.position.set(0.215, 0.42, 0);
  torso.add(sleeveL);
  sleeveL.add(new Mesh(sleeveGeo, sleeveMat));
  const sleeveR = new Group();
  sleeveR.position.set(-0.215, 0.42, 0);
  torso.add(sleeveR);
  sleeveR.add(new Mesh(sleeveGeo, sleeveMat));
  // (+X is the character's left when facing +Z.)

  const sword = new Mesh(swordGeometry(), swordMat);
  root.add(sword);

  // Contact shadow: a soft ink blot on the ground (stays at y = 0 while flying, fades with height).
  const shadowAlpha = uniform(0.55);
  const shadowMat = new MeshBasicNodeMaterial();
  shadowMat.transparent = true;
  shadowMat.depthWrite = false;
  shadowMat.name = 'ink-shadow';
  const suv = uv().sub(0.5).mul(2);
  const sn = noiseAt(uv().mul(2.2), 'g');
  shadowMat.colorNode = colorUniform(inkColors[1]!);
  shadowMat.opacityNode = smoothstep(1.0, 0.35, length(suv).add(sn.sub(0.5).mul(0.35))).mul(shadowAlpha);
  applyTransparentMRT(shadowMat);
  const shadow = new Mesh(new CircleGeometry(0.62, 24), shadowMat);
  shadow.rotation.x = -Math.PI / 2;
  shadow.renderOrder = 5;
  root.add(shadow);

  // --- Sword sockets ------------------------------------------------------------------------
  // Back socket in torso space: guard at the scabbard mouth, blade pointing down the scabbard.
  const backPos = new Vector3(0.17, 0.6, -0.205);
  const backDir = new Vector3(-0.37, -0.77, 0.005).normalize();
  const backQuat = new Quaternion().setFromUnitVectors(new Vector3(0, 1, 0), backDir);
  // Under-foot socket in root space: flat, pointing forward (+Z).
  const footQuat = new Quaternion().setFromAxisAngle(new Vector3(1, 0, 0), Math.PI / 2);
  const footScale = 2.3;

  // --- Animation state ----------------------------------------------------------------------
  let t = 0;
  let stepPhase = 0;
  let speed = 0;
  let flight = 0; // 0 = sheathed / on foot … 1 = riding the sword
  let flightTarget = 0;
  let lean = 0;
  const tmpM = new Matrix4();
  const tmpV = new Vector3();
  const tmpQ = new Quaternion();
  const spinQ = new Quaternion();
  const backWorldPos = new Vector3();
  const backWorldQuat = new Quaternion();
  const footPos = new Vector3();
  const mid = new Vector3();
  const yAxis = new Vector3(0, 1, 0);

  const update = (dt: number, anim: CharacterAnimState) => {
    t += dt;
    speed = damp(speed, Math.min(1, Math.max(0, anim.speed01)), 10, dt);
    flightTarget = anim.flying ? 1 : 0;
    // Take-off is snappy (the sword is summoned), landing a little softer.
    const rate = anim.flying ? 1 / 0.42 : 1 / 0.55;
    flight = flightTarget > flight ? Math.min(1, flight + dt * rate) : Math.max(0, flight - dt * rate);
    const f = ease(flight);
    const riding = ease(Math.min(1, Math.max(0, (flight - 0.55) / 0.45)));

    // Body: breathing bob, walk bob, forward lean.
    const groundSpeed = speed * (1 - riding);
    stepPhase += dt * (2.2 + 4.2 * groundSpeed) * Math.PI;
    const breathe = Math.sin(t * 2.1);
    const walkBob = Math.abs(Math.sin(stepPhase)) * 0.035 * groundSpeed;
    const hover = riding * (0.05 + Math.sin(t * 2.4) * 0.03);
    body.position.y = breathe * 0.006 + walkBob + hover;
    lean = damp(lean, groundSpeed * 0.14 + riding * (0.06 + speed * 0.16), 8, dt);
    body.rotation.x = lean;
    torso.scale.set(1 + breathe * 0.008, 1 + breathe * 0.01, 1 + breathe * 0.008);
    torso.rotation.y = Math.sin(stepPhase) * 0.06 * groundSpeed;
    torso.rotation.z = riding * -0.04;

    // Robe: trails behind with speed, sways with steps, flutters in flight.
    swayBack.value = damp(swayBack.value, groundSpeed * 0.12 + riding * (0.1 + speed * 0.22), 6, dt);
    swaySide.value = Math.sin(stepPhase) * 0.035 * groundSpeed + Math.sin(t * 1.3) * 0.006;
    flutter.value = damp(flutter.value, riding * (0.35 + speed * 0.9), 5, dt);

    // Sleeves: walk swing → flight pose (right hand 劍指 at the chest, left hand behind the back).
    const swing = Math.sin(stepPhase) * 0.38 * groundSpeed;
    const idleSway = Math.sin(t * 1.4) * 0.03;
    const flap = Math.sin(t * 11) * 0.05 * riding * (0.4 + speed);
    // (+Z rotation swings a hanging sleeve toward +X: outward for the left, inward for the right.)
    // Left: swung back and in so the hand rests at the small of the back (cuff trails in the wind).
    sleeveL.rotation.set(
      (-swing + idleSway) * (1 - f) + f * (0.42 + speed * 0.15) + flap,
      f * 0.2,
      0.1 * (1 - f) + f * -0.42,
    );
    sleeveR.rotation.set(
      (swing + idleSway) * (1 - f) + f * -0.95 + flap * 0.5,
      f * -0.2,
      -0.1 * (1 - f) + f * 0.62,
    );

    // Sword: back socket (follows the torso) → arc over the head → flat under the feet.
    body.updateMatrix();
    torso.updateMatrix();
    tmpM.multiplyMatrices(body.matrix, torso.matrix);
    backWorldPos.copy(backPos).applyMatrix4(tmpM);
    tmpQ.setFromRotationMatrix(tmpM);
    backWorldQuat.copy(tmpQ).multiply(backQuat);
    footPos.set(0, body.position.y * riding - 0.02, -0.42 * footScale * 0.6);
    if (flight <= 0) {
      sword.position.copy(backWorldPos);
      sword.quaternion.copy(backWorldQuat);
      sword.scale.setScalar(1);
    } else if (flight >= 1) {
      sword.position.copy(footPos);
      sword.quaternion.copy(footQuat);
      sword.scale.setScalar(footScale);
    } else {
      // Quadratic Bézier through a point above the head; whirl once around Y on the way.
      mid.set(0, 2.5, -0.2);
      const u = f;
      tmpV.copy(backWorldPos).multiplyScalar((1 - u) * (1 - u));
      tmpV.addScaledVector(mid, 2 * u * (1 - u));
      tmpV.addScaledVector(footPos, u * u);
      sword.position.copy(tmpV);
      sword.quaternion.slerpQuaternions(backWorldQuat, footQuat, u);
      spinQ.setFromAxisAngle(yAxis, Math.PI * 2 * u);
      sword.quaternion.premultiply(spinQ);
      sword.scale.setScalar(1 + (footScale - 1) * u);
    }

    // Contact shadow stays on the ground, shrinking and fading with altitude.
    const altitude = Math.max(0, root.position.y);
    shadow.position.y = -altitude + 0.03;
    const s = 1 / (1 + altitude * 0.08);
    shadow.scale.setScalar(s * (1 + riding * 0.35));
    shadowAlpha.value = 0.55 * s;
  };
  update(0, { speed01: 0, flying: false });

  return {
    root,
    update,
    dispose: () => {
      robe.geometry.dispose();
      upper.geometry.dispose();
      sleeveGeo.dispose();
      sword.geometry.dispose();
      shadow.geometry.dispose();
      for (const m of materials) m.dispose();
      shadowMat.dispose();
    },
  };
}
