// Combat VFX lab (dev only, not in the game build): /lab/vfx.html?backend=webgl2 — parameters in docs/tech/vfx.md §Lab.
import {
  BoxGeometry,
  CapsuleGeometry,
  Color,
  DirectionalLight,
  Group,
  HemisphereLight,
  Mesh,
  MeshStandardNodeMaterial,
  PerspectiveCamera,
  PlaneGeometry,
  RenderTarget,
  Scene,
  SphereGeometry,
  UnsignedByteType,
  Vector3,
  type WebGPURenderer,
  type Object3D,
} from 'three/webgpu';
import {
  ENTITY_STATS,
  MOVEMENT,
  getSkill,
  placeShape,
  toGroundShape,
  type CombatEvent,
  type ElementKind,
  type EntityId,
  type EntityKind,
  type HitWeight,
  type SkillId,
} from '@xianmi/shared';
import { detectQuality } from '../../platform/quality';
import { createRenderer } from '../renderer';
import { buildScenery, type Scenery } from '../scenery';
import { createVfx, type Vfx, type VfxContext } from '../vfx';

const params = new URLSearchParams(location.search);
const TICK_RATE = MOVEMENT.tickRate;
const FIXED_DT = 1 / 60;
const PREROLL = 6;
const LOOP_GAP = 0.8;

interface Actor {
  readonly id: EntityId;
  readonly kind: EntityKind;
  readonly home: Vector3;
  readonly pos: Vector3;
  readonly body: Object3D;
}

interface Cue {
  readonly t: number;
  readonly fire: () => void;
  done: boolean;
}

interface Move {
  readonly id: EntityId;
  readonly t0: number;
  readonly t1: number;
  readonly dx: number;
  readonly dz: number;
  fromX: number;
  fromZ: number;
  started: boolean;
}

interface HitOptions {
  weight?: HitWeight;
  element?: ElementKind;
  crit?: boolean;
  knockback?: number;
}

const BASE_CAST = ['p1', 'e1', 'e2', 'e3', 'g1'];
const STRESS_EXTRA = ['s1', 's2', 's3', 's4', 's5', 's6', 's7'];

const LAYOUT: readonly (readonly [EntityId, EntityKind, number, number])[] = [
  ['p1', 'cultivator', 0, 0],
  ['e1', 'inkling', 0.5, -2.2],
  ['e2', 'inkling', -1.9, -1.6],
  ['e3', 'inkling', 1.9, -3.4],
  ['g1', 'stoneGolem', -2.6, -4.6],
  ['n1', 'inkling', 2.9, -0.8],
  ['n2', 'inkling', -3.3, -0.4],
  ['n3', 'stoneGolem', 3.6, -5.6],
  ['s1', 'inkling', 3.4, -1.9],
  ['s2', 'inkling', -3.6, -2.9],
  ['s3', 'inkling', -0.9, -4.2],
  ['s4', 'inkling', 2.6, 1.2],
  ['s5', 'inkling', -2.4, 1.4],
  ['s6', 'inkling', 0.6, -5.4],
  ['s7', 'stoneGolem', 4.4, -4.4],
];

const BODY_COLOR: Readonly<Record<EntityKind, string>> = {
  cultivator: '#ece6d6',
  inkling: '#6d1d2a',
  stoneGolem: '#8a8d90',
};

class Script {
  readonly cues: Cue[] = [];
  readonly moves: Move[] = [];

  constructor(
    readonly length: number,
    readonly cast: readonly EntityId[],
  ) {}

  at(t: number, fire: () => void): this {
    this.cues.push({ t, fire, done: false });
    return this;
  }

  move(id: EntityId, t0: number, t1: number, dx: number, dz: number): this {
    this.moves.push({ id, t0, t1, dx, dz, fromX: 0, fromZ: 0, started: false });
    return this;
  }
}

const actors = new Map<EntityId, Actor>();
let tick = 0;
let out: CombatEvent[] = [];

const actor = (id: EntityId): Actor => {
  const a = actors.get(id);
  if (!a) throw new Error(`unknown actor ${id}`);
  return a;
};
const emit = (e: CombatEvent): void => {
  out.push(e);
};
const facingTo = (from: EntityId, to: EntityId): number => {
  const a = actor(from).pos;
  const b = actor(to).pos;
  return Math.atan2(b.x - a.x, b.z - a.z);
};

function castSkill(caster: EntityId, skillId: SkillId, facing: number): void {
  const a = actor(caster).pos;
  emit({ type: 'skillStart', tick, caster, skillId, x: a.x, z: a.z, facing });
  const skill = getSkill(skillId);
  if (!skill?.telegraph) return;
  const shape = toGroundShape(placeShape(skill.telegraph, a.x, a.z, Math.sin(facing), Math.cos(facing)));
  emit({ type: 'telegraph', tick, caster, shape, duration: skill.activeFromTick / TICK_RATE });
}

function hit(attacker: EntityId, target: EntityId, skillId: SkillId, o: HitOptions = {}): void {
  const hb = getSkill(skillId)?.hitboxes[0];
  const a = actor(attacker).pos;
  const t = actor(target);
  let dx = t.pos.x - a.x;
  let dz = t.pos.z - a.z;
  const len = Math.hypot(dx, dz) || 1;
  dx /= len;
  dz /= len;
  const r = ENTITY_STATS[t.kind].bodyRadius;
  emit({
    type: 'hit',
    tick,
    attacker,
    target,
    skillId,
    damage: 100,
    crit: o.crit ?? false,
    element: o.element ?? hb?.element ?? 'none',
    weight: o.weight ?? hb?.weight ?? 'light',
    x: t.pos.x - dx * r,
    z: t.pos.z - dz * r,
    dirX: dx,
    dirZ: dz,
    knockback: o.knockback ?? hb?.knockback ?? 0,
  });
}

function attack(
  s: Script,
  t: number,
  caster: EntityId,
  skillId: SkillId,
  targets: readonly EntityId[],
  o: HitOptions & { facing?: number } = {},
): void {
  const delay = (getSkill(skillId)?.hitboxes[0]?.fromTick ?? 0) / TICK_RATE;
  const aim = targets[0];
  s.at(t, () => castSkill(caster, skillId, o.facing ?? (aim ? facingTo(caster, aim) : 0)));
  if (targets.length > 0) s.at(t + delay, () => targets.forEach((id) => hit(caster, id, skillId, o)));
}

function mark(s: Script, t: number, target: EntityId, stacks: number): void {
  s.at(t, () => emit({ type: 'thunderMark', tick, target, stacks }));
}

function burst(s: Script, t: number, attacker: EntityId, target: EntityId): void {
  s.at(t, () => {
    hit(attacker, target, 'sword.basic3', { weight: 'burst', element: 'thunder' });
    const p = actor(target).pos;
    emit({ type: 'thunderBurst', tick, target, attacker, damage: 300, x: p.x, z: p.z });
    emit({ type: 'thunderMark', tick, target, stacks: 0 });
    emit({ type: 'stun', tick, target, duration: 1.4 });
  });
}

function detonate(s: Script, t: number, skillId: SkillId, target: EntityId): void {
  const delay = (getSkill(skillId)?.hitboxes[0]?.fromTick ?? 0) / TICK_RATE;
  s.at(t, () => castSkill('p1', skillId, facingTo('p1', target)));
  s.at(t + delay, () => {
    hit('p1', target, skillId, { weight: 'burst', crit: true, knockback: 0 });
    const p = actor(target).pos;
    emit({ type: 'thunderMark', tick, target, stacks: 3 });
    emit({ type: 'thunderBurst', tick, target, attacker: 'p1', damage: 300, x: p.x, z: p.z });
    emit({ type: 'thunderMark', tick, target, stacks: 0 });
    emit({ type: 'poiseBreak', tick, target });
    emit({ type: 'stun', tick, target, duration: 1.4 });
  });
}

function kill(s: Script, t: number, target: EntityId): void {
  s.at(t, () => {
    const a = actor(target);
    emit({ type: 'death', tick, target, kind: a.kind, x: a.pos.x, z: a.pos.z });
    a.body.visible = false;
  });
}

function spawn(s: Script, t: number, id: EntityId): void {
  s.at(t, () => {
    const a = actor(id);
    a.pos.copy(a.home);
    emit({ type: 'spawn', tick, id, kind: a.kind, x: a.pos.x, z: a.pos.z });
  });
  s.at(t + 0.45, () => {
    actor(id).body.visible = true;
  });
}

function dash(s: Script, t: number, targets: readonly EntityId[], facing: number): void {
  const skill = getSkill('thunder.dashSlash');
  const motion = skill?.rootMotion[0];
  const from = (motion?.fromTick ?? 3) / TICK_RATE;
  const to = (motion?.toTick ?? 9) / TICK_RATE;
  const dist = motion?.distance ?? DASH_DISTANCE;
  s.at(t, () => castSkill('p1', 'thunder.dashSlash', facing));
  s.move('p1', t + from, t + to, Math.sin(facing) * dist, Math.cos(facing) * dist);
  const home = actor('p1').home;
  for (const id of targets) {
    const e = actor(id).home;
    const along = (e.x - home.x) * Math.sin(facing) + (e.z - home.z) * Math.cos(facing);
    const when = t + from + (to - from) * Math.min(1, Math.max(0, along / dist));
    s.at(when, () => {
      hit('p1', id, 'thunder.dashSlash');
      emit({ type: 'thunderMark', tick, target: id, stacks: 1 });
    });
  }
}

function heaven(s: Script, t: number, targets: readonly EntityId[]): void {
  const windup = (getSkill('thunder.heavenCall')?.activeFromTick ?? 9) / TICK_RATE;
  s.at(t, () => castSkill('p1', 'thunder.heavenCall', Math.PI));
  s.at(t + windup, () => {
    for (const id of targets) {
      hit('p1', id, 'thunder.heavenCall');
      emit({ type: 'thunderMark', tick, target: id, stacks: 2 });
    }
  });
}

const UP = Math.PI;
const DASH_FACING = Math.atan2(0.9, -6);
const DASH_DISTANCE = 6;

function dashReturn(s: Script, t: number): void {
  s.move('p1', t, t + 0.5, -Math.sin(DASH_FACING) * DASH_DISTANCE, -Math.cos(DASH_FACING) * DASH_DISTANCE);
}

type Build = (s: Script, t0: number) => void;
interface ScenarioDef {
  readonly length: number;
  readonly cast?: readonly EntityId[];
  readonly build: Build;
}

const SCENARIOS: Record<string, ScenarioDef> = {
  basic: {
    length: 1.8,
    build: (s, t) => {
      attack(s, t + 0.1, 'p1', 'sword.basic1', ['e1']);
      attack(s, t + 0.65, 'p1', 'sword.basic2', ['e1', 'e2']);
      attack(s, t + 1.2, 'p1', 'sword.basic3', ['e1']);
    },
  },
  basic3: { length: 1.2, build: (s, t) => attack(s, t + 0.1, 'p1', 'sword.basic3', ['e1']) },
  'hit-light': { length: 1, build: (s, t) => s.at(t + 0.1, () => hit('p1', 'e1', 'sword.basic1')) },
  'hit-medium': {
    length: 1,
    build: (s, t) => s.at(t + 0.1, () => hit('p1', 'e1', 'sword.basic1', { weight: 'medium' })),
  },
  'hit-heavy': {
    length: 1.2,
    build: (s, t) => s.at(t + 0.1, () => hit('p1', 'g1', 'thunder.heavenCall', { knockback: 0 })),
  },
  'hit-burst': { length: 1.6, build: (s, t) => burst(s, t + 0.1, 'p1', 'e1') },
  'hit-crit': {
    length: 1,
    build: (s, t) => s.at(t + 0.1, () => hit('p1', 'e1', 'sword.basic3', { crit: true })),
  },
  'hit-enemy': { length: 1.3, build: (s, t) => attack(s, t + 0.1, 'e1', 'inkling.bite', ['p1']) },
  'hit-earth': { length: 2, build: (s, t) => attack(s, t + 0.1, 'g1', 'golem.slam', ['p1']) },
  hits: {
    length: 2,
    build: (s, t) => {
      s.at(t + 0.1, () => hit('p1', 'e2', 'sword.basic1'));
      s.at(t + 0.45, () => hit('p1', 'e1', 'sword.basic3'));
      s.at(t + 0.8, () => hit('p1', 'g1', 'thunder.heavenCall', { knockback: 0 }));
      burst(s, t + 1.15, 'p1', 'e3');
    },
  },
  dash: { length: 1.6, build: (s, t) => dash(s, t + 0.1, ['e1', 'e3'], DASH_FACING) },
  heaven: { length: 2, build: (s, t) => heaven(s, t + 0.1, ['e1', 'e2', 'e3']) },
  mark: {
    length: 2,
    build: (s, t) => {
      mark(s, t + 0.1, 'e1', 1);
      mark(s, t + 0.5, 'e1', 2);
      mark(s, t + 0.9, 'e1', 3);
    },
  },
  burst: {
    length: 2,
    build: (s, t) => {
      mark(s, t + 0.1, 'e1', 3);
      burst(s, t + 0.5, 'p1', 'e1');
    },
  },
  'golem-burst': {
    length: 2,
    build: (s, t) => {
      mark(s, t + 0.05, 'g1', 2);
      detonate(s, t + 0.1, 'sword.basic3', 'g1');
    },
  },
  'golem-heaven': {
    length: 2.4,
    build: (s, t) => {
      mark(s, t + 0.05, 'g1', 2);
      detonate(s, t + 0.1, 'thunder.heavenCall', 'g1');
    },
  },
  stun: {
    length: 2.6,
    build: (s, t) => s.at(t + 0.1, () => emit({ type: 'stun', tick, target: 'g1', duration: 2 })),
  },
  poise: {
    length: 1.6,
    build: (s, t) =>
      s.at(t + 0.1, () => {
        hit('p1', 'g1', 'thunder.heavenCall', { knockback: 0 });
        emit({ type: 'poiseBreak', tick, target: 'g1' });
      }),
  },
  'tg-circle': { length: 1.8, build: (s, t) => attack(s, t + 0.1, 'g1', 'golem.slam', ['p1']) },
  'tg-arc': { length: 1.6, build: (s, t) => attack(s, t + 0.1, 'g1', 'golem.sweep', ['p1']) },
  'tg-rect': { length: 1.2, build: (s, t) => attack(s, t + 0.1, 'e1', 'inkling.bite', ['p1']) },
  death: {
    length: 2.6,
    build: (s, t) => {
      kill(s, t + 0.1, 'e1');
      kill(s, t + 0.35, 'e2');
      kill(s, t + 0.6, 'g1');
    },
  },
  evade: {
    length: 1.4,
    build: (s, t) => {
      attack(s, t + 0.1, 'e1', 'inkling.bite', []);
      s.at(t + 0.3, () => castSkill('p1', 'move.dodge', Math.PI / 2));
      s.move('p1', t + 0.3, t + 0.3 + 4 / TICK_RATE, 2.8, 0);
      s.move('p1', t + 0.3 + 4 / TICK_RATE, t + 0.3 + 8 / TICK_RATE, 1.2, 0);
      s.at(t + 0.1 + 12 / TICK_RATE, () => emit({ type: 'evade', tick, target: 'p1', attacker: 'e1' }));
    },
  },
  spawn: {
    length: 2.4,
    cast: ['p1'],
    build: (s, t) => {
      spawn(s, t + 0.1, 'n1');
      spawn(s, t + 0.35, 'n2');
      spawn(s, t + 0.6, 'n3');
    },
  },
  all: {
    length: 12.5,
    cast: ['p1', 'e1', 'e2', 'e3', 'g1'],
    build: (s, t) => {
      spawn(s, t + 0.1, 'n1');
      spawn(s, t + 0.3, 'n3');
      SCENARIOS.basic?.build(s, t + 1.2);
      SCENARIOS['tg-arc']?.build(s, t + 3.0);
      SCENARIOS['tg-rect']?.build(s, t + 3.2);
      SCENARIOS.dash?.build(s, t + 4.6);
      dashReturn(s, t + 5.5);
      SCENARIOS.heaven?.build(s, t + 6.2);
      SCENARIOS.burst?.build(s, t + 7.6);
      SCENARIOS.poise?.build(s, t + 9.0);
      SCENARIOS.evade?.build(s, t + 9.4);
      SCENARIOS.death?.build(s, t + 10.6);
    },
  },
  stress: { length: 8, cast: [...BASE_CAST, ...STRESS_EXTRA], build: buildStress },
};

function buildStress(s: Script, t0: number): void {
  const foes = ['e1', 'e2', 'e3', 's1', 's2', 's3', 's4', 's5', 's6'];
  const combo: readonly SkillId[] = ['sword.basic1', 'sword.basic2', 'sword.basic3'];
  for (let i = 0; i < 18; i++) {
    if (i === 6 || i === 12) continue;
    const a = foes[i % foes.length] ?? 'e1';
    const b = foes[(i + 4) % foes.length] ?? 'e2';
    attack(s, t0 + 0.1 + i * 0.42, 'p1', combo[i % 3] ?? 'sword.basic1', [a, b]);
  }
  heaven(s, t0 + 2.55, ['e1', 'e2', 'e3', 's1', 's3', 's4', 's5']);
  dash(s, t0 + 5.1, ['e1', 'e3'], DASH_FACING);
  dashReturn(s, t0 + 6.0);
  burst(s, t0 + 3.4, 'p1', 's1');
  burst(s, t0 + 6.3, 'p1', 'e3');
  for (let i = 0; i < foes.length; i++) {
    const id = foes[i] ?? 'e1';
    for (let t = 0.3 + i * 0.37; t < 7.4; t += 1.7 + (i % 3) * 0.3) attack(s, t0 + t, id, 'inkling.bite', ['p1']);
  }
  for (let k = 0; k < 4; k++) {
    attack(s, t0 + 0.4 + k * 1.9, 'g1', k % 2 ? 'golem.sweep' : 'golem.slam', ['p1']);
    attack(s, t0 + 1.2 + k * 1.9, 's7', k % 2 ? 'golem.slam' : 'golem.sweep', ['p1']);
  }
  s.at(t0 + 3.0, () => emit({ type: 'stun', tick, target: 'g1', duration: 1.5 }));
  s.at(t0 + 5.8, () => emit({ type: 'poiseBreak', tick, target: 's7' }));
  for (let t = 0.2; t < 7.6; t += 0.25) s.at(t0 + t, () => emit({ type: 'evade', tick, target: 'p1', attacker: 's2' }));
  kill(s, t0 + 2.2, 's6');
  spawn(s, t0 + 3.4, 's6');
  kill(s, t0 + 4.5, 's2');
  spawn(s, t0 + 5.6, 's2');
  kill(s, t0 + 6.6, 's5');
}

function dummy(kind: EntityKind): Object3D {
  const material = new MeshStandardNodeMaterial({ color: new Color(BODY_COLOR[kind]), roughness: 0.75 });
  const root = new Group();
  const parts: Mesh[] = [];
  if (kind === 'stoneGolem') {
    const torso = new Mesh(new BoxGeometry(1.9, 2.2, 1.4), material);
    torso.position.y = 1.4;
    const head = new Mesh(new BoxGeometry(0.8, 0.6, 0.7), material);
    head.position.y = 2.8;
    parts.push(torso, head);
  } else if (kind === 'inkling') {
    const body = new Mesh(new CapsuleGeometry(0.36, 0.3, 6, 14), material);
    body.position.y = 0.5;
    parts.push(body);
  } else {
    const body = new Mesh(new CapsuleGeometry(0.28, 0.95, 6, 14), material);
    body.position.y = 0.78;
    const head = new Mesh(new SphereGeometry(0.17, 16, 12), material);
    head.position.y = 1.55;
    parts.push(body, head);
  }
  for (const p of parts) {
    p.castShadow = true;
    p.receiveShadow = true;
    root.add(p);
  }
  return root;
}

function buildPlainScene(scene: Scene, shadows: boolean): Scenery {
  scene.background = new Color('#a9cdea');
  const sun = new DirectionalLight('#fff3df', 3.1);
  sun.position.set(-18, 30, 14);
  sun.castShadow = shadows;
  sun.shadow.mapSize.set(2048, 2048);
  const cam = sun.shadow.camera;
  cam.left = cam.bottom = -16;
  cam.right = cam.top = 16;
  const hemi = new HemisphereLight('#d2e6ff', '#5f7d3c', 0.9);
  const ground = new Mesh(
    new PlaneGeometry(120, 120),
    new MeshStandardNodeMaterial({ color: new Color('#5d9e36'), roughness: 0.95 }),
  );
  ground.rotation.x = -Math.PI / 2;
  ground.receiveShadow = true;
  scene.add(sun, sun.target, hemi, ground);
  return {
    update: (_dt, focus) => {
      sun.target.position.copy(focus);
      sun.position.set(focus.x - 18, 30, focus.z + 14);
    },
  };
}

const CHECK_DEFAULT = Object.keys(SCENARIOS).filter((n) => n !== 'all' && n !== 'stress');
const CHECK_SIZE = { w: 128, h: 72 };
const WHITE_LUMA = 242;
const CHECK_LIMITS = {
  whiteShare: Number(params.get('maxWhite') ?? 0.06),
  lift: Number(params.get('maxLift') ?? 28),
};

interface CheckHooks {
  scene: Scene;
  renderer: WebGPURenderer;
  render(): void;
  select(name: string): void;
  step(dt: number): void;
  settle(): void;
  length(): number;
}

interface FrameLuma {
  mean: number;
  white: Uint8Array;
}

async function renderLuma(hooks: CheckHooks, target: RenderTarget): Promise<FrameLuma> {
  const { w, h } = CHECK_SIZE;
  hooks.renderer.setRenderTarget(target);
  hooks.render();
  hooks.renderer.setRenderTarget(null);
  const px = (await hooks.renderer.readRenderTargetPixelsAsync(target, 0, 0, w, h)) as Uint8Array;
  const white = new Uint8Array(w * h);
  let sum = 0;
  for (let i = 0; i < w * h; i++) {
    const y = 0.2126 * px[i * 4]! + 0.7152 * px[i * 4 + 1]! + 0.0722 * px[i * 4 + 2]!;
    sum += y;
    white[i] = y >= WHITE_LUMA ? 1 : 0;
  }
  return { mean: sum / (w * h), white };
}

async function runCheck(list: readonly string[], hooks: CheckHooks): Promise<void> {
  const target = new RenderTarget(CHECK_SIZE.w, CHECK_SIZE.h, { type: UnsignedByteType });
  const fxLayers = hooks.scene.children.filter((o) => o.name.startsWith('vfx-'));
  const sampleDt = Number(params.get('checkDt') ?? 1 / 30);
  let failed = 0;
  for (const name of list) {
    hooks.settle();
    hooks.select(name);
    let worstWhite = { share: 0, t: 0 };
    let worstLift = { lift: 0, t: 0 };
    let baseMean = 0;
    let t = 0;
    while (t < hooks.length()) {
      const n = Math.max(1, Math.round(sampleDt / FIXED_DT));
      for (let i = 0; i < n; i++) hooks.step(FIXED_DT);
      t += n * FIXED_DT;
      const shown = fxLayers.map((o) => o.visible);
      for (const o of fxLayers) o.visible = false;
      const base = await renderLuma(hooks, target);
      fxLayers.forEach((o, i) => (o.visible = shown[i]!));
      const fx = await renderLuma(hooks, target);
      let added = 0;
      for (let i = 0; i < fx.white.length; i++) added += fx.white[i]! & (1 - base.white[i]!);
      const share = added / fx.white.length;
      const lift = fx.mean - base.mean;
      baseMean = base.mean;
      if (share > worstWhite.share) worstWhite = { share, t };
      if (lift > worstLift.lift) worstLift = { lift, t };
    }
    const ok = worstWhite.share <= CHECK_LIMITS.whiteShare && worstLift.lift <= CHECK_LIMITS.lift;
    if (!ok) failed++;
    console.log(
      `[vfx-check] ${ok ? 'ok  ' : 'FAIL'} fx=${name} white=${(worstWhite.share * 100).toFixed(1)}%@${worstWhite.t.toFixed(2)}s ` +
        `lift=${worstLift.lift.toFixed(1)}@${worstLift.t.toFixed(2)}s (scene mean ${baseMean.toFixed(0)})`,
    );
  }
  target.dispose();
  console.log(
    `[vfx-check] done ${list.length - failed}/${list.length} ok (limits: white ≤ ${(CHECK_LIMITS.whiteShare * 100).toFixed(0)}% of the screen, mean lift ≤ ${CHECK_LIMITS.lift})`,
  );
}

async function boot(): Promise<void> {
  const container = document.getElementById('app');
  const hud = document.getElementById('hud');
  if (!container || !hud) throw new Error('lab markup missing');
  hud.hidden = params.get('hud') === '0';

  const quality = detectQuality();
  const scene = new Scene();
  const camera = new PerspectiveCamera(Number(params.get('fov') ?? 38), container.clientWidth / container.clientHeight, 0.5, 600);
  const gfx = await createRenderer({ container, quality, scene, camera });
  gfx.renderer.info.autoReset = false;

  const [cx, cz] = (params.get('at') ?? '0,0').split(',').map(Number);
  const centre = new Vector3(cx ?? 0, 0, cz ?? 0);
  let scenery: Scenery;
  if (params.get('scene') === 'plain') scenery = buildPlainScene(scene, quality.tier !== 'low');
  else {
    try {
      scenery = buildScenery(scene, quality);
    } catch (err) {
      console.warn('[vfx-lab] buildScenery failed, using the plain scene', err);
      scenery = buildPlainScene(scene, quality.tier !== 'low');
    }
  }

  const pitch = (Number(params.get('pitch') ?? 40) * Math.PI) / 180;
  const distance = Number(params.get('dist') ?? 15.5);
  const target = centre.clone().add(new Vector3(0, 1.1, -1.4));
  camera.position.copy(target).add(new Vector3(0, Math.sin(pitch) * distance, Math.cos(pitch) * distance));
  camera.lookAt(target);

  for (const [id, kind, x, z] of LAYOUT) {
    const home = new Vector3(centre.x + x, 0, centre.z + z);
    const body = dummy(kind);
    body.position.copy(home);
    if (kind === 'cultivator') body.rotation.y = UP;
    scene.add(body);
    actors.set(id, { id, kind, home, pos: home.clone(), body });
  }

  const ctx: VfxContext = { positionOf: (id) => actors.get(id)?.pos };
  const vfx: Vfx | null = params.get('vfx') === '0' ? null : createVfx(scene, quality);

  tick = 0;
  out = [];
  for (const a of actors.values()) emit({ type: 'spawn', tick, id: a.id, kind: a.kind, x: a.pos.x, z: a.pos.z });
  vfx?.onEvents(out, ctx);
  vfx?.update(PREROLL, ctx);
  const tickBase = Math.round(PREROLL * TICK_RATE);

  const names = Object.keys(SCENARIOS);
  let current = names.includes(params.get('fx') ?? '') ? (params.get('fx') as string) : 'all';
  let script = makeScript(current);
  let time = 0;
  let nextTick = 0;
  let loop = params.get('loop') !== '0';
  const freezeAt = params.has('t') ? Number(params.get('t')) : null;
  let frozen = false;

  function makeScript(name: string): Script {
    const def = SCENARIOS[name] ?? SCENARIOS.all;
    if (!def) throw new Error('no scenarios');
    const s = new Script(def.length, def.cast ?? BASE_CAST);
    def.build(s, 0);
    return s;
  }

  function restart(): void {
    for (const a of actors.values()) {
      a.pos.copy(a.home);
      a.body.position.copy(a.home);
      a.body.visible = script.cast.includes(a.id);
    }
    for (const c of script.cues) c.done = false;
    for (const m of script.moves) m.started = false;
    time = 0;
    nextTick = 0;
  }

  function applyMoves(at: number): void {
    for (const m of script.moves) {
      if (at < m.t0) continue;
      const a = actor(m.id);
      if (!m.started) {
        m.started = true;
        m.fromX = a.pos.x;
        m.fromZ = a.pos.z;
      }
      const k = Math.min(1, (at - m.t0) / Math.max(1e-4, m.t1 - m.t0));
      a.pos.x = m.fromX + m.dx * k;
      a.pos.z = m.fromZ + m.dz * k;
    }
    for (const a of actors.values()) a.body.position.copy(a.pos);
  }

  function step(dt: number): void {
    time += dt;
    while (nextTick / TICK_RATE <= time + 1e-6) {
      const tickTime = nextTick / TICK_RATE;
      applyMoves(tickTime);
      tick = tickBase + nextTick;
      out = [];
      for (const c of script.cues) {
        if (!c.done && c.t <= tickTime + 1e-6) {
          c.done = true;
          c.fire();
        }
      }
      vfx?.onEvents(out, ctx);
      nextTick++;
    }
    applyMoves(time);
    vfx?.update(dt, ctx);
  }

  function select(name: string): void {
    current = name;
    script = makeScript(name);
    restart();
  }

  restart();
  if (params.get('check') === '1') {
    const list = (params.get('fx') ?? '').split(',').filter((n) => names.includes(n));
    await runCheck(list.length > 0 ? list : CHECK_DEFAULT, {
      scene,
      renderer: gfx.renderer,
      render: () => gfx.render(),
      select,
      step,
      settle: () => vfx?.update(4, ctx),
      length: () => script.length,
    });
    return;
  }
  if (freezeAt !== null) {
    while (time + FIXED_DT * 0.5 < freezeAt) step(FIXED_DT);
    frozen = true;
  }

  window.addEventListener('keydown', (e) => {
    const i = names.indexOf(current);
    if (e.code === 'ArrowRight') select(names[(i + 1) % names.length] ?? 'all');
    else if (e.code === 'ArrowLeft') select(names[(i + names.length - 1) % names.length] ?? 'all');
    else if (e.code === 'Space') restart();
    else if (e.code === 'KeyL') loop = !loop;
    else if (e.code === 'KeyF') frozen = !frozen;
    else if (e.code === 'KeyH') hud.hidden = !hud.hidden;
    else return;
    e.preventDefault();
  });

  window.addEventListener('resize', () => {
    camera.aspect = container.clientWidth / container.clientHeight;
    camera.updateProjectionMatrix();
    gfx.resize(container.clientWidth, container.clientHeight);
  });

  const focus = centre.clone();
  let last = performance.now();
  let frames = 0;
  let drawSum = 0;
  let drawMax = 0;
  let logAt = 2;
  let reported = false;

  const frame = (): void => {
    const now = performance.now();
    const dt = Math.min(0.1, (now - last) / 1000);
    last = now;
    if (!frozen) {
      step(dt);
      if (time > script.length + LOOP_GAP && loop) restart();
    }
    scenery.update(frozen ? 0 : dt, focus);

    gfx.renderer.info.reset();
    gfx.render();
    const draws = gfx.renderer.info.render.drawCalls;
    const st = vfx?.stats?.();
    frames++;
    drawSum += draws;
    drawMax = Math.max(drawMax, draws);

    hud.textContent =
      `fx=${current}  t=${time.toFixed(2)}${frozen ? ' (frozen)' : ''}${loop ? '' : ' (no loop)'}\n` +
      `draws ${draws}  vfx layers ${st?.drawLayers ?? 0}/5  ${gfx.backend} · ${quality.tier}\n` +
      (st
        ? `sprites ${st.sprites}  strokes ${st.strokes}  decals ${st.decals}  telegraphs ${st.telegraphs}  cap ${st.capacity}\n`
        : 'vfx off\n') +
      '←/→ effect · Space replay · L loop · F freeze · H hud';

    if (frozen && !reported && frames > 3) {
      reported = true;
      console.log(`[vfx-lab] fx=${current} t=${time.toFixed(3)} draws=${draws} vfxLayers=${st?.drawLayers ?? 0} sprites=${st?.sprites ?? 0} strokes=${st?.strokes ?? 0} decals=${st?.decals ?? 0}`);
    }
    if (!frozen && time > logAt) {
      logAt = time + 2;
      console.log(`[vfx-lab] fx=${current} t=${time.toFixed(1)} draws=${draws} avg=${(drawSum / frames).toFixed(1)} max=${drawMax} vfxLayers=${st?.drawLayers ?? 0} sprites=${st?.sprites ?? 0} strokes=${st?.strokes ?? 0} decals=${st?.decals ?? 0}`);
    }
    requestAnimationFrame(frame);
  };
  requestAnimationFrame(frame);
}

boot().catch((err: unknown) => {
  console.error(err);
  const el = document.getElementById('hud');
  if (el) el.textContent = `vfx lab failed: ${err instanceof Error ? err.message : String(err)}`;
});
