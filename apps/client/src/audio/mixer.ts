import { cachedBuffer, mulberry32 } from './dsp';

export interface Bus {
  readonly dry: AudioNode;
  readonly wet: AudioNode;
}

export interface Mixer extends Bus {
  readonly ambience: AudioNode;
  readonly master: GainNode;
}

export const MIX = {
  sfx: 0.8,
  ambience: 0.8,
  reverbReturn: 0.45,
  reverbSeconds: 1.6,
  reverbDecay: 0.22,
  glue: { threshold: -10, knee: 8, ratio: 2.5, attack: 0.004, release: 0.18 },
  limiter: { threshold: -3, knee: 0, ratio: 20, attack: 0.001, release: 0.08 },
  clipThreshold: 0.85,
  ceiling: 0.98,
} as const;

interface CompressorSpec {
  threshold: number;
  knee: number;
  ratio: number;
  attack: number;
  release: number;
}

function compressor(ac: BaseAudioContext, c: CompressorSpec): DynamicsCompressorNode {
  const n = ac.createDynamicsCompressor();
  n.threshold.value = c.threshold;
  n.knee.value = c.knee;
  n.ratio.value = c.ratio;
  n.attack.value = c.attack;
  n.release.value = c.release;
  return n;
}

function reverbImpulse(ac: BaseAudioContext): AudioBuffer {
  return cachedBuffer(ac, 'reverb', MIX.reverbSeconds, 2, (data, sr) => {
    const predelay = Math.round(sr * 0.012);
    data.forEach((d, ch) => {
      const r = mulberry32(10 + ch);
      let lp = 0;
      for (let i = predelay; i < d.length; i++) {
        const t = (i - predelay) / sr;
        const damp = 0.85 * Math.exp(-t / 0.5) + 0.12;
        lp += damp * (r() * 2 - 1 - lp);
        d[i] = lp * Math.exp(-t / MIX.reverbDecay);
      }
    });
  });
}

/** Soft clip with unity gain below `clipThreshold` and a hard ceiling; input range covers ±2. */
function clipCurve(): Float32Array<ArrayBuffer> {
  const n = 2049;
  const c = new Float32Array(n);
  const t = MIX.clipThreshold;
  const room = MIX.ceiling - t;
  for (let i = 0; i < n; i++) {
    const x = ((i / (n - 1)) * 2 - 1) * 2;
    const a = Math.abs(x);
    c[i] = Math.sign(x) * (a <= t ? a : t + room * Math.tanh((a - t) / room));
  }
  return c;
}

export function createMixer(ac: BaseAudioContext, dest: AudioNode = ac.destination): Mixer {
  const sum = ac.createGain();
  const dry = ac.createGain();
  dry.gain.value = MIX.sfx;
  dry.connect(sum);
  const ambience = ac.createGain();
  ambience.gain.value = MIX.ambience;
  ambience.connect(sum);

  const wet = ac.createGain();
  const convolver = ac.createConvolver();
  convolver.buffer = reverbImpulse(ac);
  const ret = ac.createGain();
  ret.gain.value = MIX.reverbReturn;
  wet.connect(convolver).connect(ret).connect(sum);

  const master = ac.createGain();
  const half = ac.createGain();
  half.gain.value = 0.5;
  const clip = ac.createWaveShaper();
  clip.curve = clipCurve();
  clip.oversample = '4x';
  sum
    .connect(compressor(ac, MIX.glue))
    .connect(master)
    .connect(compressor(ac, MIX.limiter))
    .connect(half)
    .connect(clip)
    .connect(dest);
  return { dry, wet, ambience, master };
}
