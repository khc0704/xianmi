// Look-dev harness (not in the game build). URL params: docs/tech/rendering.md.
import { PerspectiveCamera, Scene, Vector3 } from 'three/webgpu';
import { detectQuality } from '../../platform/quality';
import { createRenderer } from '../renderer';
import { buildScenery } from '../scenery';
import { createCultivator } from '../characters';

const q = new URLSearchParams(location.search);
const num = (k: string, d: number) => (q.has(k) ? Number(q.get(k)) : d);

async function main(): Promise<void> {
  const container = document.getElementById('app')!;
  const quality = detectQuality();
  const scene = new Scene();
  const camera = new PerspectiveCamera(35, container.clientWidth / container.clientHeight, 0.1, 800);
  const gfx = await createRenderer({ container, quality, scene, camera });
  const scenery = q.get('scenery') === '0' ? null : buildScenery(scene, quality);
  Object.assign(window, { __lookdev: { scene } });
  const ch = createCultivator();
  scene.add(ch.root);
  const [ax, az] = (q.get('at') ?? '0,0').split(',').map(Number);
  const fly = q.get('fly') === '1';
  ch.root.position.set(ax ?? 0, fly ? num('alt', 1.2) : 0, az ?? 0);
  ch.root.rotation.y = (num('yaw', 0) * Math.PI) / 180;
  const speed = num('speed', 0);
  const camMode = q.get('cam');
  const game = camMode === 'game' || camMode === 'flight';
  const pitch = ((game ? 40 : num('pitch', 20)) * Math.PI) / 180;
  const dist = camMode === 'flight' ? 16.3 * 1.35 : game ? 16.3 : num('dist', 4.5);
  if (game) {
    camera.fov = 38;
    camera.near = 0.5;
    camera.far = 600;
    camera.updateProjectionMatrix();
  }
  const target = new Vector3(ch.root.position.x, ch.root.position.y * 0.85 + 1.0, ch.root.position.z);
  camera.position.set(target.x, target.y + Math.sin(pitch) * dist, target.z + Math.cos(pitch) * dist);
  const vec = (k: string) => q.get(k)?.split(',').map(Number) as [number, number, number] | undefined;
  const eye = vec('eye');
  const look = vec('look');
  if (eye) camera.position.set(...eye);
  if (look) target.set(...look);
  if (eye || look) camera.far = 900;
  camera.updateProjectionMatrix();
  camera.lookAt(target);

  const preroll = num('t', 1.5);
  for (let t = 0; t < preroll; t += 1 / 60) ch.update(1 / 60, { speed01: speed, flying: fly });

  let last = performance.now();
  let frame = 0;
  gfx.renderer.setAnimationLoop((now: number) => {
    const dt = Math.min(0.05, (now - last) / 1000);
    last = now;
    if (q.get('freeze') !== '1') ch.update(dt, { speed01: speed, flying: fly });
    scenery?.update(dt, new Vector3(target.x, 0, target.z));
    gfx.render();
    if (++frame === 10 || frame === 45) {
      const { drawCalls, triangles } = gfx.renderer.info.render;
      console.info(`[lookdev] frame=${frame} tier=${quality.tier} drawCalls=${drawCalls} triangles=${triangles}`);
    }
  });
}

void main();
