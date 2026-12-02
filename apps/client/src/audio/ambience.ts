import { brownNoise, cachedBuffer, mulberry32, type Rng } from './dsp';
import type { Bus } from './mixer';

export const AMBIENCE = {
  wind: 0.07,
  birds: 0.05,
  birdGap: [2.5, 9] as const,
  guqin: 0.13,
  guqinReverb: 0.6,
  phraseGap: [5, 12] as const,
  noteGap: [0.35, 1.1] as const,
  harmonicChance: 0.2,
  slideChance: 0.3,
  vibratoDepth: 0.006,
  fadeIn: 3,
  fadeOut: 1.5,
} as const;

/** 正調 pentatonic (C D F G A), two octaves from C3. */
export const GUQIN_SCALE = [
  130.81, 146.83, 174.61, 196.0, 220.0, 261.63, 293.66, 349.23, 392.0, 440.0,
];

export interface Ambience {
  scheduleUntil(t: number): void;
  stop(at: number): void;
}

/** Karplus–Strong pluck with a pluck-position comb on the excitation. */
export function guqinPluck(ac: BaseAudioContext, freq: number, harmonic: boolean): AudioBuffer {
  const seconds = harmonic ? 2.5 : 4.5;
  return cachedBuffer(ac, `guqin:${freq}:${harmonic}`, seconds, 1, ([y], sr) => {
    const r = mulberry32(Math.round(freq * 100));
    const loop = sr / freq - 0.5;
    const m = Math.floor(loop);
    const f = loop - m;
    const period = Math.ceil(loop);
    const exc = new Float32Array(period);
    const bright = harmonic ? 0.12 : 0.35;
    let lp = 0;
    for (let i = 0; i < period; i++) exc[i] = lp += bright * (r() * 2 - 1 - lp);
    const comb = Math.max(1, Math.round(period * 0.13));
    const rho = 10 ** (-3 / ((harmonic ? 1.6 : 3.2) * freq));
    let peak = 0;
    for (let i = 0; i < y!.length; i++) {
      const x = i < period ? exc[i]! - (i >= comb ? exc[i - comb]! : 0) : 0;
      const a = y![i - m] ?? 0;
      const b = y![i - m - 1] ?? 0;
      const c = y![i - m - 2] ?? 0;
      y![i] = x + rho * 0.5 * ((1 - f) * a + b + f * c);
      peak = Math.max(peak, Math.abs(y![i]!));
    }
    for (let i = 0; i < y!.length; i++) y![i]! /= peak;
  });
}

export function createAmbience(
  ac: BaseAudioContext,
  bus: Bus,
  at: number,
  rng: Rng = Math.random,
): Ambience {
  const out = ac.createGain();
  out.gain.setValueAtTime(0, at);
  out.gain.linearRampToValueAtTime(1, at + AMBIENCE.fadeIn);
  out.connect(bus.dry);
  const beds: AudioScheduledSourceNode[] = [];
  const plucks: { src: AudioBufferSourceNode; end: number }[] = [];

  const lfo = (rate: number, depth: number, target: AudioParam) => {
    const o = ac.createOscillator();
    o.frequency.value = rate;
    const g = ac.createGain();
    g.gain.value = depth;
    o.connect(g).connect(target);
    o.start(at);
    beds.push(o);
  };

  const loopNoise = (buffer: AudioBuffer, filter: BiquadFilterNode, gain: number, pan: number) => {
    const src = ac.createBufferSource();
    src.buffer = buffer;
    src.loop = true;
    const g = ac.createGain();
    g.gain.value = gain;
    const p = ac.createStereoPanner();
    p.pan.value = pan;
    src.connect(filter).connect(g).connect(p).connect(out);
    src.start(at, rng() * (buffer.duration - 0.5));
    beds.push(src);
    return { filter, gain: g.gain };
  };

  const bandpass = (freq: number, q: number) => {
    const f = ac.createBiquadFilter();
    f.type = 'bandpass';
    f.frequency.value = freq;
    f.Q.value = q;
    return f;
  };

  for (const [pan, center, rate] of [
    [-0.6, 420, 0.06],
    [0.6, 520, 0.083],
  ] as const) {
    const w = loopNoise(brownNoise(ac), bandpass(center, 0.7), AMBIENCE.wind, pan);
    lfo(rate, center * 0.5, w.filter.frequency);
    lfo(rate * 1.4, AMBIENCE.wind * 0.45, w.gain);
  }

  const body = ac.createBiquadFilter();
  body.type = 'peaking';
  body.frequency.value = 210;
  body.gain.value = 4;
  const air = ac.createBiquadFilter();
  air.type = 'lowpass';
  air.frequency.value = 3200;
  const guqin = ac.createGain();
  guqin.gain.value = AMBIENCE.guqin;
  body.connect(air).connect(guqin).connect(out);
  const send = ac.createGain();
  send.gain.value = AMBIENCE.guqinReverb;
  guqin.connect(send).connect(bus.wet);

  const between = ([lo, hi]: readonly [number, number]) => lo + rng() * (hi - lo);
  let nextPhrase = at + 1.5 + rng() * 3;
  let nextBird = at + 0.8 + rng() * 2;

  const bird = (t: number) => {
    const g = ac.createGain();
    g.gain.value = AMBIENCE.birds * (0.4 + 0.6 * rng());
    const lp = ac.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.value = 6500;
    const p = ac.createStereoPanner();
    p.pan.value = rng() * 1.6 - 0.8;
    g.connect(lp).connect(p).connect(out);
    const base = 2600 + rng() * 2400;
    const up = rng() < 0.5;
    let time = t;
    for (let n = 2 + Math.floor(rng() * 4); n > 0; n--) {
      const dur = 0.05 + rng() * 0.07;
      const f0 = base * (0.9 + 0.2 * rng());
      const o = ac.createOscillator();
      o.frequency.setValueAtTime(f0, time);
      o.frequency.exponentialRampToValueAtTime(f0 * (up ? 1.35 : 0.75), time + dur * 0.6);
      o.frequency.exponentialRampToValueAtTime(f0 * 0.95, time + dur);
      const env = ac.createGain();
      env.gain.setValueAtTime(0, time);
      env.gain.linearRampToValueAtTime(1, time + 0.008);
      env.gain.exponentialRampToValueAtTime(0.001, time + dur);
      o.connect(env).connect(g);
      o.start(time);
      o.stop(time + dur + 0.01);
      time += dur + 0.04 + rng() * 0.12;
    }
  };
  let degree = 2 + Math.floor(rng() * 4);

  const pluck = (t: number) => {
    degree = Math.max(
      0,
      Math.min(GUQIN_SCALE.length - 1, degree + Math.round((rng() * 2 - 1) * 2)),
    );
    const harmonic = rng() < AMBIENCE.harmonicChance;
    const base = harmonic ? 2 : 1;
    const src = ac.createBufferSource();
    src.buffer = guqinPluck(ac, GUQIN_SCALE[degree]!, harmonic);
    const slide = !harmonic && rng() < AMBIENCE.slideChance;
    src.playbackRate.setValueAtTime(slide ? base * 0.944 : base, t);
    if (slide) src.playbackRate.exponentialRampToValueAtTime(base, t + 0.14);
    const vib = new Float32Array(48);
    for (let i = 0; i < vib.length; i++) {
      const u = i / (vib.length - 1);
      vib[i] = base * (1 + AMBIENCE.vibratoDepth * (1 - u) * Math.sin(u * Math.PI * 8));
    }
    src.playbackRate.setValueCurveAtTime(vib, t + 0.35, 1.8);
    const g = ac.createGain();
    g.gain.value = (harmonic ? 0.6 : 1) * (0.7 + 0.3 * rng());
    src.connect(g).connect(body);
    src.start(t);
    plucks.push({ src, end: t + src.buffer.duration / base });
  };

  return {
    scheduleUntil(t) {
      while (nextPhrase < t) {
        let time = nextPhrase;
        for (let n = 1 + Math.floor(rng() * 4); n > 0; n--) {
          pluck(time);
          time += between(AMBIENCE.noteGap);
        }
        nextPhrase = time + between(AMBIENCE.phraseGap);
      }
      while (nextBird < t) {
        bird(nextBird);
        nextBird += between(AMBIENCE.birdGap);
      }
      for (let i = plucks.length - 1; i >= 0; i--) if (plucks[i]!.end < t - 10) plucks.splice(i, 1);
    },
    stop(when) {
      out.gain.cancelScheduledValues(when);
      out.gain.setValueAtTime(out.gain.value, when);
      out.gain.linearRampToValueAtTime(0, when + AMBIENCE.fadeOut);
      for (const s of [...beds, ...plucks.map((p) => p.src)]) {
        try {
          s.stop(when + AMBIENCE.fadeOut + 0.05);
        } catch {
          /* never started */
        }
      }
    },
  };
}
