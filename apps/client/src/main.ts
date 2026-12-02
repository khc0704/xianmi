// Bootstrap. Owned by the director: wires the modules together through their contracts.
// Each module's internals belong to its owning team (see CLAUDE.md "Module ownership").
import './style.css';
import { Scene } from 'three/webgpu';
import { detectQuality } from './platform/quality';
import { createRenderer } from './render/renderer';
import { buildScenery } from './render/scenery';
import { createCultivator } from './render/characters';
import { createFollowCamera } from './game/camera';
import { createInput } from './input/input';
import { createHud } from './ui/hud';
import { Game } from './game/game';
import { createNetSessionFromUrl } from './game/online';

async function boot(): Promise<void> {
  const container = document.getElementById('app');
  if (!container) throw new Error('#app element not found');

  const quality = detectQuality();
  const scene = new Scene();
  const camera = createFollowCamera(container.clientWidth / container.clientHeight);
  const gfx = await createRenderer({ container, quality, scene, camera: camera.camera });
  const scenery = buildScenery(scene, quality);
  const player = createCultivator();
  scene.add(player.root);
  const input = createInput(container, quality);
  const hud = createHud(container, { backend: gfx.backend, quality });

  const net = createNetSessionFromUrl();
  net?.connect();
  const game = new Game({
    container,
    gfx,
    scene,
    scenery,
    camera,
    player,
    input,
    hud,
    quality,
    net,
  });
  game.start();
}

boot().catch((err: unknown) => {
  console.error(err);
  const el = document.createElement('div');
  el.className = 'boot-error';
  el.textContent = `仙覓無法啟動 / Failed to start\n\n${err instanceof Error ? err.message : String(err)}`;
  document.body.appendChild(el);
});
