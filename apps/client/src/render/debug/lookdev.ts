// Look-dev harness (not in the game build). URL params: docs/tech/rendering.md §9 (scene) and docs/tech/toon.md §8 (characters).
import { Group, PerspectiveCamera, Scene, Vector3, type Object3D } from 'three/webgpu';
import { detectQuality } from '../../platform/quality';
import { createRenderer } from '../renderer';
import { buildScenery } from '../scenery';
import { createCultivator, type CharacterAnimState, type CharacterVisual } from '../characters';
import { heroFromUrl, loadCultivatorTemplate, type HeroChoice } from '../character-skinned-assets';
import { createSkinnedCultivator } from '../character-skinned';
import { TOON_KNOBS, setGroupLook, type GroupLook, type ToonGroup } from '../toon-material';
import { loadStaticToon } from '../toon-lookdev';

const q = new URLSearchParams(location.search);
const num = (k: string, d: number) => (q.has(k) ? Number(q.get(k)) : d);

for (const [key, value] of q) {
  const knob = /^k\.(\w+)$/.exec(key)?.[1] as keyof typeof TOON_KNOBS | undefined;
  if (knob && knob in TOON_KNOBS) TOON_KNOBS[knob].value = Number(value);
  const look = /^g\.(\w+)\.(\w+)$/.exec(key);
  if (look) setGroupLook(look[1] as ToonGroup, { [look[2] as keyof GroupLook]: look[2] === 'shade' ? value : Number(value) });
}

type Frame = 'portrait' | 'body' | 'game' | 'flight' | 'free';

interface Shot {
  fov: number;
  pitch: number;
  dist: number;
  height: number;
}

const SHOTS: Record<Exclude<Frame, 'free'>, Shot> = {
  portrait: { fov: 22, pitch: 4, dist: 1.05, height: 1.62 },
  body: { fov: 30, pitch: 8, dist: 4.4, height: 0.98 },
  game: { fov: 38, pitch: 40, dist: 16.3, height: 1.0 },
  flight: { fov: 38, pitch: 40, dist: 16.3 * 1.35, height: 1.0 },
};

function initialFrame(): Frame {
  const f = q.get('frame') ?? q.get('cam');
  return f === 'portrait' || f === 'body' || f === 'game' || f === 'flight' ? f : 'free';
}

interface Actor {
  root: Group;
  update(dt: number, anim: CharacterAnimState): void;
}

async function spawnHero(choice: HeroChoice): Promise<CharacterVisual> {
  if (!choice.file) return createCultivator();
  const tpl = await loadCultivatorTemplate(choice);
  return createSkinnedCultivator(tpl);
}

async function spawnRealistic(file: string | null): Promise<CharacterVisual> {
  const tpl = await loadCultivatorTemplate({ file, toon: false }).catch(() => null);
  return createSkinnedCultivator(tpl && !tpl.outline ? tpl : await loadCultivatorTemplate({ file: 'lead', toon: false }));
}

async function main(): Promise<void> {
  const container = document.getElementById('app')!;
  const quality = detectQuality();
  const scene = new Scene();
  const camera = new PerspectiveCamera(35, container.clientWidth / container.clientHeight, 0.05, 800);
  const gfx = await createRenderer({ container, quality, scene, camera });
  const scenery = q.get('scenery') === '0' ? null : buildScenery(scene, quality);
  for (const [key, value] of q) {
    const knob = /^post\.(\w+)$/.exec(key)?.[1];
    const post = gfx.post as Record<string, { value: number } | undefined> | null;
    if (knob && post?.[knob]) post[knob].value = Number(value);
  }
  Object.assign(window, { __lookdev: { scene, knobs: TOON_KNOBS } });

  const [ax, az] = (q.get('at') ?? '0,0').split(',').map(Number);
  const fly = q.get('fly') === '1';
  const speed = num('speed', 0);
  const anim: CharacterAnimState = { speed01: speed, flying: fly };
  const home = new Vector3(ax ?? 0, fly ? num('alt', 1.2) : 0, az ?? 0);
  const yaw = (num('yaw', 0) * Math.PI) / 180;

  const choice = heroFromUrl();
  const compare = q.get('compare') === '1' && choice.file !== null;
  const vrm = q.get('vrm');
  const actors: Actor[] = [];
  const variants: Object3D[] = [];
  const place = (a: Actor, offsetX: number) => {
    a.root.position.copy(home).add(new Vector3(offsetX, 0, 0));
    a.root.rotation.y = yaw;
    scene.add(a.root);
    actors.push(a);
    return a;
  };
  if (vrm) {
    const toon = await loadStaticToon(vrm);
    place({ root: toon, update: () => {} }, 0);
  } else if (compare) {
    const gap = num('gap', 0.85);
    const [pbr, toon] = await Promise.all([spawnRealistic(q.get('before') ?? choice.file), spawnHero({ ...choice, toon: true })]);
    place(pbr, -gap / 2);
    place(toon, gap / 2);
  } else if (choice.file) {
    const alternate = choice.toon ? spawnRealistic(choice.file) : spawnHero({ ...choice, toon: true });
    const [main, other] = await Promise.all([spawnHero(choice), alternate.catch(() => null)]);
    place(main, 0);
    if (other) {
      place(other, 0).root.visible = false;
      variants.push(main.root, other.root);
    }
  } else place(createCultivator(), 0);

  let frame = initialFrame();
  const target = new Vector3();
  const aim = () => {
    const eye = q.get('eye')?.split(',').map(Number) as [number, number, number] | undefined;
    const look = q.get('look')?.split(',').map(Number) as [number, number, number] | undefined;
    if (frame === 'free') {
      const pitch = (num('pitch', 20) * Math.PI) / 180;
      const dist = num('dist', 4.5);
      target.set(home.x, home.y * 0.85 + num('ty', 1.0), home.z);
      camera.fov = num('fov', 35);
      camera.position.set(target.x, target.y + Math.sin(pitch) * dist, target.z + Math.cos(pitch) * dist);
      if (eye) camera.position.set(...eye);
      if (look) target.set(...look);
    } else {
      const s = SHOTS[frame];
      const pitch = (num('pitch', s.pitch) * Math.PI) / 180;
      const dist = num('dist', s.dist);
      target.set(home.x, home.y * 0.85 + num('ty', s.height), home.z);
      camera.fov = num('fov', s.fov);
      camera.position.set(target.x, target.y + Math.sin(pitch) * dist, target.z + Math.cos(pitch) * dist);
    }
    camera.near = frame === 'game' || frame === 'flight' ? 0.5 : 0.05;
    camera.far = eye || look ? 900 : 600;
    camera.updateProjectionMatrix();
    camera.lookAt(target);
  };
  aim();

  const move = num('move', 0);
  const spin = (num('spin', 0) * Math.PI) / 180;
  const sway = 1.5;
  let clock = 0;
  const step = (dt: number) => {
    clock += dt;
    if (move) {
      const x = sway * Math.sin((clock * move) / sway);
      const v = move * Math.cos((clock * move) / sway);
      anim.speed01 = Math.min(1, Math.abs(v) / 5.9);
      for (const a of actors) {
        a.root.position.x = home.x + x;
        a.root.rotation.y = v >= 0 ? Math.PI / 2 : -Math.PI / 2;
      }
    }
    if (spin) for (const a of actors) a.root.rotation.y = yaw + spin * clock;
    for (const a of actors) a.update(dt, anim);
  };
  const preroll = num('t', 1.5);
  for (let t = 0; t < preroll; t += 1 / 60) step(1 / 60);

  addEventListener('keydown', (e) => {
    if (e.code === 'KeyT' && variants.length === 2) for (const v of variants) v.visible = !v.visible;
    if (e.code === 'KeyO') TOON_KNOBS.outlinePixels.value = TOON_KNOBS.outlinePixels.value > 0 ? 0 : 1.5;
    const frames: Record<string, Frame> = { Digit1: 'portrait', Digit2: 'body', Digit3: 'game' };
    if (frames[e.code]) {
      frame = frames[e.code]!;
      aim();
    }
  });

  const meter = q.get('measure') === '1' ? createMeter(gfx, actors.map((a) => a.root), variants) : null;
  let last = performance.now();
  let count = 0;
  gfx.renderer.setAnimationLoop((now: number) => {
    const dt = Math.min(0.05, (now - last) / 1000);
    last = now;
    if (q.get('freeze') !== '1') step(dt);
    scenery?.update(dt, new Vector3(target.x, 0, target.z));
    if (meter) meter(count);
    else gfx.render();
    if (++count === 10 || count === 45) {
      const { drawCalls, triangles } = gfx.renderer.info.render;
      console.info(`[lookdev] frame=${count} tier=${quality.tier} drawCalls=${drawCalls} triangles=${triangles}`);
    }
  });
}

interface Gfx {
  renderer: { info: { render: { drawCalls: number; triangles: number } }; backend: unknown };
  render(): void;
}

function createMeter(gfx: Gfx, roots: Object3D[], variants: Object3D[]): (frame: number) => void {
  const gl = (gfx.renderer.backend as { gl?: WebGL2RenderingContext }).gl;
  const configs: (Object3D | null)[] = [null, ...(variants.length ? variants : roots)];
  const warmup = num('warmup', 30);
  const span = num('frames', 20);
  const totals = configs.map(() => ({ ms: 0, n: 0, drawCalls: 0, triangles: 0 }));
  return (frame) => {
    const k = Math.floor((frame - warmup) / span);
    const config = frame < warmup ? 0 : k % configs.length;
    for (const r of roots) r.visible = configs[config] === r;
    const t0 = performance.now();
    gfx.render();
    gl?.finish();
    const t = totals[config]!;
    if (frame >= warmup && (frame - warmup) % span > 2) {
      t.ms += performance.now() - t0;
      t.n++;
      t.drawCalls = gfx.renderer.info.render.drawCalls;
      t.triangles = gfx.renderer.info.render.triangles;
    }
    if (frame === warmup + span * configs.length * 2) {
      const base = totals[0]!;
      const avg = (x: { ms: number; n: number }) => x.ms / Math.max(1, x.n);
      const rows = totals.slice(1).map((x, i) => ({
        variant: i,
        drawCalls: x.drawCalls - base.drawCalls,
        triangles: x.triangles - base.triangles,
        ms: +(avg(x) - avg(base)).toFixed(2),
      }));
      console.info(`[lookdev] measure empty=${JSON.stringify({ ...base, ms: +avg(base).toFixed(2) })} heroes=${JSON.stringify(rows)}`);
    }
  };
}

void main();
