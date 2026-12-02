// Game loop: fixed-tick simulation (shared/movement) + interpolated rendering.
// Owner: gameplay engineer.
import { Vector3, type Scene } from 'three/webgpu';
import {
  MOVEMENT,
  MOVEMENT_DT,
  createMovementState,
  isAirborne,
  maxPlanarSpeed,
  stepMovement,
  type MovementState,
} from '@xianmi/shared';
import type { Gfx } from '../render/renderer';
import type { Scenery } from '../render/scenery';
import type { CharacterVisual } from '../render/characters';
import type { CameraHint, FollowCamera } from './camera';
import type { InputFrame, InputSource } from '../input/input';
import type { Hud } from '../ui/hud';
import { EdgeLatch, FixedStepClock, interpolate } from './sim-clock';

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

/** Dev-only debug hook (`window.__xianmi`), used by automated browser checks. */
export interface XianmiDebugHook {
  readonly state: MovementState;
  readonly ticks: number;
  readonly frames: number;
  readonly lastInput: InputFrame | null;
  /** Camera world position (includes shake), for automated checks. */
  readonly cameraPosition: { x: number; y: number; z: number };
  shake(intensity: number, durationSec: number): void;
}

export class Game {
  private prev: MovementState = createMovementState();
  private curr: MovementState = createMovementState();
  private readonly clock = new FixedStepClock(MOVEMENT_DT);
  /** Flight toggles latched until a sim tick consumes them. */
  private readonly flightToggle = new EdgeLatch();
  private last = 0;
  /** Next frame re-anchors the clock instead of measuring a (possibly huge) gap. */
  private resync = true;
  private paused = false;
  /** Latest world-space movement intent; held between polls and reused by every tick. */
  private moveX = 0;
  private moveZ = 0;
  private lastInput: InputFrame | null = null;
  private tickCount = 0;
  private frameCount = 0;
  private wasAirborne = false;
  private readonly target = new Vector3();
  private readonly hint: CameraHint = { velocityX: 0, velocityZ: 0, flight01: 0 };
  private readonly cleanup: Array<() => void> = [];

  constructor(private readonly deps: GameDeps) {}

  start(): void {
    const { container, gfx, camera } = this.deps;
    const onResize = () => {
      const w = container.clientWidth;
      const h = container.clientHeight;
      if (w <= 0 || h <= 0) return;
      gfx.resize(w, h);
      camera.setAspect(w / h);
    };
    const onVisibility = () => {
      if (document.hidden) {
        this.paused = true;
      } else {
        this.paused = false;
        this.resumeClock();
      }
    };
    window.addEventListener('resize', onResize);
    window.addEventListener('orientationchange', onResize);
    document.addEventListener('visibilitychange', onVisibility);
    this.cleanup.push(
      () => window.removeEventListener('resize', onResize),
      () => window.removeEventListener('orientationchange', onResize),
      () => document.removeEventListener('visibilitychange', onVisibility),
    );
    this.paused = document.hidden;
    this.installDebugHook();
    void gfx.renderer.setAnimationLoop((now: number) => this.frame(now));
  }

  dispose(): void {
    void this.deps.gfx.renderer.setAnimationLoop(null);
    for (const fn of this.cleanup.splice(0)) fn();
  }

  /** Drop accumulated time and interpolation history (tab hidden, long stall). */
  private resumeClock(): void {
    this.resync = true;
    this.clock.reset();
    this.prev = this.curr;
    // Pending flight presses are kept: a latched edge is never dropped.
  }

  private frame(time: number | undefined): void {
    if (this.paused) return;
    const now = typeof time === 'number' && Number.isFinite(time) ? time : performance.now();
    let rawDt = 0;
    if (this.resync) {
      this.resync = false;
    } else {
      rawDt = Math.max(0, (now - this.last) / 1000);
    }
    this.last = now;
    const frameDt = Math.min(rawDt, this.clock.maxFrameDt);
    this.frameCount++;

    const { input, player, camera, scenery, gfx, hud } = this.deps;

    // --- Input: sample once per frame; latch edges until a tick consumes them ---------------
    const f = input.poll();
    this.lastInput = f;
    if (f.toggleFlight) this.flightToggle.press();
    // Camera-relative → world XZ (fixed yaw). Screen up = (-sin, -cos), right = (cos, -sin).
    const sy = Math.sin(camera.yaw);
    const cy = Math.cos(camera.yaw);
    this.moveX = f.moveX * cy - f.moveY * sy;
    this.moveZ = -f.moveX * sy - f.moveY * cy;

    // --- Fixed-step simulation ----------------------------------------------------------------
    const ticks = this.clock.advance(frameDt);
    for (let i = 0; i < ticks; i++) {
      this.prev = this.curr;
      this.curr = stepMovement(
        this.curr,
        { moveX: this.moveX, moveZ: this.moveZ, toggleFlight: this.flightToggle.consume() },
        MOVEMENT_DT,
      );
      this.tickCount++;
    }

    // --- Interpolated presentation ------------------------------------------------------------
    const r = interpolate(this.prev, this.curr, this.clock.alpha);
    const airborne = isAirborne(this.curr.mode);
    if (airborne !== this.wasAirborne) {
      this.wasAirborne = airborne;
      input.setFlightActive?.(airborne);
    }
    const speed = Math.hypot(r.vx, r.vz);

    player.root.position.set(r.x, r.altitude, r.z);
    player.root.rotation.y = r.facing;
    player.update(frameDt, {
      speed01: Math.min(1, speed / maxPlanarSpeed(r.altitude)),
      flying: airborne,
    });

    this.target.set(r.x, r.altitude, r.z);
    this.hint.velocityX = r.vx;
    this.hint.velocityZ = r.vz;
    this.hint.flight01 = r.altitude / MOVEMENT.flightAltitude;
    camera.update(frameDt, this.target, this.hint);
    scenery.update(frameDt, camera.focus);
    gfx.render();

    // Read after render: renderer.info resets at the start of each animation frame.
    const info = gfx.renderer.info?.render;
    hud.update(rawDt, {
      mode: this.curr.mode,
      x: r.x,
      z: r.z,
      altitude: r.altitude,
      speed,
      drawCalls: info?.drawCalls,
      triangles: info?.triangles,
      ticks,
      device: f.device,
    });
  }

  private installDebugHook(): void {
    if (!import.meta.env.DEV) return;
    const game = this;
    const hook: XianmiDebugHook = {
      get state() {
        return { ...game.curr };
      },
      get ticks() {
        return game.tickCount;
      },
      get frames() {
        return game.frameCount;
      },
      get lastInput() {
        return game.lastInput;
      },
      get cameraPosition() {
        const p = game.deps.camera.camera.position;
        return { x: p.x, y: p.y, z: p.z };
      },
      shake: (i, d) => game.deps.camera.shake(i, d),
    };
    (window as unknown as { __xianmi?: XianmiDebugHook }).__xianmi = hook;
    this.cleanup.push(() => {
      delete (window as unknown as { __xianmi?: XianmiDebugHook }).__xianmi;
    });
  }
}
