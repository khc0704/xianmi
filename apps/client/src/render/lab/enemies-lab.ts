// Creature lab (dev only, not in the game build): /lab/enemies.html?backend=webgl2
// Parameters are documented in docs/tech/creatures.md §Lab. Lighting here is a temporary stand-in
// until the world renderer (technical artist #1) provides sun, sky and post.
import {
  ACESFilmicToneMapping,
  Color,
  DataTexture,
  DirectionalLight,
  EquirectangularReflectionMapping,
  Fog,
  HemisphereLight,
  Mesh,
  MeshStandardNodeMaterial,
  PCFSoftShadowMap,
  PerspectiveCamera,
  PlaneGeometry,
  RenderPipeline,
  RGBAFormat,
  Scene,
  SRGBColorSpace,
  Vector3,
  WebGPURenderer,
} from 'three/webgpu';
import { emissive, mix, mrt, output, pass, positionWorld, vec3 } from 'three/tsl';
import { bloom } from 'three/addons/tsl/display/BloomNode.js';
import {
  getSkill,
  skillPhaseAt,
  type ActionState,
  type EnemyKind,
  type SkillId,
} from '@xianmi/shared';
import { detectQuality } from '../../platform/quality';
import { noiseAt } from '../character-material';
import type { CharacterVisual } from '../characters';
import type { CombatAnimState } from '../combat-anim';
import { createEnemyVisual } from '../enemies';

const q = new URLSearchParams(location.search);
const num = (k: string, d: number) => (q.has(k) ? Number(q.get(k)) : d);
const TICK = 30;

type Script = (t: number, a: CombatAnimState, dt: number) => void;

interface Station {
  kind: EnemyKind;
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

function singleStation(): Omit<Station, 'visual' | 'tag'> {
  const kind = (q.get('kind') === 'stoneGolem' ? 'stoneGolem' : 'inkling') as EnemyKind;
  const action = (q.get('action') ?? 'idle') as ActionState;
  const skill = q.get('skill') ?? undefined;
  const at = num('at', 0);
  const patch: Partial<CombatAnimState> = {
    thunderMarks: num('marks', 0),
    hp01: num('hp', 1),
    hitFlash: num('flash', 0),
    speed01: num('speed', 0),
  };
  return {
    kind,
    pos: new Vector3(0, 0, 0),
    yaw: (num('yaw', 0) * Math.PI) / 180,
    label: '',
    script: (t, a) => {
      const time = q.has('at') ? at : t;
      if (action === 'cast' && skill) setCast(a, skill, time);
      else setAction(a, action, time);
      Object.assign(a, patch);
    },
  };
}

function swarmScript(i: number, visual: () => CharacterVisual): Script {
  const rand = rng(1000 + i);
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

async function main(): Promise<void> {
  const container = document.getElementById('app')!;
  const hud = document.getElementById('hud')!;
  const quality = detectQuality();
  const scene = new Scene();
  const camera = new PerspectiveCamera(num('fov', 40), container.clientWidth / container.clientHeight, 0.3, 600);
  const gfx = await createRenderer({ container, quality, scene, camera });
  const scenery = q.get('scenery') === '0' ? null : buildScenery(scene, quality);
  scene.background ??= paperColor;

  const mode = q.get('mode') ?? (q.has('kind') ? 'single' : 'grid');
  const showTags = q.get('labels') !== '0' && mode === 'grid';
  const defs = mode === 'single' ? [singleStation()] : mode === 'grid' ? gridStations() : [];
  const stations: Station[] = [];
  const add = (d: Omit<Station, 'visual' | 'tag'>) => {
    const visual = createEnemyVisual(d.kind);
    visual.root.position.copy(d.pos);
    visual.root.rotation.y = d.yaw;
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

  if (mode === 'swarm') {
    const n = num('n', 40);
    for (let i = 0; i < n; i++) {
      let st: Station | null = null;
      st = add({ kind: 'inkling', pos: new Vector3(), yaw: 0, label: '', script: swarmScript(i, () => st!.visual) });
    }
    for (let i = 0; i < num('golems', 1); i++) add({ kind: 'stoneGolem', pos: new Vector3(4 * i, 0, -2), yaw: 0, label: '', script: idle });
  }

  const target = new Vector3(0, mode === 'single' ? (q.get('kind') === 'stoneGolem' ? 1.5 : 0.5) : 0.6, mode === 'grid' ? -0.2 : 0);
  const pitch = (num('pitch', 50) * Math.PI) / 180;
  const dist = num('dist', mode === 'single' ? (q.get('kind') === 'stoneGolem' ? 9 : 4) : mode === 'swarm' ? 26 : 20);
  camera.position.set(target.x, target.y + Math.sin(pitch) * dist, target.z + Math.cos(pitch) * dist);
  camera.lookAt(target);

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
  let baseline = -1;
  let enemyCalls = 0;
  let fpsFrames = 0;
  let fpsTime = 0;
  let fps = 0;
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
    if (!freeze) step(dt);
    scenery?.update(dt, new Vector3(target.x, 0, target.z));
    const measuring = frame === 8;
    if (measuring) for (const s of stations) s.visual.root.visible = false;
    gfx.render();
    const info = gfx.renderer.info.render;
    if (measuring) {
      baseline = info.drawCalls;
      for (const s of stations) s.visual.root.visible = true;
    } else if (frame === 9) {
      enemyCalls = info.drawCalls - baseline;
      console.info(`[enemies-lab] enemies=${stations.length} enemyDrawCalls=${enemyCalls} total=${info.drawCalls}`);
    }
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
      `triangles ${info.triangles} · ${fps.toFixed(0)} fps`;
  });
}

void main();
