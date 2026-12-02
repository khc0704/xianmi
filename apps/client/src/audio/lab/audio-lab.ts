import { createAmbience } from '../ambience';
import { mulberry32 } from '../dsp';
import { createSfxEngine } from '../engine';
import { createMixer, type Bus } from '../mixer';
import { SFX_LOOKAHEAD, createSfx, type SfxContext } from '../sfx';
import { RULES, startVoice, type VoiceStats } from '../voices';
import {
  CATALOG,
  PLAYER,
  SCENARIOS,
  SINGLES,
  type HitOptions,
  type Point,
  type Timeline,
} from './scenarios';

const SAMPLE_RATE = 48000;
const TICK = 1 / 30;
const LEAD_IN = 0.05;

export type RenderMode = 'mixed' | 'dry' | 'raw';

export interface AudioLabApi {
  sounds: string[];
  scenarios: string[];
  renderSound(name: string, seed?: number, dry?: boolean): Promise<AudioBuffer>;
  renderScenario(
    name: string,
    seed?: number,
    mode?: RenderMode,
  ): Promise<{ buffer: AudioBuffer; stats: VoiceStats }>;
  renderAmbience(seconds: number, seed?: number): Promise<AudioBuffer>;
}

declare global {
  interface Window {
    __audioLab?: AudioLabApi;
  }
}

function offline(seconds: number): OfflineAudioContext {
  return new OfflineAudioContext(2, Math.ceil(seconds * SAMPLE_RATE), SAMPLE_RATE);
}

function bus(ac: OfflineAudioContext, dry: boolean): Bus {
  return dry ? { dry: ac.destination, wet: ac.createGain() } : createMixer(ac);
}

function contextFor(t: Timeline, listener: Point = { x: 0, z: 0 }): SfxContext {
  return { listener, positionOf: (id) => t.positions.get(id), self: PLAYER };
}

const api: AudioLabApi = {
  sounds: Object.keys(CATALOG),
  scenarios: Object.keys(SCENARIOS),
  async renderSound(name, seed = 1, dry = false) {
    const entry = CATALOG[name];
    if (!entry) throw new Error(`unknown sound ${name}`);
    const ac = offline(entry.seconds + (dry ? 0 : 1.5));
    const rule = RULES[entry.kind];
    startVoice(ac, bus(ac, dry), LEAD_IN, mulberry32(seed), entry.build, {
      gain: rule.gain,
      reverb: dry ? 0 : rule.reverb,
    });
    return ac.startRendering();
  },
  async renderScenario(name, seed = 1, mode = 'mixed') {
    const build = SCENARIOS[name];
    if (!build) throw new Error(`unknown scenario ${name}`);
    const t = build(seed);
    const last = Math.max(...t.ticks.map((k) => k.tick));
    const ac = offline(last * TICK + 4);
    const engine = createSfxEngine(ac, bus(ac, mode !== 'mixed'), mulberry32(seed), mode !== 'raw');
    const ctx = contextFor(t);
    for (const { tick, events } of t.ticks) {
      const at = LEAD_IN + tick * TICK;
      void ac.suspend(at).then(() => {
        engine.onEvents(events, ctx, ac.currentTime + SFX_LOOKAHEAD);
        void ac.resume();
      });
    }
    return { buffer: await ac.startRendering(), stats: { ...engine.pool.stats } };
  },
  async renderAmbience(seconds, seed = 1) {
    const ac = offline(seconds);
    const mixer = createMixer(ac);
    const amb = createAmbience(ac, { dry: mixer.ambience, wet: mixer.wet }, 0, mulberry32(seed));
    amb.scheduleUntil(seconds);
    return ac.startRendering();
  },
};
window.__audioLab = api;

const sfx = createSfx();
const $ = <T extends HTMLElement>(sel: string) => document.querySelector<T>(sel)!;
const source = (): Point => ({
  x: Number($<HTMLInputElement>('#x').value),
  z: Number($<HTMLInputElement>('#z').value),
});
const hitOptions = (): HitOptions => ({
  element: $<HTMLSelectElement>('#element').value as HitOptions['element'],
  crit: $<HTMLInputElement>('#crit').checked,
  onSelf: $<HTMLInputElement>('#self').checked,
});

function playLive(t: Timeline): void {
  sfx.unlock();
  const ctx = contextFor(t);
  for (const { tick, events } of t.ticks)
    setTimeout(() => sfx.onEvents(events, ctx), tick * TICK * 1000);
}

function buttons(container: string, entries: Record<string, () => Timeline>): void {
  const root = $(container);
  for (const [label, make] of Object.entries(entries)) {
    const b = document.createElement('button');
    b.textContent = label;
    b.addEventListener('click', () => playLive(make()));
    root.append(b);
  }
}

buttons(
  '#singles',
  Object.fromEntries(Object.entries(SINGLES).map(([k, f]) => [k, () => f(source(), hitOptions())])),
);
buttons(
  '#scenarios',
  Object.fromEntries(
    Object.entries(SCENARIOS).map(([k, f]) => [k, () => f(Math.floor(Math.random() * 1e6))]),
  ),
);

for (const id of ['x', 'z']) {
  const input = $<HTMLInputElement>(`#${id}`);
  const out = $(`#${id}-value`);
  const show = () => (out.textContent = `${input.value} m`);
  input.addEventListener('input', show);
  show();
}

$<HTMLInputElement>('#muted').addEventListener('change', (e) => {
  sfx.unlock();
  sfx.setMuted((e.target as HTMLInputElement).checked);
});
$<HTMLInputElement>('#ambience').addEventListener('change', (e) => {
  sfx.unlock();
  if ((e.target as HTMLInputElement).checked) sfx.startAmbience?.();
  else sfx.stopAmbience?.();
});

setInterval(() => {
  const d = sfx.debug?.();
  $('#stats').textContent = d
    ? `context ${d.state} · voices ${d.voices} · started ${d.stats.started} · merged ${d.stats.merged} · dropped ${d.stats.dropped} · stolen ${d.stats.stolen} · cancelled ${d.stats.cancelled} · peak ${d.stats.peakVoices}`
    : 'click any button to start audio';
}, 200);
