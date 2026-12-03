// Skinned cultivator: Quaternius rig + clips driven by CombatAnimState, sword as an extra skinned bone.
// Owner: technical artist #2 (creatures). See docs/tech/creatures.md §5.
import {
  AnimationMixer,
  Group,
  Matrix4,
  Mesh,
  Quaternion,
  SkinnedMesh,
  Sphere,
  Vector3,
  Vector4,
  type AnimationAction,
  type Bone,
  type Object3D,
} from 'three/webgpu';
import { clone as cloneRig } from 'three/addons/utils/SkeletonUtils.js';
import { COMBAT, MOVEMENT, getSkill, type ActionState, type SkillId } from '@xianmi/shared';
import type { CharacterAnimState, CharacterVisual } from './characters';
import { renderState } from './context';
import { FX_KEY, GLOW_KEY, RUNE_ANGLE_KEY, RUNE_SCALE_KEY } from './character-material';
import { BLADE } from './character-model';
import { RuneOrbit, clamp01, damp, instanceSeed, newAnim, readAnim, smooth } from './character-rig';
import { createSwordTrail } from './character-trail';
import { BACK_DIR } from './character-skinned-dress';
import { BODY_NAME, type ClipName, type CultivatorTemplate } from './character-skinned-assets';
import { HeroLod } from './character-lod';
import { HEAD_KEY } from './toon-material';
import { SpringChain } from './toon-spring';

const TICK = 1 / COMBAT.tickRate;

interface Sample {
  clip: ClipName;
  time: number;
  weight: number;
}

type Sampler = (t: number, out: Sample[]) => void;

interface Segment {
  clip: ClipName;
  keys: readonly (readonly [action: number, clip: number])[];
  rate?: number;
}

interface SkillSpec {
  segments: Segment[];
  stroke: readonly [from: number, to: number] | null;
  thunder: boolean;
}

const at = (id: SkillId) => {
  const s = getSkill(id);
  return {
    a: (s?.activeFromTick ?? 4) * TICK,
    r: (s?.recoveryFromTick ?? 6) * TICK,
    e: (s?.durationTicks ?? 16) * TICK,
  };
};

function buildSpecs(): Map<SkillId, SkillSpec> {
  const m = new Map<SkillId, SkillSpec>();
  const b1 = at('sword.basic1');
  m.set('sword.basic1', {
    segments: [
      { clip: 'Sword_Regular_A', keys: [[0, 0.02], [b1.a, 0.25], [b1.r, 0.31], [b1.r + 0.09, 0.433]] },
      { clip: 'Sword_Regular_A_Rec', keys: [[b1.r + 0.09, 0]], rate: 1.6 },
    ],
    stroke: [b1.a - 0.06, b1.r + 0.05],
    thunder: false,
  });
  const b2 = at('sword.basic2');
  m.set('sword.basic2', {
    segments: [
      { clip: 'Sword_Regular_B', keys: [[0, 0.03], [b2.a, 0.267], [b2.r, 0.33], [b2.r + 0.12, 0.533]] },
      { clip: 'Sword_Regular_B_Rec', keys: [[b2.r + 0.12, 0]], rate: 1.6 },
    ],
    stroke: [b2.a - 0.06, b2.r + 0.05],
    thunder: false,
  });
  const b3 = at('sword.basic3');
  m.set('sword.basic3', {
    segments: [{ clip: 'Sword_Regular_C', keys: [[0, 0.22], [b3.a, 0.65], [b3.r, 0.76], [b3.e, 1.75]] }],
    stroke: [b3.a - 0.07, b3.r + 0.06],
    thunder: false,
  });
  const ds = at('thunder.dashSlash');
  m.set('thunder.dashSlash', {
    segments: [{ clip: 'Sword_Dash_RM', keys: [[0, 0.02], [ds.a, 0.17], [ds.r, 0.36], [ds.r + 0.12, 0.62], [ds.e, 1.25]] }],
    stroke: [ds.a, ds.r + 0.06],
    thunder: true,
  });
  const hc = at('thunder.heavenCall');
  m.set('thunder.heavenCall', {
    segments: [
      { clip: 'Spell_Simple_Enter', keys: [[0, 0], [hc.a - 0.04, 0.533]] },
      { clip: 'Spell_Simple_Shoot', keys: [[hc.a - 0.04, 0], [hc.r + 0.25, 0.5]] },
      { clip: 'Spell_Simple_Exit', keys: [[hc.r + 0.3, 0]], rate: 1.1 },
    ],
    stroke: null,
    thunder: true,
  });
  const dg = at('move.dodge');
  m.set('move.dodge', {
    segments: [{ clip: 'Roll', keys: [[0, 0.12], [dg.e, 1.08]], rate: 1.6 }],
    stroke: null,
    thunder: false,
  });
  return m;
}

const SPECS = buildSpecs();

function clipTime(seg: Segment, t: number): number {
  const k = seg.keys;
  if (t <= k[0]![0]) return k[0]![1];
  for (let i = 1; i < k.length; i++) {
    const [t1, c1] = k[i]!;
    if (t <= t1) {
      const [t0, c0] = k[i - 1]!;
      return c0 + ((c1 - c0) * (t - t0)) / Math.max(1e-4, t1 - t0);
    }
  }
  const [tl, cl] = k[k.length - 1]!;
  const prev = k.length > 1 ? k[k.length - 2]! : null;
  const rate = seg.rate ?? (prev ? (cl - prev[1]) / Math.max(1e-4, tl - prev[0]) : 1);
  return cl + (t - tl) * rate;
}

const SEG_FADE = 0.07;

function skillSampler(spec: SkillSpec): Sampler {
  return (t, out) => {
    const segs = spec.segments;
    let i = 0;
    while (i + 1 < segs.length && t >= segs[i + 1]!.keys[0]![0]) i++;
    const cur = segs[i]!;
    const start = cur.keys[0]![0];
    const w = i > 0 ? clamp01((t - start) / SEG_FADE) : 1;
    out.push({ clip: cur.clip, time: clipTime(cur, t), weight: w });
    if (w < 1) out.push({ clip: segs[i - 1]!.clip, time: clipTime(segs[i - 1]!, t), weight: 1 - w });
  };
}

const once = (clip: ClipName, rate = 1, from = 0): Sampler => (t, out) => {
  out.push({ clip, time: from + t * rate, weight: 1 });
};

const loop = (clip: ClipName, duration: number, rate = 1): Sampler => (t, out) => {
  out.push({ clip, time: (t * rate) % duration, weight: 1 });
};

interface Slot {
  key: string;
  sampler: Sampler;
  t: number;
  live: boolean;
  w: number;
  fade: number;
}

const WALK_SPEED = 0.97;
const JOG_SPEED = 5.9;
const JOG_PHASE = -0.05;
const SHEATHE_AFTER = 8;
const DRAW_TIME = 0.14;
const RIDE_SCALE = 1.7;
const ease = (x: number) => {
  const t = clamp01(x);
  return t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2;
};

const X = new Vector3(1, 0, 0);
const Y = new Vector3(0, 1, 0);

export const SWORD_GRIP = new Matrix4().compose(
  new Vector3(-0.005, 0.085, 0),
  new Quaternion().setFromAxisAngle(X, Math.PI / 2).multiply(new Quaternion().setFromAxisAngle(Y, Math.PI / 2)),
  new Vector3(1, 1, 1),
);

export function createSkinnedCultivator(tpl: CultivatorTemplate, grip: Matrix4 = SWORD_GRIP): CharacterVisual {
  const seed = instanceSeed();
  const root = new Group();
  root.name = 'cultivator-skinned';
  const rig = cloneRig(tpl.root) as Group;
  root.add(rig);

  const mesh = rig.getObjectByName(BODY_NAME) as SkinnedMesh;
  const far = tpl.lods.map((g) => {
    const m = new SkinnedMesh(g, mesh.material);
    m.name = `${BODY_NAME}-lod`;
    m.bind(mesh.skeleton, mesh.bindMatrix);
    return m;
  });
  const outline = tpl.outline && renderState.tier !== 'low' ? new SkinnedMesh(tpl.outline.geometry, tpl.outline.material) : null;
  if (outline) {
    outline.name = `${BODY_NAME}-outline`;
    outline.bind(mesh.skeleton, mesh.bindMatrix);
    outline.userData.castShadow = false;
  }
  const bodyFx = new Vector4(0, 0, 0, seed);
  const bodyGlow = new Vector4(1, 1, 0, 0);
  const headLook = new Vector4(0, 1, 1, 0);
  for (const m of [mesh, ...far, ...(outline ? [outline] : [])]) {
    m.boundingSphere = new Sphere(new Vector3(0, 1, 0), 2.3);
    m.castShadow = m !== outline;
    m.receiveShadow = m !== outline;
    m.userData[FX_KEY] = bodyFx;
    m.userData[GLOW_KEY] = bodyGlow;
    m.userData[HEAD_KEY] = headLook;
  }
  const near = outline ? new Group().add(mesh, outline) : mesh;
  const lod = far[0] ? new HeroLod(near, far[0]) : null;
  if (lod) rig.add(lod);
  else if (outline) rig.add(outline);

  const bone = (name: string) => {
    const b = rig.getObjectByName(name);
    if (!b) throw new Error(`cultivator rig: no bone ${name}`);
    return b as Bone;
  };
  const sword = bone('sword');
  sword.matrixAutoUpdate = false;
  const handR = bone('hand_r');
  const chest = bone('spine_03');
  const spine1 = bone('spine_01');
  const robeF = bone('robe_f');
  const robeB = bone('robe_b');
  const hairB = bone('hair');
  const headB = bone('Head');
  const tresses = ['hair_1', 'hair_2', 'hair_3'].map((n) => rig.getObjectByName(n) as Bone | undefined);
  const ponytail = tresses.every(Boolean) ? new SpringChain(tresses as Bone[]) : null;
  const pelvis = bone('pelvis');
  const skirts = (['l', 'r'] as const).map((side) => ({ thigh: bone(`thigh_${side}`), knee: bone(`calf_${side}`), skirt: bone(`skirt_${side}`) }));
  const rest = new Map<Object3D, Quaternion>(
    [robeF, robeB, hairB, spine1, ...skirts.flatMap((s) => [s.thigh, s.skirt])].map((b) => [b, b.quaternion.clone()]),
  );

  const runes = new RuneOrbit(seed * Math.PI * 2, 2.2);
  const fx = new Mesh(tpl.fx, tpl.fxMat);
  fx.userData[RUNE_SCALE_KEY] = runes.scales;
  fx.userData[RUNE_ANGLE_KEY] = runes.angles;
  fx.renderOrder = 5;
  root.add(fx);

  const trail = createSwordTrail(renderState.tier);
  root.add(trail.mesh);

  const mixer = new AnimationMixer(rig);
  const actions = new Map<ClipName, AnimationAction>();
  const action = (clip: ClipName) => {
    let a = actions.get(clip);
    if (!a) {
      a = mixer.clipAction(tpl.clips.get(clip)!);
      a.timeScale = 0;
      actions.set(clip, a);
    }
    return a;
  };
  const duration = (clip: ClipName) => tpl.clips.get(clip)!.duration;
  const used = new Map<ClipName, Sample>();
  const running = new Set<ClipName>();
  const samples: Sample[] = [];

  const anim = newAnim();
  let clock = seed * 10;
  let phase = seed;
  let speed = 0;
  let flight = 0;
  let drawn = 0;
  let sinceCombat = SHEATHE_AFTER;
  let glow = 0;
  let variant = 0;
  let prevKey = '';
  let prevTime = 0;
  let prevAction: ActionState = 'idle';
  const slots: Slot[] = [];

  const gait = { ground: 1, move: 0, jog: 0, speed: 0 };
  const updateGait = () => {
    gait.ground = 1 - ease((flight - 0.55) / 0.45);
    gait.speed = speed * MOVEMENT.groundSpeed * gait.ground;
    gait.move = smooth(gait.speed / 0.6);
    gait.jog = smooth((gait.speed - 1.2) / 2.4);
  };

  const locomotion: Sampler = (_t, out) => {
    const { ground, move, jog } = gait;
    const d = smooth(drawn);
    const idleW = ground * (1 - move);
    const push = (clip: ClipName, w: number, time: number) => {
      if (w > 1e-3) out.push({ clip, time, weight: w });
    };
    push('Idle_Loop', idleW * (1 - d), clock % duration('Idle_Loop'));
    push('Sword_Idle', idleW * d, clock % duration('Sword_Idle'));
    push('Walk_Loop', ground * move * (1 - jog), phase * duration('Walk_Loop'));
    push('Jog_Fwd_Loop', ground * move * jog, ((phase + JOG_PHASE + 1) % 1) * duration('Jog_Fwd_Loop'));
    push('Fly', 1 - ground, (clock * 0.8) % duration('Fly'));
  };

  const reaction = (s: ActionState): [string, Sampler, number] => {
    switch (s) {
      case 'hitstun':
        return variant ? [`hit-head`, once('Hit_Head', 1.1), 0.04] : [`hit-chest`, once('Hit_Chest', 1), 0.04];
      case 'knockdown':
        return ['knockdown', once('Hit_Knockback', 1.1), 0.05];
      case 'stunned':
        return ['stunned', loop('Zombie_Idle_Loop', duration('Zombie_Idle_Loop'), 0.8), 0.12];
      case 'dead':
        return ['dead', once('Death01', 1.5), 0.08];
      default:
        return ['loco', locomotion, 0.2];
    }
  };

  const enter = (key: string, sampler: Sampler, fade: number) => {
    for (const s of slots) s.live = false;
    slots.push({ key, sampler, t: 0, live: true, w: fade <= 0 ? 1 : 0, fade: Math.max(1e-3, fade) });
    if (slots.length > 3) slots.shift();
  };

  const swordM = new Matrix4();
  const handM = new Matrix4();
  const backM = new Matrix4();
  const rootInv = new Matrix4();
  const q = new Quaternion();
  const qa = new Quaternion();
  const qb = new Quaternion();
  const pa = new Vector3();
  const pb = new Vector3();
  const mid = new Vector3();
  const pos = new Vector3();
  const scl = new Vector3();
  const one = new Vector3(1, 1, 1);
  const bladeBase = new Vector3();
  const bladeTip = new Vector3();
  const pivot = new Vector3();
  const handSocket = grip;
  const backRest = new Matrix4().compose(new Vector3(...tpl.backHilt), new Quaternion().setFromUnitVectors(Y, new Vector3(...BACK_DIR).normalize()), one);
  rig.updateMatrixWorld(true);
  const backSocket = new Matrix4().copy(chest.matrixWorld).invert().multiply(backRest);
  const headRestInv = headB.getWorldQuaternion(new Quaternion()).invert();
  const headNow = new Quaternion();
  const headAxis = new Vector3();
  const rideQuat = new Quaternion().setFromAxisAngle(X, Math.PI / 2);

  const inRoot = (o: Object3D, out: Matrix4) => out.multiplyMatrices(rootInv, o.matrixWorld);

  const placeSword = () => {
    rootInv.copy(root.matrixWorld).invert();
    backM.multiplyMatrices(inRoot(chest, swordM), backSocket);
    handM.multiplyMatrices(inRoot(handR, swordM), handSocket);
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
      pb.set(0, -0.03, -0.42 * RIDE_SCALE);
      mid.set(0, 2.4, -0.3);
      pa.copy(pos);
      pos.copy(pa).multiplyScalar((1 - f) ** 2).addScaledVector(mid, 2 * f * (1 - f)).addScaledVector(pb, f * f);
      qa.copy(q);
      q.slerpQuaternions(qa, rideQuat, f).premultiply(qb.setFromAxisAngle(Y, Math.PI * 2 * f * (1 - f) * 2));
      s = 1 + (RIDE_SCALE - 1) * f;
    }
    sword.matrix.compose(pos, q, scl.setScalar(s));
    sword.matrixWorld.multiplyMatrices(root.matrixWorld, sword.matrix);
  };

  const pelvisRest = new Quaternion()
    .copy(pelvis.parent!.parent!.quaternion)
    .multiply(pelvis.parent!.quaternion)
    .multiply(pelvis.quaternion)
    .invert();
  const pelvisNow = new Quaternion();
  const up = new Vector3();
  const swing = [new Quaternion(), new Quaternion()];
  const cloth = tpl.cloth;
  const forward = new Vector3(0, 0, 1).applyQuaternion(pelvisRest);
  const kneeRest = skirts.map(({ thigh, knee }) => knee.position.clone().applyQuaternion(rest.get(thigh)!).normalize().dot(forward));
  const kneeNow = new Vector3();

  const dressPhysics = (rolling: boolean) => {
    pelvisNow.copy(pelvis.parent!.parent!.quaternion).multiply(pelvis.parent!.quaternion).multiply(pelvis.quaternion).multiply(pelvisRest);
    up.set(0, 1, 0).applyQuaternion(pelvisNow);
    const flare = 0.5 + 0.5 * smooth((up.y + 0.2) / 0.8);
    skirts.forEach(({ thigh, knee, skirt }, i) => {
      const dq = swing[i]!.copy(rest.get(thigh)!).invert().premultiply(thigh.quaternion);
      const angle = 2 * Math.acos(Math.min(1, Math.abs(dq.w)));
      const lift = smooth((kneeNow.copy(knee.position).applyQuaternion(thigh.quaternion).normalize().dot(forward) - kneeRest[i]!) / 0.35);
      const k = rolling ? 0.9 : cloth.follow + (cloth.followForward - cloth.follow) * lift;
      const limit = rolling ? 2.2 : cloth.limit + (cloth.limitForward - cloth.limit) * lift;
      qa.identity().slerp(dq, angle > 1e-4 ? Math.min(k, limit / angle) : k);
      skirt.quaternion.copy(qa).multiply(rest.get(skirt)!);
      const tuck = flare * (1 - cloth.tuck * smooth((angle - 0.6) / 1.2));
      skirt.scale.set(tuck, 1, tuck);
    });
    const run = speed * (1 - ease(flight));
    const wave = Math.sin(clock * 9 + seed * 5) * 0.06 * (0.3 + run);
    qb.slerpQuaternions(swing[0]!, swing[1]!, 0.5);
    qa.identity().slerp(qb, 0.4);
    robeB.quaternion.copy(qa).multiply(q.setFromAxisAngle(X, -(0.35 * run + wave + 0.25 * ease(flight)))).multiply(rest.get(robeB)!);
    robeF.quaternion.copy(qa).multiply(q.setFromAxisAngle(X, 0.12 * run - wave * 0.4)).multiply(rest.get(robeF)!);
    robeB.scale.set(flare, 1, flare);
    robeF.scale.set(flare, 1, flare);
    hairB.quaternion.copy(rest.get(hairB)!).multiply(q.setFromAxisAngle(X, -(0.4 * run + 0.06 * Math.sin(clock * 1.7)) - 0.2 * ease(flight)));
  };

  const update = (dt: number, state: CharacterAnimState) => {
    const s = readAnim(state, anim);
    const t = s.actionTime;
    clock += dt;
    speed = damp(speed, s.speed01, 10, dt);
    const rate = state.flying ? 1 / 0.42 : 1 / 0.55;
    flight = state.flying ? Math.min(1, flight + dt * rate) : Math.max(0, flight - dt * rate);

    updateGait();
    const natural = (WALK_SPEED + (JOG_SPEED - WALK_SPEED) * gait.jog) * tpl.stride;
    const cycle = duration('Walk_Loop') + (duration('Jog_Fwd_Loop') - duration('Walk_Loop')) * gait.jog;
    phase = (phase + (dt * Math.min(1.5, Math.max(0.5, gait.speed / natural))) / cycle) % 1;

    const combat = s.action !== 'idle' && s.action !== 'move';
    sinceCombat = combat ? 0 : sinceCombat + dt;
    const wantDrawn = flight <= 0 && s.action !== 'dead' && (combat || sinceCombat < SHEATHE_AFTER);
    drawn = wantDrawn ? Math.min(1, drawn + dt / DRAW_TIME) : Math.max(0, drawn - dt / 0.3);

    const skill: SkillId | undefined = s.action === 'dodge' ? 'move.dodge' : s.action === 'cast' ? s.skillId : undefined;
    const spec = skill ? SPECS.get(skill) : undefined;
    let key: string;
    let sampler: Sampler;
    let fade: number;
    if (spec && skill) {
      key = `skill:${skill}`;
      sampler = skillSampler(spec);
      fade = s.action === 'dodge' ? 0.05 : 0.06;
    } else {
      if (s.action === 'hitstun' && (prevAction !== 'hitstun' || t + 1e-4 < prevTime)) variant = 1 - variant;
      [key, sampler, fade] = reaction(s.action === 'cast' ? 'idle' : s.action);
      if (key === 'loco' && (prevAction === 'dodge' || prevAction === 'knockdown' || prevAction === 'dead')) fade = 0.3;
    }
    const restarted = key === prevKey && key !== 'loco' && t + 1e-4 < prevTime;
    if (key !== prevKey || restarted) {
      enter(key, sampler, fade);
      trail.lift();
    }
    prevKey = key;
    prevTime = t;
    prevAction = s.action;

    for (const slot of slots) {
      if (slot.live) {
        slot.t = key === 'loco' ? clock : t;
        slot.w = Math.min(1, slot.w + dt / slot.fade);
      } else {
        slot.t += dt;
      }
    }
    const live = slots[slots.length - 1]!;
    for (const slot of slots) if (!slot.live) slot.w = Math.min(slot.w, 1 - live.w);
    for (let i = slots.length - 1; i >= 0; i--) if (!slots[i]!.live && slots[i]!.w <= 1e-3) slots.splice(i, 1);

    let total = 0;
    for (const slot of slots) total += slot.w;
    used.clear();
    for (const slot of slots) {
      samples.length = 0;
      slot.sampler(slot.t, samples);
      let inner = 0;
      for (const smp of samples) inner += smp.weight;
      for (const smp of samples) {
        const w = (slot.w / Math.max(1e-4, total)) * (smp.weight / Math.max(1e-4, inner));
        const prev = used.get(smp.clip);
        if (prev) prev.weight += w;
        else used.set(smp.clip, { clip: smp.clip, time: smp.time, weight: w });
        if (prev && slot.live) prev.time = smp.time;
      }
    }
    for (const clip of running) {
      if (!used.has(clip)) {
        action(clip).stop();
        running.delete(clip);
      }
    }
    for (const smp of used.values()) {
      const a = action(smp.clip);
      if (!running.has(smp.clip)) {
        a.play();
        running.add(smp.clip);
      }
      a.time = Math.min(Math.max(0, smp.time), duration(smp.clip) - 1e-4);
      a.setEffectiveWeight(smp.weight);
    }
    spine1.quaternion.copy(rest.get(spine1)!);
    mixer.update(0);
    dressPhysics(s.action === 'dodge');

    const f = ease(flight);
    if (f > 0) spine1.quaternion.multiply(qa.setFromAxisAngle(X, 0.12 * f * speed));

    root.updateWorldMatrix(true, false);
    rig.updateMatrixWorld(true);
    ponytail?.update(dt);
    placeSword();
    headB.getWorldQuaternion(headNow).multiply(headRestInv);
    headAxis.set(0, 0, 1).applyQuaternion(headNow);
    headLook.x = headAxis.x;
    headLook.y = headAxis.z;
    headAxis.set(1, 0, 0).applyQuaternion(headNow);
    headLook.z = headAxis.x;
    headLook.w = headAxis.z;

    const thunderSkill = s.action === 'cast' && !!s.skillId?.startsWith('thunder');
    let pressure = 0;
    if (spec?.stroke) {
      const [a0, a1] = spec.stroke;
      const x = (t - a0) / Math.max(1e-3, a1 - a0);
      pressure = x < 0 || x > 1 ? 0 : smooth(x / 0.2) * (1 - smooth((x - 0.55) / 0.45));
    }
    const glowTarget = thunderSkill ? 1.2 + 2.6 * Math.min(1, t / 0.3) : Math.max(pressure * 1.2, f * 0.7, drawn * 0.5);
    glow = damp(glow, glowTarget, 16, dt);

    if (pressure > 0.02 && drawn > 0.6) {
      bladeBase.set(0, BLADE.base, 0).applyMatrix4(sword.matrixWorld);
      bladeTip.set(0, BLADE.tip, 0).applyMatrix4(sword.matrixWorld);
      pivot.setFromMatrixPosition(chest.matrixWorld);
      trail.stroke(bladeBase, bladeTip, pivot, pressure, spec?.thunder ?? false);
    } else trail.lift();
    trail.update(dt);

    bodyFx.set(s.hitFlash, 0, 0, seed);
    bodyGlow.set(1, 1, glow, 0);
    const altitude = Math.max(0, root.position.y);
    runes.scales.w = clamp01(1 - altitude * 2.5) * (1 - f * 0.5);
    runes.update(dt, s.action === 'dead' ? 0 : s.thunderMarks);
  };

  update(0, { speed01: 0, flying: false });

  return {
    root,
    update,
    dispose: () => {
      mixer.stopAllAction();
      mixer.uncacheRoot(rig);
      mesh.skeleton.dispose();
      lod?.release();
      root.removeFromParent();
      trail.dispose();
    },
  };
}
