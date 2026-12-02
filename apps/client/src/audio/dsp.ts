export type Rng = () => number;

export function mulberry32(seed: number): Rng {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export const lerp = (a: number, b: number, t: number): number => a + (b - a) * t;
export const clamp = (v: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, v));

/** The graph a sound builds into: one voice. Times are absolute context seconds. */
export interface Synth {
  readonly ac: BaseAudioContext;
  readonly out: AudioNode;
  readonly t: number;
  readonly rate: number;
  readonly rng: Rng;
  readonly sources: AudioScheduledSourceNode[];
}

/** A constant, or `[offset seconds, value]` breakpoints joined by exponential ramps. */
export type Curve = number | readonly (readonly [number, number])[];

/** `pts(t0, v0, t1, v1, …)` → breakpoint list. */
export function pts(...tv: number[]): [number, number][] {
  const out: [number, number][] = [];
  for (let i = 0; i + 1 < tv.length; i += 2) out.push([tv[i]!, tv[i + 1]!]);
  return out;
}

export interface Envelope {
  at?: number;
  attack?: number;
  hold?: number;
  /** Linear-ramp breakpoints `[offset, gain]` (relative to peak) used instead of attack/hold. */
  shape?: readonly (readonly [number, number])[];
  /** Time from the end of attack/hold/shape to -60 dB. */
  decay: number;
  peak: number;
  dest?: AudioNode;
}

export interface FilterSpec {
  type: BiquadFilterType;
  freq: Curve;
  q?: number;
}

export interface NoiseLayer extends Envelope, FilterSpec {
  src?: 'white' | 'brown' | 'crackle';
  filter2?: FilterSpec;
  drive?: number;
  tremolo?: { rate: number; depth: number };
}

export interface ToneLayer extends Envelope {
  wave: OscillatorType;
  freq: Curve;
  filter?: FilterSpec;
  drive?: number;
  tremolo?: { rate: number; depth: number };
}

const bufferCache = new WeakMap<BaseAudioContext, Map<string, AudioBuffer>>();

export function cachedBuffer(
  ac: BaseAudioContext,
  key: string,
  seconds: number,
  channels: number,
  fill: (data: Float32Array[], sampleRate: number) => void,
): AudioBuffer {
  let map = bufferCache.get(ac);
  if (!map) bufferCache.set(ac, (map = new Map()));
  let buf = map.get(key);
  if (!buf) {
    buf = ac.createBuffer(channels, Math.ceil(seconds * ac.sampleRate), ac.sampleRate);
    const data: Float32Array[] = [];
    for (let c = 0; c < channels; c++) data.push(buf.getChannelData(c));
    fill(data, ac.sampleRate);
    map.set(key, buf);
  }
  return buf;
}

export function whiteNoise(ac: BaseAudioContext): AudioBuffer {
  return cachedBuffer(ac, 'white', 2, 1, ([d]) => {
    const r = mulberry32(1);
    for (let i = 0; i < d!.length; i++) d![i] = r() * 2 - 1;
  });
}

export function brownNoise(ac: BaseAudioContext): AudioBuffer {
  return cachedBuffer(ac, 'brown', 6, 1, ([d]) => {
    const r = mulberry32(2);
    let y = 0;
    let peak = 0;
    for (let i = 0; i < d!.length; i++) {
      y = (y + 0.02 * (r() * 2 - 1)) * 0.998;
      d![i] = y;
      peak = Math.max(peak, Math.abs(y));
    }
    for (let i = 0; i < d!.length; i++) d![i]! /= peak;
  });
}

/** Sparse random clicks: electric crackle, gravel, embers. */
export function crackleNoise(ac: BaseAudioContext): AudioBuffer {
  return cachedBuffer(ac, 'crackle', 2, 1, ([d], sr) => {
    const r = mulberry32(3);
    const len = Math.max(2, Math.round(sr * 0.0004));
    let i = 0;
    while (i < d!.length) {
      const amp = (r() < 0.5 ? -1 : 1) * (0.25 + 0.75 * r() ** 2);
      for (let k = 0; k < len && i + k < d!.length; k++) d![i + k] = amp * (1 - k / len);
      i += Math.round(-Math.log(1 - r()) * sr * 0.0035) + len;
    }
  });
}

const curveCache = new Map<number, Float32Array<ArrayBuffer>>();

function driveCurve(drive: number): Float32Array<ArrayBuffer> {
  let c = curveCache.get(drive);
  if (!c) {
    c = new Float32Array(1024);
    const norm = Math.tanh(drive);
    for (let i = 0; i < c.length; i++)
      c[i] = Math.tanh(((i / (c.length - 1)) * 2 - 1) * drive) / norm;
    curveCache.set(drive, c);
  }
  return c;
}

export function shaper(ac: BaseAudioContext, drive: number): WaveShaperNode {
  const ws = ac.createWaveShaper();
  ws.curve = driveCurve(drive);
  ws.oversample = 'none';
  return ws;
}

export function automate(p: AudioParam, t: number, c: Curve, scale = 1): void {
  if (typeof c === 'number') {
    p.setValueAtTime(c * scale, t);
    return;
  }
  c.forEach(([dt, v], i) => {
    if (i === 0) p.setValueAtTime(v * scale, t + dt);
    else p.exponentialRampToValueAtTime(v * scale, t + dt);
  });
}

function makeFilter(s: Synth, start: number, f: FilterSpec): BiquadFilterNode {
  const n = s.ac.createBiquadFilter();
  n.type = f.type;
  n.Q.value = f.q ?? 0.707;
  automate(n.frequency, start, f.freq, s.rate);
  return n;
}

/** Applies the envelope to a new gain node; returns it and the time the layer is silent. */
function envelope(s: Synth, e: Envelope): { gain: GainNode; start: number; end: number } {
  const start = s.t + (e.at ?? 0);
  const peak = Math.max(e.peak, 1e-4);
  const g = s.ac.createGain();
  const p = g.gain;
  p.setValueAtTime(0, start);
  let t = start;
  if (e.shape) {
    for (const [dt, v] of e.shape) {
      t = start + dt;
      p.linearRampToValueAtTime(Math.max(v * peak, 1e-6), t);
    }
  } else {
    t = start + (e.attack ?? 0.001);
    p.linearRampToValueAtTime(peak, t);
    if (e.hold) p.setValueAtTime(peak, (t += e.hold));
  }
  const end = t + e.decay;
  p.exponentialRampToValueAtTime(peak * 1e-3, end);
  p.setValueAtTime(0, end + 0.005);
  g.connect(e.dest ?? s.out);
  return { gain: g, start, end: end + 0.01 };
}

function tremolo(s: Synth, start: number, end: number, rate: number, depth: number): GainNode {
  const am = s.ac.createGain();
  am.gain.value = 1 - depth;
  const lfo = s.ac.createOscillator();
  lfo.type = 'square';
  lfo.frequency.value = rate;
  const lfoGain = s.ac.createGain();
  lfoGain.gain.value = depth;
  lfo.connect(lfoGain).connect(am.gain);
  lfo.start(start);
  lfo.stop(end);
  s.sources.push(lfo);
  return am;
}

function connectChain(nodes: AudioNode[]): void {
  for (let i = 0; i < nodes.length - 1; i++) nodes[i]!.connect(nodes[i + 1]!);
}

const NOISE_SOURCES = { white: whiteNoise, brown: brownNoise, crackle: crackleNoise } as const;

/** Filtered noise through an envelope. Returns the absolute time it ends. */
export function noise(s: Synth, l: NoiseLayer): number {
  const env = envelope(s, l);
  const src = s.ac.createBufferSource();
  const buf = NOISE_SOURCES[l.src ?? 'white'](s.ac);
  src.buffer = buf;
  src.loop = true;
  const chain: AudioNode[] = [src, makeFilter(s, env.start, l)];
  if (l.filter2) chain.push(makeFilter(s, env.start, l.filter2));
  if (l.drive) chain.push(shaper(s.ac, l.drive));
  if (l.tremolo) chain.push(tremolo(s, env.start, env.end, l.tremolo.rate, l.tremolo.depth));
  chain.push(env.gain);
  connectChain(chain);
  src.start(env.start, s.rng() * (buf.duration - 0.1));
  src.stop(env.end);
  s.sources.push(src);
  return env.end;
}

/** Oscillator (with pitch curve scaled by the voice rate) through an envelope. */
export function tone(s: Synth, l: ToneLayer): number {
  const env = envelope(s, l);
  const o = s.ac.createOscillator();
  o.type = l.wave;
  automate(o.frequency, env.start, l.freq, s.rate);
  const chain: AudioNode[] = [o];
  if (l.filter) chain.push(makeFilter(s, env.start, l.filter));
  if (l.drive) chain.push(shaper(s.ac, l.drive));
  if (l.tremolo) chain.push(tremolo(s, env.start, env.end, l.tremolo.rate, l.tremolo.depth));
  chain.push(env.gain);
  connectChain(chain);
  o.start(env.start);
  o.stop(env.end);
  s.sources.push(o);
  return env.end;
}
