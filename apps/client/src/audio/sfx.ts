import type { CombatEvent, EntityId } from '@xianmi/shared';
import { createAmbience, type Ambience } from './ambience';
import { createSfxEngine, type SfxEngine } from './engine';
import { createMixer, type Mixer } from './mixer';
import type { VoiceStats } from './voices';

export interface SfxContext {
  /** Player ground position; `yaw` is the fixed camera yaw (default 0: screen right = +X). */
  listener: { x: number; z: number; yaw?: number };
  positionOf(id: EntityId): { x: number; z: number } | undefined;
  /** The local player's entity id; without it, "self" is whoever stands on the listener. */
  self?: EntityId;
}

export interface Sfx {
  unlock(): void;
  onEvents(events: readonly CombatEvent[], ctx: SfxContext): void;
  setMuted(muted: boolean): void;
  readonly muted: boolean;
  /** Wind, birds and distant guqin; starts once audio is unlocked. */
  startAmbience?(): void;
  stopAmbience?(): void;
  debug?(): SfxDebug | undefined;
}

export interface SfxDebug {
  state: AudioContextState;
  voices: number;
  stats: Readonly<VoiceStats>;
}

export const SFX_LOOKAHEAD = 0.008;
const AMBIENCE_HORIZON = 2;
const AMBIENCE_POLL_MS = 500;
const MUTE_FADE = 0.02;
const SUSPEND_DELAY_MS = 150;

interface Live {
  ac: AudioContext;
  mixer: Mixer;
  engine: SfxEngine;
}

function newAudioContext(): AudioContext | undefined {
  const Ctor =
    globalThis.AudioContext ??
    (globalThis as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!Ctor) return undefined;
  try {
    return new Ctor({ latencyHint: 'interactive' });
  } catch {
    return undefined;
  }
}

export function createSfx(): Sfx {
  let muted = false;
  let live: Live | undefined;
  let ambienceWanted = false;
  let ambience: Ambience | undefined;
  let ambienceTimer: ReturnType<typeof setInterval> | undefined;

  const wantsRunning = () => !muted && document.visibilityState !== 'hidden';

  const sync = () => {
    if (!live) return;
    const { ac, mixer } = live;
    mixer.master.gain.setTargetAtTime(muted ? 0 : 1, ac.currentTime, MUTE_FADE);
    if (wantsRunning()) {
      if (ac.state !== 'running') ac.resume().catch(() => {});
    } else if (ac.state === 'running') {
      setTimeout(() => {
        if (live && !wantsRunning()) live.ac.suspend().catch(() => {});
      }, SUSPEND_DELAY_MS);
    }
  };

  const resumeOnGesture = () => {
    if (live && wantsRunning() && live.ac.state !== 'running') live.ac.resume().catch(() => {});
  };

  const startAmbienceNow = () => {
    if (!live || ambience) return;
    const { ac, mixer } = live;
    ambience = createAmbience(ac, { dry: mixer.ambience, wet: mixer.wet }, ac.currentTime + 0.05);
    const tick = () => ambience?.scheduleUntil(ac.currentTime + AMBIENCE_HORIZON);
    tick();
    ambienceTimer = setInterval(tick, AMBIENCE_POLL_MS);
  };

  const create = (): Live | undefined => {
    const ac = newAudioContext();
    if (!ac) return undefined;
    const mixer = createMixer(ac);
    mixer.master.gain.value = muted ? 0 : 1;
    const silent = ac.createBufferSource();
    silent.buffer = ac.createBuffer(1, 1, ac.sampleRate);
    silent.connect(ac.destination);
    silent.start();
    for (const type of ['pointerdown', 'keydown', 'touchend'] as const) {
      window.addEventListener(type, resumeOnGesture, { capture: true, passive: true });
    }
    document.addEventListener('visibilitychange', sync);
    return { ac, mixer, engine: createSfxEngine(ac, mixer) };
  };

  return {
    unlock() {
      live ??= create();
      sync();
      if (ambienceWanted) startAmbienceNow();
    },
    onEvents(events, ctx) {
      if (!live || muted || !events.length || live.ac.state !== 'running') return;
      live.engine.onEvents(events, ctx, live.ac.currentTime + SFX_LOOKAHEAD);
    },
    setMuted(m) {
      muted = m;
      sync();
    },
    get muted() {
      return muted;
    },
    startAmbience() {
      ambienceWanted = true;
      startAmbienceNow();
    },
    stopAmbience() {
      ambienceWanted = false;
      if (live && ambience) ambience.stop(live.ac.currentTime);
      ambience = undefined;
      clearInterval(ambienceTimer);
    },
    debug() {
      if (!live) return undefined;
      const { ac, engine } = live;
      return {
        state: ac.state,
        voices: engine.pool.active(ac.currentTime),
        stats: engine.pool.stats,
      };
    },
  };
}
