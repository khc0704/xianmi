// Creature lab (dev only, not in the game build): /lab/enemies.html?backend=webgl2
// Parameters are documented in docs/tech/creatures.md §Lab. Lighting here is a temporary stand-in
// until the world renderer (technical artist #1) provides sun, sky and post.
import {
  Color,
  DataTexture,
  DirectionalLight,
  EquirectangularReflectionMapping,
  Euler,
  Fog,
  HemisphereLight,
  LinearFilter,
  Matrix4,
  Mesh,
  MeshStandardNodeMaterial,
  PerspectiveCamera,
  PlaneGeometry,
  Quaternion,
  RGBAFormat,
  Scene,
  SRGBColorSpace,
  Vector3,
} from 'three/webgpu';
import { float, mix, positionWorld, smoothstep, vec3 } from 'three/tsl';
import {
  getSkill,
  skillPhaseAt,
  type ActionState,
  type EntityKind,
  type SkillId,
} from '@xianmi/shared';
import { detectQuality } from '../../platform/quality';
import { noiseAt } from '../character-material';
import { createCultivator, type CharacterVisual } from '../characters';
import { BODY_NAME, loadCultivatorTemplate } from '../character-skinned-assets';
import { createSkinnedCultivator } from '../character-skinned';
import { LOD_TUNING } from '../character-lod';
import type { CombatAnimState } from '../combat-anim';
import { createEnemyVisual } from '../enemies';
import { createRenderer } from '../renderer';
import { OUTLINE_BUDGET } from '../toon-creature';

const q = new URLSearchParams(location.search);
const num = (k: string, d: number) => (q.has(k) ? Number(q.get(k)) : d);
const TICK = 30;

type Script = (t: number, a: CombatAnimState, dt: number) => void;

interface Station {
  kind: EntityKind;
  pos: Vector3;
  yaw: number;
  label: string;
  script: Script;
  visual: CharacterVisual;
  tag: HTMLDivElement | null;
}

const blank = (): CombatAnimState => ({
  speed01: 0,
  flying: false,
  action: 'idle',
  actionTime: 0,
  hitFlash: 0,
  thunderMarks: 0,
  hp01: 1,
});

function setAction(a: CombatAnimState, action: ActionState, time: number): void {
  a.action = action;
  a.actionTime = time;
  a.skillId = undefined;
  a.skillPhase = undefined;
}

function setCast(a: CombatAnimState, skillId: SkillId, time: number): void {
  const def = getSkill(skillId);
  a.action = 'cast';
  a.skillId = skillId;
  a.actionTime = time;
  a.skillPhase = def ? skillPhaseAt(def, Math.floor(time * TICK)) : 'windup';
}

const castDuration = (id: SkillId) => (getSkill(id)?.durationTicks ?? 30) / TICK;

/** Sequence of [duration, apply(localTime)] segments, looped. */
function sequence(...segs: [number, (t: number, a: CombatAnimState) => void][]): Script {
  const total = segs.reduce((s, [d]) => s + d, 0);
  return (t, a) => {
    let c = t % total;
    for (const [d, f] of segs) {
      if (c < d) return f(c, a);
      c -= d;
    }
  };
}

const idle = (t: number, a: CombatAnimState) => setAction(a, 'idle', t);
const cast = (id: SkillId): [number, (t: number, a: CombatAnimState) => void] => [castDuration(id), (t, a) => setCast(a, id, t)];
const hit = (dur: number): [number, (t: number, a: CombatAnimState) => void] => [
  dur,
  (t, a) => {
    setAction(a, 'hitstun', t);
    a.hitFlash = Math.max(0, 1 - t / 0.12);
  },
];
const hold = (action: ActionState, dur: number): [number, (t: number, a: CombatAnimState) => void] => [
  dur,
  (t, a) => setAction(a, action, t),
];
const constant =
  (patch: Partial<CombatAnimState>, inner: Script): Script =>
  (t, a, dt) => {
    inner(t, a, dt);
    Object.assign(a, patch);
  };
const marksCycle =
  (inner: Script): Script =>
  (t, a, dt) => {
    inner(t, a, dt);
    a.thunderMarks = Math.floor(t / 1.5) % 4;
  };

function gridStations(): Omit<Station, 'visual' | 'tag'>[] {
  const list: Omit<Station, 'visual' | 'tag'>[] = [];
  const ink = (x: number, label: string, script: Script) =>
    list.push({ kind: 'inkling', pos: new Vector3(x, 0, 3.2), yaw: 0, label, script });
  const golem = (x: number, label: string, script: Script) =>
    list.push({ kind: 'stoneGolem', pos: new Vector3(x, 0, -3.5), yaw: 0, label, script });

  ink(-9, 'idle · marks 0→3', marksCycle(idle));
  ink(-6, 'move', constant({ speed01: 0.62, thunderMarks: 1 }, (t, a) => setAction(a, 'move', t)));
  ink(-3, 'bite', constant({ thunderMarks: 2 }, sequence(cast('inkling.bite'), [0.5, idle])));
  ink(0, 'hitstun + flash', constant({ thunderMarks: 3 }, sequence(hit(0.3), [0.6, idle])));
  ink(3, 'stunned', constant({ thunderMarks: 3 }, (t, a) => setAction(a, 'stunned', t)));
  ink(6, 'knockdown', sequence(hold('knockdown', 1.6), [0.6, idle]));
  ink(9, 'dead (dissolve)', sequence(hold('dead', 1.4), [0.8, idle]));

  golem(-9, 'idle / move · hp 1', sequence([2.5, idle], [3, (t, a) => {
    setAction(a, 'move', t);
    a.speed01 = 0.32;
  }]));
  golem(-4.5, 'sweep · hp .7', constant({ hp01: 0.7, thunderMarks: 1 }, sequence(cast('golem.sweep'), [0.8, idle])));
  golem(0, 'slam · hp .45', constant({ hp01: 0.45, thunderMarks: 2 }, sequence(cast('golem.slam'), [0.8, idle])));
  golem(
    4.5,
    'hit / stun / down · hp .2',
    constant({ hp01: 0.2, thunderMarks: 3 }, sequence(hit(0.5), [0.4, idle], hold('stunned', 1.8), [0.4, idle], hold('knockdown', 2.5), [0.6, idle])),
  );
  golem(9, 'dead (crumble)', constant({ hp01: 0 }, sequence(hold('dead', 1.4), [1.2, idle])));
  return list;
}

function heroStations(): Omit<Station, 'visual' | 'tag'>[] {
  const list: Omit<Station, 'visual' | 'tag'>[] = [];
  const hero = (x: number, z: number, label: string, script: Script) =>
    list.push({ kind: 'cultivator', pos: new Vector3(x, 0, z), yaw: 0, label, script });
  const combo = (id: SkillId): Script => sequence(cast(id), [0.6, (t, a) => setAction(a, 'idle', t)]);
  hero(-7.5, 2.2, 'idle (sheathed)', (t, a) => setAction(a, 'idle', t + 100));
  hero(-4.5, 2.2, 'run', constant({ speed01: 1 }, (t, a) => setAction(a, 'move', t)));
  hero(-1.5, 2.2, '斬 basic1', combo('sword.basic1'));
  hero(1.5, 2.2, '斬 basic2', combo('sword.basic2'));
  hero(4.5, 2.2, '突刺 basic3', combo('sword.basic3'));
  hero(7.5, 2.2, '御劍 flying', constant({ flying: true, speed01: 0.6 }, (t, a) => setAction(a, 'move', t)));
  list[list.length - 1]!.pos.y = 0.8;
  hero(-7.5, -2.2, '驚雷步 dashSlash', combo('thunder.dashSlash'));
  hero(-4.5, -2.2, '天雷引 heavenCall', combo('thunder.heavenCall'));
  hero(-1.5, -2.2, 'dodge', sequence(cast('move.dodge'), [0.6, idle]));
  hero(1.5, -2.2, 'hitstun · marks 2', constant({ thunderMarks: 2 }, sequence(hit(0.35), [0.6, idle])));
  hero(4.5, -2.2, 'stunned / knockdown', sequence(hold('stunned', 1.5), hold('knockdown', 1.6), [0.6, idle]));
  hero(7.5, -2.2, 'dead', sequence(hold('dead', 2.2), [0.6, idle]));
  return list;
}

function poseStations(): Omit<Station, 'visual' | 'tag'>[] {
  const list: Omit<Station, 'visual' | 'tag'>[] = [];
  const cols = 6;
  const pose = (label: string, script: Script) => {
    const i = list.length;
    const x = ((i % cols) - (cols - 1) / 2) * 2.4;
    const z = (Math.floor(i / cols) - 1) * 2.9;
    list.push({ kind: 'cultivator', pos: new Vector3(x, 0, z), yaw: 0, label, script });
  };
  const phase = (id: SkillId, which: 'a' | 'r') => ((which === 'a' ? getSkill(id)?.activeFromTick : getSkill(id)?.recoveryFromTick) ?? 0) / TICK;
  const castAt = (id: SkillId, time: number): Script => (_t, a) => setCast(a, id, time);
  const drawnIdle: Script = (t, a) => (t % 1.5 < 0.06 ? setAction(a, 'hitstun', t % 1.5) : setAction(a, 'idle', t));
  pose('idle', (t, a) => setAction(a, 'idle', t + 100));
  pose('idle (drawn)', drawnIdle);
  pose('walk', constant({ speed01: 0.22 }, (t, a) => setAction(a, 'move', t)));
  pose('run', constant({ speed01: 1 }, (t, a) => setAction(a, 'move', t)));
  pose('flying', constant({ flying: true, speed01: 0.6 }, (t, a) => setAction(a, 'move', t)));
  list[list.length - 1]!.pos.y = 0.6;
  pose('dodge .12', castAt('move.dodge', 0.12));
  pose('basic1 hit', castAt('sword.basic1', phase('sword.basic1', 'a')));
  pose('basic2 hit', castAt('sword.basic2', phase('sword.basic2', 'a')));
  pose('basic3 hit', castAt('sword.basic3', phase('sword.basic3', 'a')));
  pose('dash active', castAt('thunder.dashSlash', phase('thunder.dashSlash', 'a') + 0.05));
  pose('dash slash', castAt('thunder.dashSlash', phase('thunder.dashSlash', 'r')));
  pose('heavenCall', castAt('thunder.heavenCall', phase('thunder.heavenCall', 'a')));
  pose('dodge .28', castAt('move.dodge', 0.28));
  pose('hitstun', (_t, a) => setAction(a, 'hitstun', 0.1));
  pose('stunned', (t, a) => setAction(a, 'stunned', 0.6 + (t % 0.001)));
  pose('knockdown', (_t, a) => setAction(a, 'knockdown', 1.2));
  pose('dead', (_t, a) => setAction(a, 'dead', 1.4));
  pose('basic3 windup', castAt('sword.basic3', 0.1));
  return list;
}

function singleStation(): Omit<Station, 'visual' | 'tag'> {
  const kind = (['stoneGolem', 'cultivator'].includes(q.get('kind') ?? '') ? q.get('kind') : 'inkling') as EntityKind;
  const action = (q.get('action') ?? 'idle') as ActionState;
  const skill = q.get('skill') ?? undefined;
  const at = num('at', 0);
  const patch: Partial<CombatAnimState> = {
    thunderMarks: num('marks', 0),
    hp01: num('hp', 1),
    hitFlash: num('flash', 0),
    speed01: num('speed', 0),
    flying: q.get('flying') === '1',
  };
  return {
    kind,
    pos: new Vector3(0, patch.flying ? num('alt', 0.8) : 0, 0),
    yaw: (num('yaw', 0) * Math.PI) / 180,
    label: '',
    script: (t, a) => {
      const time = q.has('at') ? at : t;
      if (q.get('drawn') === '1' && t % 1.5 < 0.06) setAction(a, 'hitstun', t % 1.5);
      else if (action === 'cast' && skill) setCast(a, skill, time);
      else setAction(a, action, time);
      Object.assign(a, patch);
    },
  };
}

function seeded(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function skyTexture(): DataTexture {
  const w = 256;
  const h = 128;
  const data = new Uint8Array(w * h * 4);
  const zenith = new Color('#4f86d9');
  const horizon = new Color('#dcebf7');
  const ground = new Color('#8f9a78');
  const c = new Color();
  for (let y = 0; y < h; y++) {
    const v = 1 - (y + 0.5) / h;
    const elev = (v - 0.5) * 2;
    if (elev >= 0) c.copy(horizon).lerp(zenith, Math.pow(elev, 0.55));
    else c.copy(horizon).lerp(ground, Math.min(1, -elev * 4));
    for (let x = 0; x < w; x++) {
      const u = (x + 0.5) / w;
      const sunGlow = Math.max(0, Math.cos((u - 0.62) * Math.PI * 2)) ** 24 * Math.max(0, 1 - Math.abs(elev - 0.45) * 2.5);
      const o = (y * w + x) * 4;
      data[o] = Math.min(255, (c.r + sunGlow * 0.6) * 255);
      data[o + 1] = Math.min(255, (c.g + sunGlow * 0.5) * 255);
      data[o + 2] = Math.min(255, (c.b + sunGlow * 0.3) * 255);
      data[o + 3] = 255;
    }
  }
  const tex = new DataTexture(data, w, h, RGBAFormat);
  tex.mapping = EquirectangularReflectionMapping;
  tex.colorSpace = SRGBColorSpace;
  tex.magFilter = LinearFilter;
  tex.minFilter = LinearFilter;
  tex.needsUpdate = true;
  return tex;
}

function buildLabStage(scene: Scene, focus: Vector3, shadows: boolean): void {
  const sky = skyTexture();
  scene.background = sky;
  scene.environment = sky;
  scene.environmentIntensity = 0.8;
  scene.fog = new Fog('#d4e3f1', 45, 140);

  const sun = new DirectionalLight('#fff0d8', 3.2);
  sun.position.set(focus.x - 14, 22, focus.z + 12);
  sun.target.position.copy(focus);
  sun.castShadow = shadows;
  sun.shadow.mapSize.set(2048, 2048);
  sun.shadow.bias = -0.0004;
  sun.shadow.normalBias = 0.02;
  const cam = sun.shadow.camera;
  cam.left = cam.bottom = -17;
  cam.right = cam.top = 17;
  cam.near = 1;
  cam.far = 70;
  scene.add(sun, sun.target, new HemisphereLight('#cfe2ff', '#6f6a4c', 1.1));

  const xz = positionWorld.xz;
  const broad = noiseAt(xz.mul(0.045));
  const slab = noiseAt(xz.mul(0.22));
  const grass = mix(vec3(0.15, 0.26, 0.07), vec3(0.29, 0.37, 0.12), broad.x).mul(slab.z.mul(0.3).add(0.85));
  const stone = mix(vec3(0.46, 0.45, 0.41), vec3(0.58, 0.56, 0.5), slab.y).mul(smoothstep(0.0, 0.06, slab.w).mul(0.35).add(0.65));
  const plaza = smoothstep(13.5, 12.5, xz.length().add(broad.y.sub(0.5).mul(2)));
  const ground = new MeshStandardNodeMaterial({ name: 'lab-ground' });
  ground.colorNode = mix(grass, stone, plaza);
  ground.roughnessNode = mix(float(0.95), float(0.78), plaza);
  const plane = new Mesh(new PlaneGeometry(220, 220), ground);
  plane.rotation.x = -Math.PI / 2;
  plane.receiveShadow = true;
  scene.add(plane);
}

function swarmScript(i: number, visual: () => CharacterVisual): Script {
  const rand = seeded(1000 + i);
  const radius = 3 + rand() * 8;
  const dir = rand() < 0.5 ? 1 : -1;
  const offset = rand() * 7;
  let angle = rand() * Math.PI * 2;
  return (t, a, dt) => {
    angle += (dt * dir * 2.2) / radius;
    const root = visual().root;
    root.position.set(Math.cos(angle) * radius, 0, Math.sin(angle) * radius);
    root.rotation.y = Math.atan2(-Math.sin(angle) * dir, Math.cos(angle) * dir);
    const phase = (t + offset) % 7;
    if (phase < 3.5) {
      setAction(a, 'move', phase);
      a.speed01 = 0.62;
    } else if (phase < 4.5) setCast(a, 'inkling.bite', phase - 3.5);
    else if (phase < 4.8) {
      setAction(a, 'hitstun', phase - 4.5);
      a.hitFlash = Math.max(0, 1 - (phase - 4.5) / 0.12);
    } else if (phase < 5.6) setAction(a, 'stunned', phase - 4.8);
    else setAction(a, 'dead', phase - 5.6);
    a.thunderMarks = Math.floor(radius) % 4;
  };
}

function crowdScript(i: number, visual: () => CharacterVisual): Script {
  const rand = seeded(2000 + i);
  const radius = 2.5 + rand() * 9;
  const dir = rand() < 0.5 ? 1 : -1;
  const offset = rand() * 9;
  let angle = rand() * Math.PI * 2;
  const moves = sequence(
    [
      3,
      (t, a) => {
        setAction(a, 'move', t);
        a.speed01 = 1;
      },
    ],
    cast('sword.basic1'),
    cast('sword.basic2'),
    cast('sword.basic3'),
    cast('thunder.dashSlash'),
    cast('thunder.heavenCall'),
    cast('move.dodge'),
    hit(0.3),
    hold('idle', 0.8),
  );
  return (t, a, dt) => {
    moves(t + offset, a, dt);
    if (a.action === 'move') angle += (dt * dir * 6) / radius;
    const root = visual().root;
    root.position.set(Math.cos(angle) * radius, 0, Math.sin(angle) * radius);
    root.rotation.y = Math.atan2(-Math.sin(angle) * dir, Math.cos(angle) * dir);
  };
}

/** Alternates scene setups and logs the mean frame interval of each (`frames=` per phase after 8 settling frames, two rounds). */
class PhaseTimer {
  private index = -1;
  private count = 0;
  private startedAt = 0;
  private readonly totals = new Map<string, number[]>();
  private readonly draws = new Map<string, number>();
  private readonly order: [string, () => void][];

  constructor(
    private readonly frames: number,
    phases: [string, () => void][],
  ) {
    this.order = [...phases, ...phases];
  }

  start(): void {
    if (this.frames > 0) this.next();
  }

  tick(now: number, drawCalls: number): void {
    if (this.index < 0 || this.index >= this.order.length) return;
    this.count++;
    if (this.count === 8) this.startedAt = now;
    if (this.count < 8 + this.frames) return;
    const [name] = this.order[this.index]!;
    const list = this.totals.get(name) ?? [];
    list.push((now - this.startedAt) / this.frames);
    this.totals.set(name, list);
    this.draws.set(name, drawCalls);
    this.next();
  }

  private next(): void {
    this.index++;
    this.count = 0;
    const phase = this.order[this.index];
    if (phase) {
      phase[1]();
      return;
    }
    this.order[this.order.length - 1]![1]();
    const report = [...this.totals].map(([name, ms]) => `${name}=${ms.map((m) => m.toFixed(1)).join('/')} (${this.draws.get(name)} draws)`);
    console.info(`[enemies-lab] frame ms (${this.frames} frames, 2 rounds) ${report.join(' ')}`);
  }
}

async function main(): Promise<void> {
  const container = document.getElementById('app')!;
  const hud = document.getElementById('hud')!;
  const quality = detectQuality();
  if (q.get('bloom') === '0') quality.postProcessing = false;
  const scene = new Scene();
  const camera = new PerspectiveCamera(num('fov', 38), container.clientWidth / container.clientHeight, 0.3, 600);
  const gfx = await createRenderer({ container, quality, scene, camera });
  gfx.renderer.shadowMap.enabled = q.get('shadows') !== '0';
  gfx.renderer.toneMappingExposure = num('exposure', 1);
  LOD_TUNING.farFraction = num('lod', LOD_TUNING.farFraction);

  const mode = q.get('mode') ?? (q.has('kind') ? 'single' : 'grid');
  const showTags = q.get('labels') !== '0' && (mode === 'grid' || mode === 'hero' || mode === 'poses' || mode === 'grip');
  const defs =
    mode === 'single'
      ? [singleStation()]
      : mode === 'grid'
        ? gridStations()
        : mode === 'hero'
          ? heroStations()
          : mode === 'poses'
            ? poseStations()
            : [];
  const stations: Station[] = [];
  const add = (d: Omit<Station, 'visual' | 'tag'>) => {
    const visual = d.kind === 'cultivator' ? createCultivator() : createEnemyVisual(d.kind);
    visual.root.position.copy(d.pos);
    visual.root.rotation.y = d.yaw + (num('face', 0) * Math.PI) / 180;
    scene.add(visual.root);
    let tag: HTMLDivElement | null = null;
    if (showTags) {
      tag = document.createElement('div');
      tag.className = 'tag';
      tag.textContent = d.label;
      document.body.appendChild(tag);
    }
    const s = { ...d, visual, tag };
    stations.push(s);
    return s;
  };
  defs.forEach(add);

  if (mode === 'grip') {
    const turns: [string, Quaternion][] = [
      ['+Z', new Quaternion().setFromEuler(new Euler(Math.PI / 2, 0, 0))],
      ['-Z', new Quaternion().setFromEuler(new Euler(-Math.PI / 2, 0, 0))],
      ['+X', new Quaternion().setFromEuler(new Euler(0, 0, -Math.PI / 2))],
      ['-X', new Quaternion().setFromEuler(new Euler(0, 0, Math.PI / 2))],
    ];
    const poses: [string, Script][] = [
      ['basic1 hit', (_t, a) => setCast(a, 'sword.basic1', (getSkill('sword.basic1')?.activeFromTick ?? 4) / TICK)],
      [q.get('pose2') ?? 'drawn idle', q.has('skill2') ? (_t, a) => setCast(a, q.get('skill2') as SkillId, num('at2', 0.2)) : (t, a) => (t % 1.5 < 0.06 ? setAction(a, 'hitstun', t % 1.5) : setAction(a, 'idle', t))],
    ];
    void loadCultivatorTemplate().then((tpl) => {
      turns.forEach(([name, rot], i) => {
        poses.forEach(([label, script], j) => {
          const grip = new Matrix4().compose(new Vector3(0, num('gy', 0.085), 0), rot, new Vector3(1, 1, 1));
          const visual = createSkinnedCultivator(tpl, grip);
          const pos = new Vector3((i - 1.5) * 2.2, 0, (j - 0.5) * 2.6);
          visual.root.position.copy(pos);
          visual.root.rotation.y = (num('face', 0) * Math.PI) / 180;
          scene.add(visual.root);
          const tag = document.createElement('div');
          tag.className = 'tag';
          tag.textContent = `${name} · ${label}`;
          document.body.appendChild(tag);
          stations.push({ kind: 'cultivator', pos, yaw: 0, label, script, visual, tag });
        });
      });
    });
  }

  if (mode === 'swarm') {
    const n = num('n', 40);
    for (let i = 0; i < n; i++) {
      let st: Station | null = null;
      st = add({ kind: 'inkling', pos: new Vector3(), yaw: 0, label: '', script: swarmScript(i, () => st!.visual) });
    }
    for (let i = 0; i < num('golems', 1); i++) add({ kind: 'stoneGolem', pos: new Vector3(4 * i, 0, -2), yaw: 0, label: '', script: idle });
  }

  if (mode === 'crowd') {
    const n = num('n', 30);
    for (let i = 0; i < n; i++) {
      let st: Station | null = null;
      st = add({ kind: 'cultivator', pos: new Vector3(), yaw: 0, label: '', script: crowdScript(i, () => st!.visual) });
    }
  }

  const kind = q.get('kind');
  const focusY = { stoneGolem: 1.5, cultivator: 1.0 }[kind ?? ''] ?? 0.5;
  const target = new Vector3(0, num('ty', mode === 'single' ? focusY : 0.6), mode === 'grid' ? -0.2 : 0);
  const pitch = (num('pitch', 40) * Math.PI) / 180;
  const singleDist = { stoneGolem: 9, cultivator: 5 }[kind ?? ''] ?? 4;
  const dist = num('dist', mode === 'single' ? singleDist : mode === 'swarm' || mode === 'crowd' ? 26 : mode === 'hero' ? 16.6 : mode === 'poses' ? 13 : mode === 'grip' ? 8 : 20);
  camera.position.set(target.x, target.y + Math.sin(pitch) * dist, target.z + Math.cos(pitch) * dist);
  camera.lookAt(target);
  buildLabStage(scene, target, gfx.renderer.shadowMap.enabled);

  const anim = blank();
  let clock = 0;
  const step = (dt: number) => {
    clock += dt;
    for (const s of stations) {
      Object.assign(anim, blank());
      s.script(clock, anim, dt);
      s.visual.update(dt, anim);
    }
  };

  const preroll = num('t', 2);
  for (let t = 0; t < preroll; t += 1 / 60) step(1 / 60);

  const freeze = q.get('freeze') === '1';
  let last = performance.now();
  let frame = 0;
  const measure = q.get('measure') === '1';
  let measureFrame = Infinity;
  void loadCultivatorTemplate()
    .catch(() => null)
    .then(() => {
      measureFrame = frame + 8;
    });
  const setCreaturesVisible = (on: boolean) => {
    for (const s of stations) s.visual.root.visible = on;
  };
  const budget = { ...OUTLINE_BUDGET, nearest: num('outlines', OUTLINE_BUDGET.nearest) };
  Object.assign(OUTLINE_BUDGET, budget);
  const outlines = (nearest: number, elites: boolean) => () => {
    setCreaturesVisible(true);
    Object.assign(OUTLINE_BUDGET, { nearest, elites });
  };
  const timer = new PhaseTimer(num('frames', 0), [
    ['empty', () => setCreaturesVisible(false)],
    ['no-outline', outlines(0, false)],
    ['all-outlined', outlines(999, true)],
    [`budget-${budget.nearest}`, outlines(budget.nearest, true)],
  ]);
  let baseline = 0;
  let enemyCalls = 0;
  let fpsFrames = 0;
  let fpsTime = 0;
  let fps = 0;
  let updateMs = 0;
  const projected = new Vector3();
  gfx.renderer.setAnimationLoop((now: number) => {
    const dt = Math.min(0.05, (now - last) / 1000);
    last = now;
    frame++;
    fpsFrames++;
    fpsTime += dt;
    if (fpsTime > 1) {
      fps = fpsFrames / fpsTime;
      fpsFrames = 0;
      fpsTime = 0;
    }
    if (!freeze) {
      const t0 = performance.now();
      step(dt);
      updateMs += (performance.now() - t0 - updateMs) * 0.05;
    }
    const measuring = measure && frame === measureFrame;
    if (measuring) for (const s of stations) s.visual.root.visible = false;
    gfx.render();
    const info = gfx.renderer.info.render;
    if (measuring) {
      baseline = info.drawCalls;
      for (const s of stations) s.visual.root.visible = true;
    } else if (measure && frame === measureFrame + 1) {
      enemyCalls = info.drawCalls - baseline;
      console.info(`[enemies-lab] creatures=${stations.length} drawCalls=${enemyCalls} total=${info.drawCalls} triangles=${info.triangles}`);
      const perKind = new Map<string, number>();
      for (const st of stations) {
        if (perKind.has(st.kind)) continue;
        let tris = 0;
        st.visual.root.traverse((o) => {
          const g = (o as Mesh).geometry;
          if (g) tris += (g.index ? g.index.count : g.getAttribute('position').count) / 3;
        });
        perKind.set(st.kind, Math.round(tris));
      }
      console.info(`[enemies-lab] triangles per kind ${JSON.stringify(Object.fromEntries(perKind))}`);
      const levels = { near: 0, far: 0 };
      for (const st of stations)
        st.visual.root.traverse((o) => {
          if (o.visible && o.name === BODY_NAME) levels.near++;
          if (o.visible && o.name === `${BODY_NAME}-lod`) levels.far++;
        });
      console.info(`[enemies-lab] hero LOD ${JSON.stringify(levels)}`);
      void loadCultivatorTemplate().then((tpl) => console.info(`[enemies-lab] skinned cultivator triangles=${tpl.triangles}`));
      const t0 = performance.now();
      for (let i = 0; i < 60; i++) step(1 / 60);
      const perFrame = (performance.now() - t0) / 60;
      console.info(`[enemies-lab] update cost ${perFrame.toFixed(2)} ms per frame, ${(perFrame / Math.max(1, stations.length)).toFixed(3)} ms per creature`);
      timer.start();
    } else timer.tick(now, info.drawCalls);
    if (showTags) {
      for (const s of stations) {
        projected.copy(s.pos).project(camera);
        s.tag!.style.left = `${((projected.x + 1) / 2) * innerWidth}px`;
        s.tag!.style.top = `${((1 - projected.y) / 2) * innerHeight + 6}px`;
      }
    }
    hud.textContent =
      `${gfx.backend} · ${quality.tier} · ${mode} · ${stations.length} enemies\n` +
      `draw calls ${info.drawCalls} (enemies ${enemyCalls}, ${stations.length ? (enemyCalls / stations.length).toFixed(2) : 0}/enemy)\n` +
      `triangles ${info.triangles} · ${fps.toFixed(0)} fps · update ${updateMs.toFixed(2)} ms`;
  });
}

void main();
