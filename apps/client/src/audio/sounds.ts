import type { ElementKind, HitWeight } from '@xianmi/shared';
import { clamp, lerp, noise, pts, tone, type Synth } from './dsp';

/** Every sound builds its graph into `s.out` starting at `s.t` and returns its length in seconds. */
export type SoundFn<P = void> = (s: Synth, p: P) => number;

const done = (s: Synth, ...ends: number[]): number => Math.max(...ends) - s.t;

export interface SwishParams {
  heavy: boolean;
}

/** Seconds from the start of a swish to its loudest point (aligned to the skill's active frame). */
export const SWISH_PEAK = { light: 0.085, heavy: 0.13 } as const;

export const swish: SoundFn<SwishParams> = (s, { heavy }) => {
  if (!heavy) {
    const a = SWISH_PEAK.light;
    return done(
      s,
      noise(s, {
        type: 'bandpass',
        freq: pts(0, 650, a, 4200, 0.2, 1400),
        q: 1.6,
        attack: a,
        decay: 0.12,
        peak: 0.55,
      }),
      noise(s, {
        type: 'bandpass',
        freq: pts(0, 1300, a, 7000, 0.2, 2600),
        q: 9,
        attack: a,
        decay: 0.1,
        peak: 0.5,
      }),
      noise(s, {
        type: 'highpass',
        freq: 2500,
        at: a - 0.012,
        attack: 0.012,
        decay: 0.05,
        peak: 0.12,
      }),
    );
  }
  const a = SWISH_PEAK.heavy;
  return done(
    s,
    noise(s, {
      type: 'bandpass',
      freq: pts(0, 420, a, 3000, 0.3, 900),
      q: 1.1,
      attack: a,
      decay: 0.17,
      peak: 0.85,
    }),
    noise(s, {
      src: 'brown',
      type: 'lowpass',
      freq: pts(0, 200, a - 0.02, 650, 0.3, 200),
      attack: a - 0.02,
      decay: 0.2,
      peak: 0.75,
    }),
    noise(s, {
      type: 'bandpass',
      freq: pts(0, 900, a, 5200, 0.3, 1800),
      q: 7,
      attack: a,
      decay: 0.12,
      peak: 0.45,
    }),
    tone(s, {
      wave: 'sine',
      freq: pts(0, 70, 0.25, 48),
      attack: a - 0.03,
      decay: 0.18,
      peak: 0.25,
    }),
  );
};

export interface ImpactParams {
  weight: HitWeight;
  element: ElementKind;
  crit: boolean;
  blade: boolean;
  hurt: boolean;
}

interface ImpactTuning {
  /** Thump pitch drop f0 → f1 (Hz), level and -60 dB time. */
  f0: number;
  f1: number;
  body: number;
  bodyDecay: number;
  click: number;
  clickDecay: number;
  texFreq: number;
  texPeak: number;
  texDecay: number;
  sub: number;
  subDecay: number;
  tail: number;
  tailDecay: number;
  sizzle: number;
}

export const IMPACT: Readonly<Record<HitWeight, ImpactTuning>> = {
  light: {
    f0: 140,
    f1: 55,
    body: 0.42,
    bodyDecay: 0.16,
    click: 0.6,
    clickDecay: 0.018,
    texFreq: 1500,
    texPeak: 0.45,
    texDecay: 0.08,
    sub: 0,
    subDecay: 0,
    tail: 0,
    tailDecay: 0,
    sizzle: 0.14,
  },
  medium: {
    f0: 135,
    f1: 50,
    body: 0.48,
    bodyDecay: 0.22,
    click: 0.65,
    clickDecay: 0.022,
    texFreq: 1200,
    texPeak: 0.5,
    texDecay: 0.1,
    sub: 0.18,
    subDecay: 0.3,
    tail: 0,
    tailDecay: 0,
    sizzle: 0.2,
  },
  heavy: {
    f0: 120,
    f1: 44,
    body: 0.5,
    bodyDecay: 0.3,
    click: 0.7,
    clickDecay: 0.026,
    texFreq: 950,
    texPeak: 0.52,
    texDecay: 0.14,
    sub: 0.42,
    subDecay: 0.5,
    tail: 0.24,
    tailDecay: 0.6,
    sizzle: 0.3,
  },
  burst: {
    f0: 110,
    f1: 38,
    body: 0.5,
    bodyDecay: 0.36,
    click: 0.75,
    clickDecay: 0.03,
    texFreq: 850,
    texPeak: 0.55,
    texDecay: 0.16,
    sub: 0.5,
    subDecay: 0.7,
    tail: 0.3,
    tailDecay: 0.85,
    sizzle: 0.45,
  },
};

export const impactThump: SoundFn<HitWeight> = (s, weight) => {
  const w = IMPACT[weight];
  return done(
    s,
    tone(s, {
      wave: 'sine',
      freq: pts(0, w.f0, w.bodyDecay * 0.35, w.f1),
      attack: 0.0015,
      decay: w.bodyDecay,
      peak: w.body,
      drive: 1.5,
    }),
  );
};

export const impact: SoundFn<ImpactParams> = (s, p) => {
  const w = IMPACT[p.weight];
  const crit = p.crit ? 1.25 : 1;
  const ends = [
    impactThump(s, p.weight) + s.t,
    noise(s, {
      type: 'highpass',
      freq: p.hurt ? 1200 : 1800,
      attack: 0.0005,
      decay: w.clickDecay,
      peak: w.click * crit,
    }),
    p.hurt
      ? noise(s, {
          type: 'lowpass',
          freq: pts(0, 1400, 0.08, 500),
          q: 1.2,
          at: 0.002,
          attack: 0.002,
          decay: w.texDecay * 1.3,
          peak: w.texPeak * 1.3,
        })
      : noise(s, {
          type: 'bandpass',
          freq: pts(0, w.texFreq * 1.6, 0.06, w.texFreq * 0.55),
          q: 1.3,
          at: 0.002,
          attack: 0.002,
          decay: w.texDecay,
          peak: w.texPeak,
        }),
  ];
  if (p.blade) {
    const shing = (p.crit ? 0.13 : 0.08) * (p.weight === 'light' ? 0.8 : 1);
    for (const [ratio, decay] of [
      [1, 0.1],
      [1.5, 0.075],
      [2.02, 0.05],
    ] as const) {
      ends.push(tone(s, { wave: 'sine', freq: 3150 * ratio, attack: 0.001, decay, peak: shing }));
    }
  }
  if (w.sub > 0) {
    ends.push(
      tone(s, {
        wave: 'sine',
        freq: pts(0, 64, w.subDecay * 0.5, 31),
        attack: 0.004,
        decay: w.subDecay,
        peak: w.sub,
      }),
    );
  }
  if (w.tail > 0) {
    ends.push(
      noise(s, {
        src: 'brown',
        type: 'lowpass',
        freq: pts(0, 500, w.tailDecay, 140),
        attack: 0.012,
        decay: w.tailDecay,
        peak: w.tail,
      }),
    );
  }
  if (p.element === 'thunder' || p.weight === 'burst') {
    ends.push(
      noise(s, {
        src: 'crackle',
        type: 'highpass',
        freq: 2800,
        attack: 0.002,
        decay: 0.12 + w.sizzle * 0.6,
        peak: w.sizzle * 2.2,
      }),
      noise(s, {
        type: 'bandpass',
        freq: 5200,
        q: 0.8,
        attack: 0.002,
        decay: 0.1 + w.sizzle * 0.3,
        peak: w.sizzle,
        tremolo: { rate: 75, depth: 0.5 },
      }),
    );
  }
  if (p.element === 'earth') {
    ends.push(
      noise(s, {
        src: 'crackle',
        type: 'bandpass',
        freq: 1100,
        q: 0.9,
        at: 0.004,
        attack: 0.004,
        decay: 0.24,
        peak: 0.6,
      }),
    );
  }
  return done(s, ...ends);
};

export interface ThunderParams {
  big: boolean;
}

export const thunder: SoundFn<ThunderParams> = (s, { big }) => {
  const r = s.rng;
  const ends = [
    noise(s, {
      type: 'highpass',
      freq: 450,
      attack: 0.0006,
      decay: 0.1,
      peak: big ? 1 : 0.8,
      drive: 2.5,
    }),
    tone(s, {
      wave: 'square',
      freq: pts(0, 3200, 0.035, 180),
      filter: { type: 'highpass', freq: 900 },
      attack: 0.0005,
      decay: 0.05,
      peak: big ? 0.3 : 0.24,
    }),
    noise(s, {
      src: 'crackle',
      type: 'highpass',
      freq: 2000,
      attack: 0.002,
      decay: big ? 0.45 : 0.3,
      peak: big ? 1 : 0.85,
    }),
    tone(s, {
      wave: 'sine',
      freq: pts(0, 75, 0.25, 34),
      at: 0.02,
      attack: 0.015,
      decay: big ? 0.9 : 0.6,
      peak: big ? 0.5 : 0.36,
      drive: 1.6,
    }),
  ];
  const splits = big ? 5 : 3;
  let at = 0.008;
  for (let i = 0; i < splits; i++) {
    at += 0.01 + r() * (big ? 0.03 : 0.02);
    ends.push(
      noise(s, {
        type: 'bandpass',
        freq: 1500 + r() * 4500,
        q: 1.5,
        at,
        attack: 0.0005,
        decay: 0.025 + r() * 0.03,
        peak: 0.7 * (1 - i / (splits + 1)),
      }),
    );
  }
  const roll: [number, number][] = [[0.12, 1]];
  let t = 0.12;
  for (let i = 0; i < (big ? 4 : 2); i++) {
    t += 0.16 + r() * 0.22;
    roll.push([t, (i % 2 ? 0.75 : 0.45) * (1 - i * 0.12) + r() * 0.1]);
  }
  ends.push(
    noise(s, {
      src: 'brown',
      type: 'lowpass',
      freq: pts(0, 520, t + 0.6, 130),
      shape: roll,
      decay: big ? 1.1 : 0.6,
      peak: big ? 0.45 : 0.32,
      drive: 1.5,
    }),
  );
  return done(s, ...ends);
};

export const charge: SoundFn<number> = (s, windup) =>
  done(
    s,
    tone(s, {
      wave: 'sawtooth',
      freq: pts(0, 80, windup, 190),
      filter: { type: 'bandpass', freq: pts(0, 500, windup, 2200), q: 2.5 },
      tremolo: { rate: 30, depth: 0.4 },
      attack: windup * 0.95,
      decay: 0.06,
      peak: 0.3,
    }),
    noise(s, {
      src: 'crackle',
      type: 'highpass',
      freq: 3000,
      attack: windup * 0.9,
      decay: 0.06,
      peak: 0.45,
    }),
  );

export const dash: SoundFn = (s) =>
  done(
    s,
    noise(s, { type: 'highpass', freq: 3000, attack: 0.0005, decay: 0.03, peak: 0.4 }),
    noise(s, {
      type: 'bandpass',
      freq: pts(0, 500, 0.14, 3600, 0.38, 1100),
      q: 1.3,
      attack: 0.14,
      decay: 0.24,
      peak: 0.8,
    }),
    tone(s, {
      wave: 'sawtooth',
      freq: pts(0, 70, 0.14, 210, 0.38, 120),
      filter: { type: 'bandpass', freq: 1300, q: 2 },
      tremolo: { rate: 45, depth: 0.45 },
      drive: 2,
      attack: 0.1,
      decay: 0.26,
      peak: 0.35,
    }),
    noise(s, {
      src: 'crackle',
      type: 'highpass',
      freq: 2600,
      attack: 0.03,
      hold: 0.1,
      decay: 0.2,
      peak: 0.7,
    }),
  );

export const dodge: SoundFn = (s) =>
  done(
    s,
    noise(s, {
      type: 'bandpass',
      freq: pts(0, 380, 0.07, 1900, 0.24, 520),
      q: 0.9,
      attack: 0.07,
      decay: 0.17,
      peak: 0.6,
    }),
    noise(s, {
      src: 'brown',
      type: 'lowpass',
      freq: pts(0, 180, 0.07, 420, 0.22, 160),
      attack: 0.06,
      decay: 0.16,
      peak: 0.5,
    }),
  );

const BELL: readonly (readonly [ratio: number, gain: number, decay: number])[] = [
  [1, 0.22, 1.1],
  [2.0, 0.07, 0.55],
  [2.76, 0.11, 0.45],
  [5.4, 0.05, 0.22],
  [8.93, 0.03, 0.12],
];

export const ting: SoundFn = (s) => {
  const ends = [
    noise(s, { type: 'highpass', freq: 5000, attack: 0.0005, decay: 0.012, peak: 0.25 }),
  ];
  for (const [f, at, level] of [
    [1568, 0, 1],
    [2349, 0.06, 0.35],
  ] as const) {
    for (const [ratio, gain, decay] of BELL) {
      ends.push(
        tone(s, {
          wave: 'sine',
          freq: (f * ratio) / s.rate,
          at,
          attack: 0.001,
          decay,
          peak: gain * level,
        }),
      );
    }
  }
  return done(s, ...ends);
};

export const stunBuzz: SoundFn<number> = (s, stunSeconds) => {
  const hold = clamp(stunSeconds * 0.5, 0.25, 0.7);
  const buzz = (freq: number) =>
    tone(s, {
      wave: 'sawtooth',
      freq,
      filter: { type: 'bandpass', freq: 1400, q: 1.2 },
      drive: 3,
      tremolo: { rate: 22, depth: 0.45 },
      attack: 0.01,
      hold,
      decay: 0.18,
      peak: 0.2,
    });
  return done(
    s,
    noise(s, { type: 'highpass', freq: 2500, attack: 0.0005, decay: 0.04, peak: 0.45 }),
    buzz(96),
    buzz(99.5),
    noise(s, {
      src: 'crackle',
      type: 'highpass',
      freq: 3000,
      attack: 0.005,
      hold,
      decay: 0.15,
      peak: 0.55,
    }),
  );
};

/** `size` 0 = small swarm tell, 1 = elite slam. */
export const warDrum: SoundFn<number> = (s, size) => {
  const f0 = lerp(175, 100, size);
  const f1 = lerp(110, 50, size);
  const decay = lerp(0.28, 0.75, size);
  const peak = lerp(0.4, 0.75, size);
  return done(
    s,
    tone(s, { wave: 'sine', freq: pts(0, f0, 0.09, f1), attack: 0.002, decay, peak, drive: 1.6 }),
    tone(s, {
      wave: 'sine',
      freq: pts(0, f0 * 1.59, 0.09, f1 * 1.59),
      attack: 0.002,
      decay: decay * 0.45,
      peak: peak * 0.25,
    }),
    noise(s, {
      type: 'bandpass',
      freq: pts(0, 900, 0.04, 300),
      q: 1,
      attack: 0.001,
      decay: 0.07,
      peak: peak * 0.5,
    }),
    noise(s, { type: 'highpass', freq: 2500, attack: 0.0005, decay: 0.008, peak: 0.12 }),
  );
};

export const stoneCrack: SoundFn = (s) => {
  const r = s.rng;
  const ends = [
    noise(s, { type: 'highpass', freq: 1100, attack: 0.0005, decay: 0.07, peak: 0.8, drive: 2 }),
    tone(s, {
      wave: 'sine',
      freq: pts(0, 105, 0.12, 46),
      at: 0.006,
      attack: 0.004,
      decay: 0.42,
      peak: 0.45,
      drive: 2,
    }),
    noise(s, {
      src: 'crackle',
      type: 'bandpass',
      freq: 1600,
      q: 0.7,
      at: 0.02,
      attack: 0.01,
      decay: 0.55,
      peak: 1.1,
    }),
  ];
  [0, 0.014, 0.031, 0.058, 0.09].forEach((at0, i) => {
    const at = at0 + r() * 0.006;
    const f = 1200 + r() * 2400;
    const level = 1 - i * 0.15;
    ends.push(
      noise(s, {
        type: 'highpass',
        freq: 1500,
        at,
        attack: 0.0005,
        decay: 0.012,
        peak: 0.45 * level,
      }),
      tone(s, {
        wave: 'sine',
        freq: f,
        at,
        attack: 0.0008,
        decay: 0.05 + r() * 0.03,
        peak: 0.18 * level,
      }),
      tone(s, { wave: 'sine', freq: f * 1.73, at, attack: 0.0008, decay: 0.04, peak: 0.1 * level }),
    );
  });
  return done(s, ...ends);
};

/** C D F G A (宮商角徵羽 on C), the same mode as the guqin ambience; also the evade ting's G6. */
export const CHIME_SCALE = [1046.5, 1174.66, 1396.91, 1567.98, 1760.0] as const;

export interface PurifyParams {
  big: boolean;
  chime: boolean;
}

/** 妖邪 death: a dark exhale that resolves into a purified chime (no chime for a fallen cultivator). */
export const purify: SoundFn<PurifyParams> = (s, { big, chime }) => {
  const note = CHIME_SCALE[Math.floor(s.rng() * CHIME_SCALE.length)]! * (big ? 0.5 : 1);
  const chimeAt = big ? 0.3 : 0.17;
  const ends = [
    noise(s, {
      type: 'lowpass',
      freq: big ? pts(0, 700, 0.5, 110) : pts(0, 900, 0.3, 150),
      q: 1.4,
      attack: big ? 0.05 : 0.03,
      decay: big ? 0.6 : 0.35,
      peak: big ? 0.65 : 0.6,
    }),
    tone(s, {
      wave: 'sine',
      freq: big ? pts(0, 82, 0.5, 46) : pts(0, 110, 0.3, 70),
      attack: 0.02,
      decay: big ? 0.7 : 0.4,
      peak: big ? 0.4 : 0.28,
    }),
  ];
  if (big) {
    ends.push(
      tone(s, {
        wave: 'sine',
        freq: pts(0, 90, 0.3, 40),
        attack: 0.003,
        decay: 0.4,
        peak: 0.45,
        drive: 1.6,
      }),
      noise(s, {
        src: 'crackle',
        type: 'lowpass',
        freq: 1800,
        at: 0.03,
        attack: 0.02,
        decay: 0.6,
        peak: 0.6,
      }),
    );
  }
  if (!chime) return done(s, ...ends);
  for (const [ratio, gain, decay] of BELL) {
    ends.push(
      tone(s, {
        wave: 'sine',
        freq: (note * ratio) / s.rate,
        at: chimeAt,
        attack: 0.004,
        decay: decay * (big ? 1.3 : 1),
        peak: gain * (big ? 0.6 : 0.7),
      }),
    );
  }
  ends.push(
    noise(s, {
      type: 'bandpass',
      freq: pts(0, 3000, 0.25, 7000),
      q: 2,
      at: chimeAt - 0.04,
      attack: 0.06,
      decay: 0.3,
      peak: 0.1,
    }),
  );
  return done(s, ...ends);
};

export const markChirp: SoundFn<number> = (s, stacks) => {
  const f = 3000 * (stacks >= 2 ? 1.335 : 1);
  return done(
    s,
    tone(s, {
      wave: 'sine',
      freq: pts(0, f * 0.8, 0.03, f),
      attack: 0.002,
      decay: 0.09,
      peak: 0.16,
    }),
    noise(s, {
      src: 'crackle',
      type: 'highpass',
      freq: 4000,
      attack: 0.001,
      decay: 0.06,
      peak: 0.4,
    }),
  );
};
