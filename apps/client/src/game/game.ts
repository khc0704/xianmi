import { Vector3, type Scene } from 'three/webgpu';
import {
  MOVEMENT,
  MOVEMENT_DT,
  PLATEAU_WALKABLE,
  createCombatWorld,
  getEntities,
  getEntity,
  isAirborne,
  spawnEnemy,
  spawnPlayer,
  stepCombat,
  type CombatButton,
  type CombatEntityView,
  type CombatEvent,
  type CombatInput,
  type CombatWorld,
  type EntityId,
} from '@xianmi/shared';
import { createSfx, type Sfx, type SfxContext } from '../audio/sfx';
import type { InputFrame, InputSource } from '../input/input';
import type { NetFrame, NetSession, RemoteView } from '../net';
import type { QualitySettings } from '../platform/quality';
import type { CharacterVisual } from '../render/characters';
import type { Gfx } from '../render/renderer';
import type { Scenery } from '../render/scenery';
import { createVfx, type Vfx, type VfxContext } from '../render/vfx';
import { createCombatHud, type CombatHud, type EnemyBarInfo } from '../ui/combat-hud';
import { preloadHudFonts } from '../ui/fonts';
import { createDamageNumbers, type DamageNumbers, type Projector } from '../ui/damage-numbers';
import type { Hud } from '../ui/hud';
import { CooldownTracker } from '../ui/cooldown-tracker';
import { createScreenFlash, type ScreenFlash } from '../ui/screen-flash';
import { t, type StringKey } from '../ui/strings';
import { PLAYER_SPAWN, WaveSpawner } from './arena';
import { LocalAutoplay } from './autoplay';
import type { CameraHint, FollowCamera } from './camera';
import {
  COMBAT_SLOTS,
  CombatButtonLatch,
  aimLookAhead,
  aimToward,
  screenToWorld,
} from './combat-input';
import { combatTexts } from './combat-text';
import { installDevHook, type GameStats } from './dev-hook';
import { BODY_HEIGHT, EntityPresenter } from './entities';
import { HitFeel } from './hitfeel';
import { linkState, walkableConstrain, type LinkState } from './online';
import { OptimisticActions } from './optimistic';
import { PredictedMotion } from './predicted-motion';
import { EdgeLatch, FixedStepClock } from './sim-clock';

export interface GameDeps {
  container: HTMLElement;
  gfx: Gfx;
  scene: Scene;
  scenery: Scenery;
  camera: FollowCamera;
  player: CharacterVisual;
  input: InputSource;
  hud: Hud;
  quality: QualitySettings;
  net?: NetSession;
}

const DEFAULT_SEED = 20261202;
const RESPAWN_DELAY = 3;
const ONLINE_RESPAWN_BANNER = 4.6;
const WAVE_BANNER_SECONDS = 1.6;
const BAR_LIFT = 0.35;
const TEXT_LIFT = 0.15;
const MUTE_STORAGE_KEY = 'xianmi.muted';
const UI_MAX_DT = 0.1;
const ENGAGE_RADIUS = 10;
type Cooldowns = Partial<Record<CombatButton, number>>;

const CONFIRM_MIN_TICKS = 15;
const CONFIRM_SLACK_MS = 300;
const LINK_TEXT: Record<LinkState, StringKey> = {
  connecting: 'netConnecting',
  reconnecting: 'netReconnecting',
  online: 'netOnline',
  offline: 'netOffline',
};

type Aim =
  | { kind: 'none' }
  | { kind: 'point'; x: number; z: number }
  | { kind: 'direction'; x: number; z: number };

function confirmWithinTicks(rttMs: number): number {
  const ms = 2 * (Number.isFinite(rttMs) ? rttMs : 0) + CONFIRM_SLACK_MS;
  return Math.max(CONFIRM_MIN_TICKS, Math.ceil(ms / (MOVEMENT_DT * 1000)));
}

function seedFromUrl(): number {
  const raw = Number(new URLSearchParams(location.search).get('seed'));
  return Number.isInteger(raw) && raw > 0 ? raw : DEFAULT_SEED;
}

function arenaEnabledByUrl(): boolean {
  return new URLSearchParams(location.search).get('arena') !== '0';
}

function readStoredMute(): boolean {
  try {
    return localStorage.getItem(MUTE_STORAGE_KEY) === '1';
  } catch {
    return false;
  }
}

function storeMute(muted: boolean): void {
  try {
    localStorage.setItem(MUTE_STORAGE_KEY, muted ? '1' : '0');
  } catch {}
}

export class Game {
  private readonly world: CombatWorld;
  private playerId: EntityId;
  private readonly localPlayerId: EntityId;
  private readonly clock = new FixedStepClock(MOVEMENT_DT);
  private readonly flightLatch = new EdgeLatch();
  private readonly buttons = new CombatButtonLatch();
  private readonly inputs = new Map<EntityId, CombatInput>();
  private readonly presenter: EntityPresenter;
  private readonly hitfeel: HitFeel;
  private spawner: WaveSpawner | null;
  private readonly vfx: Vfx;
  private readonly sfx: Sfx;
  private readonly floats: DamageNumbers;
  private readonly combatHud: CombatHud;
  private readonly screenFlash: ScreenFlash;
  private readonly injected: CombatEvent[] = [];
  private readonly heavenCallCooldown = new CooldownTracker();
  private readonly localAutoplay = new LocalAutoplay();
  private readonly optimistic = new OptimisticActions();
  private readonly motion = new PredictedMotion({ constrain: walkableConstrain });
  private readonly cleanup: Array<() => void> = [];

  private readonly stats: GameStats = {
    ticks: 0,
    frames: 0,
    wave: 0,
    aliveEnemies: 0,
    pressed: { attack: 0, skill1: 0, skill2: 0, dodge: 0 },
    eventCounts: {},
    lastInput: null,
  };

  private moveX = 0;
  private moveZ = 0;
  private aim: Aim = { kind: 'none' };
  private respawnIn: number | null = null;
  private lastFrameMs = 0;
  private resync = true;
  private paused = false;
  private renderTime = 0;
  private viewWidth = 1;
  private viewHeight = 1;
  private wasAirborne = false;
  private couldFight = true;
  private netFrame: NetFrame | undefined;
  private readonly tickOffset = { local: 0, net: 0 };
  private presentTick = 0;
  private link: LinkState | undefined;
  private everOnline = false;
  private offlineSinceMs: number | undefined;
  private autoplayShown = false;
  private readonly remoteById = new Map<EntityId, RemoteView>();

  private readonly cameraTarget = new Vector3();
  private readonly cameraHint: CameraHint = { velocityX: 0, velocityZ: 0, flight01: 0 };
  private readonly projected = new Vector3();
  private readonly rayPoint = new Vector3();
  private readonly listener = { x: 0, z: 0, yaw: 0 };
  private readonly vfxContext: VfxContext;
  private readonly sfxContext: SfxContext;

  constructor(private readonly deps: GameDeps) {
    const { container, scene, quality, player, camera } = deps;
    const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)').matches;

    this.world = createCombatWorld({
      seed: seedFromUrl(),
      idPrefix: 'local',
      walkable: PLATEAU_WALKABLE,
    });
    this.playerId = spawnPlayer(this.world, PLAYER_SPAWN);
    this.localPlayerId = this.playerId;
    this.spawner =
      arenaEnabledByUrl() && !deps.net ? new WaveSpawner(this.world.options.seed) : null;
    this.presenter = new EntityPresenter(scene, player, () => this.playerId);
    this.screenFlash = createScreenFlash(container);
    this.hitfeel = new HitFeel(
      {
        shake: (intensity, duration) => camera.shake(intensity, duration),
        screenFlash: (spec) => this.screenFlash.flash(spec),
      },
      { reducedMotion },
    );
    this.vfx = createVfx(scene, quality);
    this.sfx = createSfx();
    this.sfx.setMuted(readStoredMute());
    this.floats = createDamageNumbers(container, { reducedMotion });
    this.combatHud = createCombatHud(container);
    void preloadHudFonts();
    this.vfxContext = { positionOf: this.presenter.positionOf };
    this.listener.yaw = camera.yaw;
    this.sfxContext = {
      listener: this.listener,
      positionOf: this.presenter.positionOf,
      self: this.playerId,
    };
  }

  start(): void {
    const { container, gfx, camera } = this.deps;
    const onResize = () => {
      const w = container.clientWidth;
      const h = container.clientHeight;
      if (w <= 0 || h <= 0) return;
      this.viewWidth = w;
      this.viewHeight = h;
      gfx.resize(w, h);
      camera.setViewport(w, h);
    };
    const onVisibility = () => {
      this.paused = document.hidden;
      if (!this.paused) this.resumeClock();
    };
    const onGesture = () => this.sfx.unlock();
    const onKey = (e: KeyboardEvent) => {
      if (e.code !== 'KeyM' || e.repeat || e.ctrlKey || e.metaKey || e.altKey) return;
      this.toggleMute();
    };
    const listen = <K extends keyof WindowEventMap>(
      type: K,
      fn: (e: WindowEventMap[K]) => void,
      options?: AddEventListenerOptions,
    ) => {
      window.addEventListener(type, fn, options);
      this.cleanup.push(() => window.removeEventListener(type, fn, options));
    };
    listen('resize', onResize);
    listen('orientationchange', onResize);
    listen('pointerdown', onGesture, { capture: true });
    listen('touchend', onGesture, { capture: true });
    listen('keydown', onGesture, { capture: true });
    listen('keydown', onKey);
    document.addEventListener('visibilitychange', onVisibility);
    this.cleanup.push(() => document.removeEventListener('visibilitychange', onVisibility));

    onResize();
    this.paused = document.hidden;
    this.installDevHook();
    this.sfx.startAmbience?.();
    void gfx.renderer.setAnimationLoop((now: number) => this.frame(now));
  }

  dispose(): void {
    void this.deps.gfx.renderer.setAnimationLoop(null);
    for (const fn of this.cleanup.splice(0)) fn();
    this.deps.net?.close();
    this.sfx.stopAmbience?.();
    this.presenter.dispose();
    this.vfx.dispose();
    this.floats.dispose();
    this.combatHud.dispose();
    this.screenFlash.dispose();
  }

  toggleMute(): void {
    const muted = !this.sfx.muted;
    this.sfx.setMuted(muted);
    storeMute(muted);
    this.combatHud.toast(t(muted ? 'muted' : 'unmuted'));
  }

  private toggleAutoplay(): void {
    const net = this.deps.net;
    if (net && this.link === 'online' && this.netFrame) {
      net.setAutoplay(!this.netFrame.autoplay);
      return;
    }
    if (net && this.everOnline && this.link !== 'offline') return;
    if (this.localAutoplay.on) this.localAutoplay.stop();
    else this.localAutoplay.start(this.world, this.playerId);
  }

  private autoplayActive(): boolean {
    return this.netFrame ? this.netFrame.autoplay : this.localAutoplay.on;
  }

  private updateLink(nowMs: number): void {
    const net = this.deps.net;
    if (!net) return;
    const online = net.online;
    this.offlineSinceMs = online ? undefined : (this.offlineSinceMs ?? nowMs);
    const downSeconds = this.offlineSinceMs === undefined ? 0 : (nowMs - this.offlineSinceMs) / 1000;
    const next = linkState(net.client.status, online, this.everOnline, downSeconds);
    if (next === this.link) return;
    this.link = next;
    if (next === 'online') this.localAutoplay.stop();
    if (next === 'offline') this.fallBackToLocal();
    this.combatHud.setNetStatus({ tone: next, text: t(LINK_TEXT[next]) });
  }

  private fallBackToLocal(): void {
    const last = this.netFrame?.self.movement;
    this.netFrame = undefined;
    this.remoteById.clear();
    this.optimistic.reset();
    this.motion.reset();
    if (!this.spawner && arenaEnabledByUrl()) {
      this.spawner = new WaveSpawner(this.world.options.seed);
    }
    if (this.playerId === this.localPlayerId) return;
    spawnPlayer(this.world, {
      id: this.localPlayerId,
      x: last?.x ?? PLAYER_SPAWN.x,
      z: last?.z ?? PLAYER_SPAWN.z,
    });
    this.adoptPlayer(this.localPlayerId);
  }

  private resumeClock(): void {
    this.resync = true;
    this.clock.reset();
  }

  private frame(time: number | undefined): void {
    if (this.paused) return;
    const nowMs = typeof time === 'number' && Number.isFinite(time) ? time : performance.now();
    const realDt = this.resync ? 0 : Math.max(0, (nowMs - this.lastFrameMs) / 1000);
    this.resync = false;
    this.lastFrameMs = nowMs;
    const frameDt = Math.min(realDt, this.clock.maxFrameDt);
    this.stats.frames++;

    this.updateLink(nowMs);
    const frame = this.deps.input.poll();
    this.stats.lastInput = frame;
    this.readInput(frame);

    const ticks = this.clock.advance(frameDt);
    let events = 0;
    for (let i = 0; i < ticks; i++) events += this.tick();

    this.present(frameDt, realDt, nowMs / 1000, ticks, events, frame);
  }

  private readInput(f: InputFrame): void {
    const yaw = this.deps.camera.yaw;
    if (f.toggleFlight) this.flightLatch.press();
    if (f.toggleAutoplay) this.toggleAutoplay();
    this.buttons.press(f.combat);
    const move = screenToWorld(f.moveX, f.moveY, yaw);
    this.moveX = move.x;
    this.moveZ = move.z;

    if (f.zoom) this.deps.camera.zoomBy(f.zoom);
    const look = aimLookAhead(f.aim, this.viewWidth / this.viewHeight, yaw);
    this.cameraHint.aimX = look.x;
    this.cameraHint.aimZ = look.z;

    const aim = f.aim;
    if (!aim) this.aim = { kind: 'none' };
    else if (aim.kind === 'stick') {
      const d = screenToWorld(aim.x, aim.y, yaw);
      this.aim = { kind: 'direction', x: d.x, z: d.z };
    } else {
      this.aim = this.pointerGroundPoint(aim.ndcX, aim.ndcY) ?? { kind: 'none' };
    }
  }

  private pointerGroundPoint(ndcX: number, ndcY: number): Aim | undefined {
    const cam = this.deps.camera.camera;
    const dir = this.rayPoint.set(ndcX, ndcY, 0.5).unproject(cam).sub(cam.position);
    if (dir.y >= -1e-6) return undefined;
    const k = -cam.position.y / dir.y;
    return { kind: 'point', x: cam.position.x + dir.x * k, z: cam.position.z + dir.z * k };
  }

  private aimFor(player: CombatEntityView | undefined): { x: number; z: number } {
    const aim = this.aim;
    if (aim.kind === 'direction') return aim;
    if (aim.kind === 'point' && player) {
      return aimToward(player.movement.x, player.movement.z, aim.x, aim.z);
    }
    return { x: 0, z: 0 };
  }

  private tick(): number {
    const net = this.deps.net;
    if (!net || this.link === 'offline' || !this.everOnline) {
      if (net?.online) return this.tickOnline(net) ?? this.tickLocal();
      return this.tickLocal();
    }
    return this.tickOnline(net) ?? this.tickHold();
  }

  private tickHold(): number {
    this.buttons.consume();
    this.flightLatch.consume();
    return 0;
  }

  private nextPresentTick(source: number, key: keyof Game['tickOffset']): number {
    let tick = source + this.tickOffset[key];
    if (tick <= this.presentTick) {
      this.tickOffset[key] = this.presentTick + 1 - source;
      tick = this.presentTick + 1;
    }
    this.presentTick = tick;
    return tick;
  }

  private tickOnline(net: NetSession): number | undefined {
    const previous = this.netFrame;
    const aim = this.aimFor(previous?.self);
    const pressed = this.buttons.consume();
    const pressedAny = COMBAT_SLOTS.some((slot) => pressed[slot]);
    const optimistic = !(previous?.autoplay ?? net.autoplay);
    const hold = optimistic && !pressedAny && this.optimistic.holdsMovement();
    const move = {
      moveX: hold ? 0 : this.moveX,
      moveZ: hold ? 0 : this.moveZ,
      toggleFlight: this.flightLatch.consume(),
    };
    const before = net.predicted;
    if (before) this.motion.beginTick(before);
    const frame = net.tick({ move, aimX: aim.x, aimZ: aim.z, pressed });
    if (!frame) return undefined;
    for (const slot of COMBAT_SLOTS) if (pressed[slot]) this.stats.pressed[slot]++;
    if (frame.self.id !== this.playerId) this.adoptPlayer(frame.self.id);
    this.everOnline = true;
    this.netFrame = frame;
    this.remoteById.clear();
    for (const r of frame.remotes) this.remoteById.set(r.id, r);
    const tick = this.nextPresentTick(frame.tick, 'net');

    const events = this.injected.length
      ? [...frame.events, ...this.injected.splice(0)]
      : frame.events;
    let views = frame.views;
    let shown: readonly CombatEvent[] = events;
    if (frame.autoplay) {
      this.optimistic.reset();
      this.motion.follow(frame.self.movement);
    } else {
      const local = this.optimistic.update(
        {
          frameTick: frame.tick,
          selfTick: frame.selfTick,
          confirmWithin: confirmWithinTicks(net.client.clock.rttMs),
          self: frame.self,
          pressed,
          aimX: aim.x,
          aimZ: aim.z,
          moveX: this.moveX,
          moveZ: this.moveZ,
          targets: frame.remotes,
        },
        events,
      );
      const movement = this.motion.endTick({
        predicted: net.predicted ?? frame.self.movement,
        simTick: frame.selfTick,
        move,
        started: local.started,
      });
      views = [{ ...local.self, movement }, ...frame.remotes];
      shown = local.events;
    }
    this.presenter.afterTick(views, tick, events);
    this.hitfeel.onTick(events, tick * MOVEMENT_DT, this.playerId);
    this.vfx.onEvents(shown, this.vfxContext);
    this.sfx.onEvents(shown, this.sfxContext);
    this.spawnCombatText(events);
    this.updateOnline(frame, events);

    for (const e of events)
      this.stats.eventCounts[e.type] = (this.stats.eventCounts[e.type] ?? 0) + 1;
    this.stats.ticks++;
    return events.length;
  }

  private adoptPlayer(id: EntityId): void {
    this.hitfeel.forget(this.playerId);
    this.optimistic.reset();
    this.motion.reset();
    this.playerId = id;
    this.sfxContext.self = id;
    this.respawnIn = null;
    this.deps.camera.snap();
  }

  private updateOnline(frame: NetFrame, events: readonly CombatEvent[]): void {
    const self = frame.self;
    const selfUp = self.action !== 'dead';
    let alive = 0;
    let engaged = false;
    for (const r of frame.remotes) {
      if (!r.hostile || r.action === 'dead') continue;
      alive++;
      const d = Math.hypot(r.movement.x - self.movement.x, r.movement.z - self.movement.z);
      if (selfUp && d <= ENGAGE_RADIUS) engaged = true;
    }
    this.stats.aliveEnemies = alive;
    this.cameraHint.combat01 = engaged ? 1 : 0;

    for (const e of events) {
      if (e.type === 'death' && e.target === this.playerId) {
        this.combatHud.banner(t('defeated'), ONLINE_RESPAWN_BANNER, 'defeat');
      } else if (e.type === 'spawn' && e.id === this.playerId) {
        this.hitfeel.forget(this.playerId);
        this.optimistic.reset();
        this.motion.reset();
        this.deps.camera.snap();
      }
    }
  }

  private tickLocal(): number {
    const world = this.world;
    this.updateRespawn();

    const player = getEntity(world, this.playerId);
    const aim = this.aimFor(player);
    const pressed = this.buttons.consume();
    for (const slot of COMBAT_SLOTS) if (pressed[slot]) this.stats.pressed[slot]++;
    const manual: CombatInput = {
      move: { moveX: this.moveX, moveZ: this.moveZ, toggleFlight: this.flightLatch.consume() },
      aimX: aim.x,
      aimZ: aim.z,
      pressed,
    };
    this.inputs.set(this.playerId, this.localAutoplay.input(world, this.playerId, manual));

    const events = stepCombat(world, this.inputs);
    this.localAutoplay.onEvents(events, this.playerId);
    if (this.injected.length) events.push(...this.injected.splice(0));

    const tick = this.nextPresentTick(world.tick, 'local');
    this.presenter.afterTick(getEntities(world), tick, events);
    this.hitfeel.onTick(events, tick * MOVEMENT_DT, this.playerId);
    this.vfx.onEvents(events, this.vfxContext);
    this.sfx.onEvents(events, this.sfxContext);
    this.spawnCombatText(events);
    this.updateArena(events);

    for (const e of events)
      this.stats.eventCounts[e.type] = (this.stats.eventCounts[e.type] ?? 0) + 1;
    this.stats.ticks++;
    return events.length;
  }

  private spawnCombatText(events: readonly CombatEvent[]): void {
    for (const text of combatTexts(events, this.playerId)) {
      const entity = this.presenter.get(text.target);
      const pos = entity?.position;
      const x = pos?.x ?? text.x;
      const z = pos?.z ?? text.z;
      if (x === undefined || z === undefined) continue;
      const height = entity ? BODY_HEIGHT[entity.kind] : BODY_HEIGHT.inkling;
      this.floats.spawn({
        x,
        y: (pos?.y ?? 0) + height + TEXT_LIFT,
        z,
        text: text.text,
        style: text.style,
        caption: text.caption,
      });
    }
  }

  private updateArena(events: readonly CombatEvent[]): void {
    const world = this.world;
    const player = getEntity(world, this.playerId);
    const playerUp = player !== undefined && player.action !== 'dead';
    let alive = 0;
    let engaged = false;
    for (const v of getEntities(world)) {
      if (v.team !== 'enemy' || v.action === 'dead') continue;
      alive++;
      if (
        playerUp &&
        Math.hypot(v.movement.x - player.movement.x, v.movement.z - player.movement.z) <=
          ENGAGE_RADIUS
      )
        engaged = true;
    }
    this.stats.aliveEnemies = alive;
    this.cameraHint.combat01 = engaged ? 1 : 0;

    const spawner = this.spawner;
    const plan = spawner?.update(
      MOVEMENT_DT,
      alive,
      player?.movement.x ?? 0,
      player?.movement.z ?? 0,
    );
    if (spawner && plan?.length) {
      for (const s of plan) spawnEnemy(world, s.kind, s.x, s.z);
      this.stats.wave = spawner.wave;
      this.combatHud.banner(t('waveIncoming'), WAVE_BANNER_SECONDS, 'wave');
    }

    const playerDied = events.some((e) => e.type === 'death' && e.target === this.playerId);
    if (this.respawnIn === null && (playerDied || player?.action === 'dead')) {
      this.respawnIn = RESPAWN_DELAY;
      this.combatHud.banner(t('defeated'), RESPAWN_DELAY - 0.4, 'defeat');
    }
  }

  private updateRespawn(): void {
    if (this.respawnIn === null) return;
    this.respawnIn -= MOVEMENT_DT;
    if (this.respawnIn > 0) return;
    this.respawnIn = null;
    spawnPlayer(this.world, { id: this.playerId, ...PLAYER_SPAWN });
    this.presenter.resetHistory(this.playerId);
    this.hitfeel.forget(this.playerId);
    this.deps.camera.snap();
  }

  private present(
    frameDt: number,
    realDt: number,
    realNow: number,
    ticks: number,
    events: number,
    input: InputFrame,
  ): void {
    const { camera, scenery, gfx, hud } = this.deps;
    const renderTime = (this.presentTick - 1 + this.clock.alpha) * MOVEMENT_DT;
    const dt = Math.max(0, renderTime - this.renderTime);
    this.renderTime = renderTime;

    this.hitfeel.advance(renderTime, dt, realNow);
    this.presenter.render(renderTime, dt, realNow, realDt, this.hitfeel);

    const local = this.presenter.get(this.playerId);
    const s = local?.sample;
    if (s) {
      this.cameraTarget.set(s.x, s.altitude, s.z);
      this.cameraHint.velocityX = s.vx;
      this.cameraHint.velocityZ = s.vz;
      this.cameraHint.flight01 = s.altitude / MOVEMENT.flightAltitude;
      this.listener.x = s.x;
      this.listener.z = s.z;
      this.listener.yaw = camera.yaw;
    }
    camera.update(frameDt, this.cameraTarget, this.cameraHint);
    scenery.update(frameDt, camera.focus);
    this.vfx.update(dt * this.hitfeel.timeScale, this.vfxContext);
    gfx.render();

    const uiDt = Math.min(realDt, UI_MAX_DT);
    this.floats.update(uiDt, this.project);
    const view = this.selfView();
    const cooldowns = this.controlCooldowns(view);
    const thunderCharge = 1 - this.heavenCallCooldown.update(cooldowns?.skill2);
    this.combatHud.update(
      uiDt,
      s ? { hp: s.hp, maxHp: s.maxHp, energy01: thunderCharge } : undefined,
      this.enemyBars(),
    );
    this.screenFlash.update(uiDt);
    this.syncAutoplay();

    this.syncControls(view, cooldowns);

    // renderer.info resets at the start of each animation frame, so read it after render().
    const info = gfx.renderer.info?.render;
    hud.update(realDt, {
      mode: view?.movement.mode ?? '-',
      x: s?.x,
      z: s?.z,
      altitude: s?.altitude,
      speed: s ? Math.hypot(s.vx, s.vz) : 0,
      drawCalls: info?.drawCalls,
      triangles: info?.triangles,
      ticks,
      device: input.device,
      entities: this.presenter.size,
      enemies: this.stats.aliveEnemies,
      wave: this.stats.wave,
      events,
      action: view ? (view.skillId ?? view.action) : undefined,
    });
  }

  private readonly project: Projector = (x, y, z, out) => {
    const v = this.projected.set(x, y, z).project(this.deps.camera.camera);
    if (v.z < -1 || v.z > 1) return false;
    out.x = (v.x + 1) * 0.5 * this.viewWidth;
    out.y = (1 - v.y) * 0.5 * this.viewHeight;
    return true;
  };

  private selfView(): CombatEntityView | undefined {
    return this.netFrame?.self.id === this.playerId
      ? this.netFrame.self
      : getEntity(this.world, this.playerId);
  }

  private enemyBars(): EnemyBarInfo[] {
    const bars: EnemyBarInfo[] = [];
    const screen = { x: 0, y: 0 };
    for (const e of this.presenter.all()) {
      const s = e.sample;
      if (!s || e.id === this.playerId) continue;
      const remote = this.remoteById.get(e.id);
      const isPlayer = e.team === 'player';
      if (!isPlayer && e.team !== 'enemy') continue;
      if (isPlayer && !remote) continue;
      const onScreen = this.project(
        e.position.x,
        e.position.y + BODY_HEIGHT[e.kind] + BAR_LIFT,
        e.position.z,
        screen,
      );
      bars.push({
        id: e.id,
        kind: e.kind,
        hp: s.hp,
        maxHp: s.maxHp,
        poise: s.poise,
        maxPoise: s.maxPoise,
        marks: s.thunderMarks,
        sx: onScreen ? screen.x : undefined,
        sy: onScreen ? screen.y : undefined,
        dying: e.dying,
        name: isPlayer ? remote?.name : undefined,
        hostile: remote?.hostile,
      });
    }
    return bars;
  }

  private syncAutoplay(): void {
    const on = this.autoplayActive();
    if (on === this.autoplayShown) return;
    if (this.autoplayShown) this.combatHud.toast(t('autoplayOff'));
    this.autoplayShown = on;
    const hint = this.deps.quality.isTouch ? 'autoplayHintTouch' : 'autoplayHintKeys';
    this.combatHud.setAutoplay({ on, hint: t(hint) });
    this.deps.input.setAutoplay?.(on);
  }

  private controlCooldowns(view: CombatEntityView | undefined): Cooldowns | undefined {
    const server = view?.cooldowns;
    const f = this.netFrame;
    if (!f || f.autoplay) return server;
    const predicted = this.optimistic.cooldowns(f.selfTick);
    const merged: Cooldowns = { ...server };
    for (const slot of COMBAT_SLOTS) merged[slot] = Math.max(server?.[slot] ?? 0, predicted[slot] ?? 0);
    return merged;
  }

  private syncControls(view: CombatEntityView | undefined, cooldowns: Cooldowns | undefined): void {
    const input = this.deps.input;
    const airborne = view ? isAirborne(view.movement.mode) : false;
    const canFight = !!view && !airborne && view.action !== 'dead';
    if (airborne !== this.wasAirborne) {
      this.wasAirborne = airborne;
      input.setFlightActive?.(airborne);
    }
    if (canFight !== this.couldFight) {
      this.couldFight = canFight;
      input.setCombatEnabled?.(canFight);
    }
    input.setCooldowns?.(cooldowns);
  }

  private installDevHook(): void {
    if (!import.meta.env.DEV) return;
    this.cleanup.push(
      installDevHook({
        world: this.world,
        views: () => this.netFrame?.views ?? getEntities(this.world),
        online: () => this.netFrame !== undefined,
        link: () => this.link,
        autoplay: () => this.autoplayActive(),
        toggleAutoplay: () => this.toggleAutoplay(),
        optimistic: this.optimistic.counts,
        presentedSelf: () => this.presenter.get(this.playerId)?.latest,
        camera: this.deps.camera,
        stats: this.stats,
        playerId: () => this.playerId,
        press: (slot: CombatButton, count: number) => this.buttons.press({ [slot]: count }),
        inject: (events) => this.injected.push(...events),
        muted: () => this.sfx.muted,
        project: (x, y, z) => {
          const out = { x: 0, y: 0 };
          return this.project(x, y, z, out) ? out : undefined;
        },
        screenOf: (id) => {
          const p = this.presenter.positionOf(id);
          const out = { x: 0, y: 0 };
          return p && this.project(p.x, p.y + 1, p.z, out) ? out : undefined;
        },
      }),
    );
  }
}
