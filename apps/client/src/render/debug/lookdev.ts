// Look-dev harness for the render team (not part of the game build).
// Open /src/render/debug/lookdev.html?backend=webgl2 on the dev server. URL params:
//   fly=1          character in flight pose (御劍)      speed=0..1   movement speed
//   yaw=deg        character facing                    dist=m       camera distance (default 4.5)
//   pitch=deg      camera pitch (default 20)           at=x,z       character position
//   t=s            seconds of animation to simulate before the first frame (e.g. mid take-off)
//   scenery=0      character only on paper
//   cam=game       emulate the gameplay follow camera (pitch 50°, 20 m, FOV 40°) at `at`
//   cam=flight     emulate the flight camera (pitch 55°, 27 m)
import { PerspectiveCamera, Scene, Vector3 } from 'three/webgpu';
import { detectQuality } from '../../platform/quality';
import { createRenderer } from '../renderer';
import { buildScenery } from '../scenery';
import { createCultivator } from '../characters';
import { paperColor } from '../palette';

const q = new URLSearchParams(location.search);
const num = (k: string, d: number) => (q.has(k) ? Number(q.get(k)) : d);

async function main(): Promise<void> {
  const container = document.getElementById('app')!;
  const quality = detectQuality();
  const scene = new Scene();
  const camera = new PerspectiveCamera(35, container.clientWidth / container.clientHeight, 0.1, 800);
  const gfx = await createRenderer({ container, quality, scene, camera });
  const scenery = q.get('scenery') === '0' ? null : buildScenery(scene, quality);
  const ch = createCultivator();
  scene.add(ch.root);
  const [ax, az] = (q.get('at') ?? '0,0').split(',').map(Number);
  const fly = q.get('fly') === '1';
  ch.root.position.set(ax ?? 0, fly ? num('alt', 1.2) : 0, az ?? 0);
  ch.root.rotation.y = (num('yaw', 0) * Math.PI) / 180;
  const speed = num('speed', 0);
  const camMode = q.get('cam');
  const game = camMode === 'game' || camMode === 'flight';
  const pitch = ((camMode === 'flight' ? 55 : game ? 50 : num('pitch', 20)) * Math.PI) / 180;
  const dist = camMode === 'flight' ? 27 : game ? 20 : num('dist', 4.5);
  if (game) {
    camera.fov = 40;
    camera.near = 0.5;
    camera.far = 600;
    camera.updateProjectionMatrix();
  }
  const target = new Vector3(ch.root.position.x, ch.root.position.y * 0.85 + 1.0, ch.root.position.z);
  camera.position.set(target.x, target.y + Math.sin(pitch) * dist, target.z + Math.cos(pitch) * dist);
  camera.lookAt(target);
  scene.background ??= paperColor;

  // Pre-roll animation so poses/transitions can be captured deterministically.
  const preroll = num('t', 1.5);
  for (let t = 0; t < preroll; t += 1 / 60) ch.update(1 / 60, { speed01: speed, flying: fly });

  let last = performance.now();
  gfx.renderer.setAnimationLoop((now: number) => {
    const dt = Math.min(0.05, (now - last) / 1000);
    last = now;
    if (q.get('freeze') !== '1') ch.update(dt, { speed01: speed, flying: fly });
    scenery?.update(dt, new Vector3(target.x, 0, target.z));
    gfx.render();
  });
}

void main();
