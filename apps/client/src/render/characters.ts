// Character visuals. Owner: technical artist #2 (creatures). See docs/tech/creatures.md §5.
// CONTRACT: `createCultivator` + `CharacterVisual` + `CharacterAnimState` are consumed by main.ts and game/.
import {
  Group,
  Matrix4,
  Mesh,
  Quaternion,
  Vector3,
  Vector4,
  type Bone,
  type BufferGeometry,
  type MeshBasicNodeMaterial,
  type MeshStandardNodeMaterial,
  type Object3D,
} from 'three/webgpu';
import type { SkillId } from '@xianmi/shared';
import { renderState } from './context';
import {
  B,
  BACK_SOCKET,
  BLADE,
  CULTIVATOR_BONES,
  HAND_SOCKET,
  createCultivatorMaterial,
  cultivatorBodyGeometry,
  swordGeometry,
} from './character-model';
import {
  FX_KEY,
  GLOW_KEY,
  RUNE_ANGLE_KEY,
  RUNE_SCALE_KEY,
  createFxGeometry,
  createFxMaterial,
  type CreatureFxOptions,
} from './character-material';
import {
  copyPose,
  createPose,
  entryBlendTime,
  isCombatAction,
  locomotionPose,
  mixPose,
  reactionPose,
  skillPose,
  skillStroke,
  type LocomotionInput,
  type StrokeSample,
} from './character-pose';
import { Rig, RuneOrbit, Sphere, clamp01, damp, instanceSeed, newAnim, readAnim, smooth } from './character-rig';
import { createSwordTrail } from './character-trail';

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

const FX: CreatureFxOptions = {
  name: 'creature-cultivator-fx',
  shadowRadius: 0.5,
  shadowAlpha: 0.32,
  runeOrbit: 0.42,
  runeHeight: 2.1,
  runeSize: 0.12,
};

interface Assets {
  body: BufferGeometry;
  sword: BufferGeometry;
  material: MeshStandardNodeMaterial;
  fx: BufferGeometry;
  fxMat: MeshBasicNodeMaterial;
}

let assets: Assets | null = null;

function getAssets(): Assets {
  assets ??= {
    body: cultivatorBodyGeometry(),
    sword: swordGeometry(),
    material: createCultivatorMaterial(),
    fx: createFxGeometry(FX),
    fxMat: createFxMaterial(FX),
  };
  return assets;
}

/** Free the shared cultivator assets. Only call once every cultivator visual has been disposed. */
export function disposeCharacterAssets(): void {
  if (!assets) return;
  assets.body.dispose();
  assets.sword.dispose();
  assets.material.dispose();
  assets.fx.dispose();
  assets.fxMat.dispose();
  assets = null;
}

const SHEATHE_AFTER = 8;
const DRAW_TIME = 0.12;
const RIDE_SCALE = 1.7;
const ease = (x: number) => {
  const t = clamp01(x);
  return t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2;
};

const X = new Vector3(1, 0, 0);
const Y = new Vector3(0, 1, 0);

export function createCultivator(): CharacterVisual {
  const a = getAssets();
  const seed = instanceSeed();
  const root = new Group();
  root.name = 'cultivator';

  const rig = new Rig(a.body, a.material, CULTIVATOR_BONES, new Sphere(new Vector3(0, 1.0, 0), 1.6));
  const bodyFx = new Vector4(0, 0, 0, seed);
  const bodyGlow = new Vector4(1, 1, 0, 0);
  rig.mesh.userData[FX_KEY] = bodyFx;
  rig.mesh.userData[GLOW_KEY] = bodyGlow;
  root.add(rig.mesh);

  const sword = new Mesh(a.sword, a.material);
  sword.name = 'sword';
  sword.castShadow = true;
  sword.matrixAutoUpdate = false;
  const swordFx = new Vector4(0, 0, 0, seed);
  const swordGlow = new Vector4(0, 1, 0, 0);
  sword.userData[FX_KEY] = swordFx;
  sword.userData[GLOW_KEY] = swordGlow;
  root.add(sword);

  const runes = new RuneOrbit(seed * Math.PI * 2, 2.2);
  const fx = new Mesh(a.fx, a.fxMat);
  fx.userData[RUNE_SCALE_KEY] = runes.scales;
  fx.userData[RUNE_ANGLE_KEY] = runes.angles;
  fx.renderOrder = 5;
  root.add(fx);

  const trail = createSwordTrail(renderState.tier);
  root.add(trail.mesh);

  const anim = newAnim();
  const loco = createPose();
  const target = createPose();
  const current = createPose();
  const entry = createPose();
  const stroke: StrokeSample = { pressure: 0, thunder: false };
  const input: LocomotionInput = { time: 0, stepPhase: 0, speed: 0, groundSpeed: 0, flight: 0, riding: 0, drawn: 0, hp01: 1 };

  let clock = seed * 10;
  let stepPhase = 0;
  let speed = 0;
  let flight = 0;
  let drawn = 0;
  let sinceCombat = SHEATHE_AFTER;
  let variant = 1;
  let blendTime = 0;
  let glow = 0;
  let prevAction = anim.action;
  let prevSkill: SkillId | undefined;
  let prevTime = 0;

  const chain = new Matrix4();
  const handM = new Matrix4();
  const backM = new Matrix4();
  const tmpM = new Matrix4();
  const rootWorld = new Matrix4();
  const q = new Quaternion();
  const qa = new Quaternion();
  const qb = new Quaternion();
  const pa = new Vector3();
  const pb = new Vector3();
  const mid = new Vector3();
  const pos = new Vector3();
  const scl = new Vector3(1, 1, 1);
  const one = new Vector3(1, 1, 1);
  const bladeBase = new Vector3();
  const bladeTip = new Vector3();
  const pivot = new Vector3();
  const backPos = new Vector3(...BACK_SOCKET.at);
  const backQuat = new Quaternion().setFromUnitVectors(Y, new Vector3(...BACK_SOCKET.dir).normalize());
  const handPos = new Vector3(...HAND_SOCKET);
  const rideQuat = new Quaternion().setFromAxisAngle(X, Math.PI / 2);

  const modelMatrix = (bone: Bone, out: Matrix4) => {
    out.identity();
    let o: Object3D | null = bone;
    while (o && o !== root) {
      o.updateMatrix();
      out.premultiply(o.matrix);
      o = o.parent;
    }
    return out;
  };

  const applyPose = () => {
    const p = current;
    rig.clear();
    rig.move(B.BODY, 0, p.lift, p.slide);
    rig.rot(B.BODY, p.lean, p.turn, p.tilt);
    rig.rot(B.SPINE, p.bend * 0.5, p.twist * 0.45, p.sway * 0.5);
    rig.rot(B.CHEST, p.bend * 0.5, p.twist * 0.55, p.sway * 0.5);
    rig.rot(B.HEAD, -(p.bend + p.lean) * 0.35, -p.twist * 0.45, -p.sway * 0.4);
    rig.rot(B.ARM_L, p.armLX, p.armLY, p.armLZ);
    rig.rot(B.ARM_R, p.armRX, p.armRY, p.armRZ);
    rig.rot(B.FORE_L, -0.14);
    rig.rot(B.FORE_R, -0.1);

    const gs = input.groundSpeed;
    const swing = Math.sin(stepPhase) * 0.55 * gs;
    const lift = Math.cos(stepPhase) * 0.75 * gs;
    const kneel = anim.action === 'dead' ? clamp01(-p.lift / 0.36) : 0;
    const crouch = (1 - kneel) * clamp01(-p.lift / 0.18);
    const lunge = anim.action === 'cast' || anim.action === 'dodge' ? clamp01(p.lean / 0.45) : 0;
    const ride = input.riding;
    rig.rot(B.THIGH_L, -swing - 0.55 * crouch - 0.15 * kneel - 0.45 * lunge - 0.22 * ride);
    rig.rot(B.SHIN_L, Math.max(0, -lift) + 1.05 * crouch + 1.5 * kneel + 0.25 * lunge + 0.25 * ride);
    rig.rot(B.THIGH_R, swing - 0.55 * crouch - 0.15 * kneel + 0.4 * lunge + 0.12 * ride);
    rig.rot(B.SHIN_R, Math.max(0, lift) + 1.05 * crouch + 1.5 * kneel + 0.35 * lunge + 0.25 * ride);

    const wave = Math.sin(clock * 13 + seed * 5) * 0.12 * p.flutter;
    rig.rot(B.ROBE_B, p.robeBack * 1.6 + wave, 0, p.robeSide * 2);
    rig.rot(B.ROBE_F, -p.robeBack * 0.35 + wave * 0.4, 0, p.robeSide * 2);
    rig.rot(B.HAIR, p.robeBack * 1.2 + 0.05 * Math.sin(clock * 1.7) + Math.sin(clock * 11 + 1) * 0.15 * p.flutter);
    rig.apply(0, Infinity);
  };

  const placeSword = () => {
    modelMatrix(rig.bones[B.CHEST]!, chain);
    backM.compose(backPos, backQuat, one).premultiply(chain);
    modelMatrix(rig.bones[B.HAND_R]!, chain);
    q.setFromAxisAngle(Y, current.wristRoll).multiply(qa.setFromAxisAngle(X, current.wristPitch));
    handM.compose(handPos, q, one).premultiply(chain);

    const d = smooth(drawn);
    backM.decompose(pa, qa, scl);
    handM.decompose(pb, qb, scl);
    if (d <= 0) {
      pos.copy(pa);
      q.copy(qa);
    } else if (d >= 1) {
      pos.copy(pb);
      q.copy(qb);
    } else {
      mid.lerpVectors(pa, pb, 0.5).y += 0.3;
      pos.copy(pa).multiplyScalar((1 - d) ** 2).addScaledVector(mid, 2 * d * (1 - d)).addScaledVector(pb, d * d);
      q.slerpQuaternions(qa, qb, d);
    }
    let s = 1;
    const f = ease(flight);
    if (f > 0) {
      pb.set(0, current.lift - 0.03, -0.42 * RIDE_SCALE);
      mid.set(0, 2.4, -0.3);
      pa.copy(pos);
      pos.copy(pa).multiplyScalar((1 - f) ** 2).addScaledVector(mid, 2 * f * (1 - f)).addScaledVector(pb, f * f);
      qa.copy(q);
      q.slerpQuaternions(qa, rideQuat, f).premultiply(qb.setFromAxisAngle(Y, Math.PI * 2 * f * (1 - f) * 2));
      s = 1 + (RIDE_SCALE - 1) * f;
    }
    sword.matrix.compose(pos, q, scl.setScalar(s));
    sword.matrixWorldNeedsUpdate = true;
  };

  const update = (dt: number, state: CharacterAnimState) => {
    const s = readAnim(state, anim);
    const t = s.actionTime;
    clock += dt;
    speed = damp(speed, s.speed01, 10, dt);
    const rate = state.flying ? 1 / 0.42 : 1 / 0.55;
    flight = state.flying ? Math.min(1, flight + dt * rate) : Math.max(0, flight - dt * rate);
    const f = ease(flight);
    const riding = ease((flight - 0.55) / 0.45);
    const groundSpeed = speed * (1 - riding);
    stepPhase += dt * (2.2 + 4.2 * groundSpeed) * Math.PI;

    const combat = isCombatAction(s.action);
    sinceCombat = combat ? 0 : sinceCombat + dt;
    const wantDrawn = flight <= 0 && (combat || sinceCombat < SHEATHE_AFTER);
    drawn = wantDrawn ? Math.min(1, drawn + dt / DRAW_TIME) : Math.max(0, drawn - dt / 0.3);

    const changed = s.action !== prevAction || s.skillId !== prevSkill || t + 1e-4 < prevTime;
    if (changed) {
      copyPose(entry, current);
      blendTime = entryBlendTime(s.action, prevAction);
      if (s.action === 'hitstun') variant = -variant;
      trail.lift();
    }
    prevAction = s.action;
    prevSkill = s.skillId;
    prevTime = t;

    input.time = clock;
    input.stepPhase = stepPhase;
    input.speed = speed;
    input.groundSpeed = groundSpeed;
    input.flight = f;
    input.riding = riding;
    input.drawn = smooth(drawn);
    input.hp01 = s.hp01;
    locomotionPose(loco, input);

    const skill: SkillId | undefined = s.action === 'dodge' ? 'move.dodge' : s.skillId;
    if (s.action === 'cast' || s.action === 'dodge') skillPose(target, skill, t, entry, loco);
    else if (combat) reactionPose(target, s.action, t, loco, variant);
    else copyPose(target, loco);
    if (blendTime > 0 && t < blendTime) mixPose(target, entry, target, smooth(t / blendTime));
    copyPose(current, target);

    applyPose();
    placeSword();

    stroke.pressure = 0;
    stroke.thunder = false;
    if (s.action === 'cast' || s.action === 'dodge') skillStroke(skill, t, stroke);
    const thunderSkill = s.action === 'cast' && !!s.skillId?.startsWith('thunder');
    const glowTarget = thunderSkill ? 1.2 + 2.6 * Math.min(1, t / 0.3) : Math.max(stroke.pressure * 1.2, f * 0.7, drawn * 0.35);
    glow = damp(glow, glowTarget, 16, dt);

    if (stroke.pressure > 0.02 && drawn > 0.6) {
      root.updateMatrix();
      rootWorld.multiplyMatrices(root.parent ? root.parent.matrixWorld : tmpM.identity(), root.matrix);
      tmpM.multiplyMatrices(rootWorld, sword.matrix);
      bladeBase.set(0, BLADE.base, 0).applyMatrix4(tmpM);
      bladeTip.set(0, BLADE.tip, 0).applyMatrix4(tmpM);
      pivot.setFromMatrixPosition(modelMatrix(rig.bones[B.CHEST]!, chain)).applyMatrix4(rootWorld);
      trail.stroke(bladeBase, bladeTip, pivot, stroke.pressure, stroke.thunder);
    } else trail.lift();
    trail.update(dt);

    bodyFx.set(s.hitFlash, 0, 0, seed);
    bodyGlow.set(1, 1, 0, 0);
    swordFx.set(s.hitFlash, 0, 0, seed);
    swordGlow.set(glow, 1, 0, 0);
    const altitude = Math.max(0, root.position.y);
    runes.scales.w = clamp01(1 - altitude * 2.5) * (1 - f * 0.5);
    runes.update(dt, s.action === 'dead' ? 0 : s.thunderMarks);
  };

  update(0, { speed01: 0, flying: false });

  return {
    root,
    update,
    dispose: () => {
      rig.dispose();
      sword.removeFromParent();
      fx.removeFromParent();
      trail.mesh.removeFromParent();
      trail.dispose();
    },
  };
}
