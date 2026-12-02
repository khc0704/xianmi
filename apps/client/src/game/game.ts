// Game loop: fixed-tick simulation (shared/movement) + interpolated rendering.
// Owner: gameplay engineer.
import { Vector3, type Scene } from 'three/webgpu';
import { createMovementState, stepMovement, type MovementState } from '@xianmi/shared';
import type { Gfx } from '../render/renderer';
import type { Scenery } from '../render/scenery';
import type { CharacterVisual } from '../render/characters';
import type { FollowCamera } from './camera';
import type { InputSource } from '../input/input';
import type { Hud } from '../ui/hud';

export interface GameDeps {
  container: HTMLElement;
  gfx: Gfx;
  scene: Scene;
  scenery: Scenery;
  camera: FollowCamera;
  player: CharacterVisual;
  input: InputSource;
  hud: Hud;
}

/** STUB — variable-step loop; replace with fixed tick + interpolation. */
export class Game {
  private state: MovementState = createMovementState();
  private last = 0;
  private readonly target = new Vector3();

  constructor(private readonly deps: GameDeps) {}

  start(): void {
    const { container, gfx, camera } = this.deps;
    window.addEventListener('resize', () => {
      gfx.resize(container.clientWidth, container.clientHeight);
      camera.setAspect(container.clientWidth / container.clientHeight);
    });
    this.last = performance.now();
    gfx.renderer.setAnimationLoop((now: number) => this.frame(now));
  }

  private frame(now: number): void {
    const dt = Math.min((now - this.last) / 1000, 0.1);
    this.last = now;
    const { input, player, camera, scenery, gfx, hud } = this.deps;
    const f = input.poll();
    // Fixed camera yaw: screen up = world -Z, screen right = world +X.
    this.state = stepMovement(
      this.state,
      { moveX: f.moveX, moveZ: -f.moveY, toggleFlight: f.toggleFlight },
      dt,
    );
    player.root.position.set(this.state.x, this.state.altitude, this.state.z);
    player.root.rotation.y = this.state.facing;
    player.update(dt, {
      speed01: Math.min(1, Math.hypot(f.moveX, f.moveY)),
      flying: this.state.mode === 'flight',
    });
    this.target.set(this.state.x, 0, this.state.z);
    camera.update(dt, this.target);
    scenery.update(dt, camera.focus);
    hud.update(dt, { mode: this.state.mode });
    gfx.render();
  }
}
