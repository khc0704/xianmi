import type { EntityId } from '@xianmi/shared';
import type { Rng, Synth } from './dsp';
import type { Bus } from './mixer';
import type { Placement } from './spatial';

export type SoundKind =
  | 'swish'
  | 'impact'
  | 'hurt'
  | 'thunder'
  | 'burst'
  | 'charge'
  | 'dash'
  | 'dodge'
  | 'evade'
  | 'stun'
  | 'drum'
  | 'stone'
  | 'death'
  | 'mark';

export interface VoiceRule {
  /** Concurrent voices of this kind; the oldest is stolen past it. */
  max: number;
  /** Minimum seconds between two starts with the same merge key. */
  interval: number;
  /** Instances kept per merge key per tick; the rest fold into them. */
  perTick: number;
  priority: number;
  reverb: number;
  /** Random pitch spread in cents (±). */
  cents: number;
  gain: number;
  /** Nominal dry peak at unity gain, used by the loudness budget. */
  level: number;
}

export const VOICE_LIMIT = 24;

export const RULES: Readonly<Record<SoundKind, VoiceRule>> = {
  swish: {
    max: 4,
    interval: 0.03,
    perTick: 1,
    priority: 6,
    reverb: 0.05,
    cents: 40,
    gain: 0.8,
    level: 0.6,
  },
  impact: {
    max: 8,
    interval: 0.045,
    perTick: 2,
    priority: 5,
    reverb: 0.08,
    cents: 70,
    gain: 1,
    level: 0.6,
  },
  hurt: {
    max: 2,
    interval: 0.06,
    perTick: 1,
    priority: 8,
    reverb: 0.06,
    cents: 40,
    gain: 1.1,
    level: 0.6,
  },
  thunder: {
    max: 2,
    interval: 0.15,
    perTick: 1,
    priority: 9,
    reverb: 0.35,
    cents: 50,
    gain: 1,
    level: 1.1,
  },
  burst: {
    max: 3,
    interval: 0.08,
    perTick: 1,
    priority: 7,
    reverb: 0.25,
    cents: 80,
    gain: 0.85,
    level: 1,
  },
  charge: {
    max: 2,
    interval: 0.1,
    perTick: 1,
    priority: 6,
    reverb: 0.1,
    cents: 20,
    gain: 0.8,
    level: 0.2,
  },
  dash: {
    max: 2,
    interval: 0.1,
    perTick: 1,
    priority: 6,
    reverb: 0.1,
    cents: 30,
    gain: 0.85,
    level: 0.4,
  },
  dodge: {
    max: 2,
    interval: 0.08,
    perTick: 1,
    priority: 6,
    reverb: 0.04,
    cents: 40,
    gain: 0.8,
    level: 0.25,
  },
  evade: {
    max: 2,
    interval: 0.12,
    perTick: 1,
    priority: 8,
    reverb: 0.3,
    cents: 10,
    gain: 0.9,
    level: 0.3,
  },
  stun: {
    max: 3,
    interval: 0.1,
    perTick: 1,
    priority: 5,
    reverb: 0.1,
    cents: 60,
    gain: 0.7,
    level: 0.4,
  },
  drum: {
    max: 4,
    interval: 0.12,
    perTick: 1,
    priority: 4,
    reverb: 0.25,
    cents: 40,
    gain: 0.9,
    level: 0.5,
  },
  stone: {
    max: 2,
    interval: 0.15,
    perTick: 1,
    priority: 7,
    reverb: 0.2,
    cents: 60,
    gain: 0.95,
    level: 0.6,
  },
  death: {
    max: 6,
    interval: 0.06,
    perTick: 2,
    priority: 3,
    reverb: 0.2,
    cents: 40,
    gain: 0.8,
    level: 0.35,
  },
  mark: {
    max: 3,
    interval: 0.05,
    perTick: 1,
    priority: 2,
    reverb: 0.1,
    cents: 30,
    gain: 0.7,
    level: 0.1,
  },
};

/** Sounds starting within `window` s of each other share `level` of summed nominal peak. */
export const BUDGET = { window: 0.025, level: 1.6, floor: 0.25 } as const;

/** Thickening offsets for the instances that survive a merged volley. */
const VOLLEY_OFFSETS = [0, 0.011, 0.024] as const;
const STEAL_FADE = 0.025;
const CARRY_WINDOW = 0.25;
const MAX_VOLLEY_BOOST = 1.5;

export interface SoundRequest {
  kind: SoundKind;
  key: string;
  priority: number;
  level: number;
  placement: Placement;
  delay: number;
  gain: number;
  owner?: EntityId;
  interruptible?: boolean;
  build: (s: Synth) => number;
}

interface Voice {
  kind: SoundKind;
  priority: number;
  level: number;
  start: number;
  end: number;
  gain: GainNode;
  sources: AudioScheduledSourceNode[];
  owner?: EntityId;
  interruptible: boolean;
}

export interface VoiceStats {
  started: number;
  merged: number;
  dropped: number;
  stolen: number;
  cancelled: number;
  ducked: number;
  peakVoices: number;
}

export interface VoicePool {
  play(requests: readonly SoundRequest[], now: number): void;
  cancelOwner(owner: EntityId, now: number): void;
  active(now: number): number;
  readonly stats: VoiceStats;
}

export interface VoiceOptions {
  rate?: number;
  gain?: number;
  placement?: Placement;
  reverb?: number;
}

/** Wires one voice (gain → air lowpass → pan → dry, plus a reverb send) and builds the sound. */
export function startVoice(
  ac: BaseAudioContext,
  bus: Bus,
  t: number,
  rng: Rng,
  build: (s: Synth) => number,
  o: VoiceOptions = {},
): { gain: GainNode; sources: AudioScheduledSourceNode[]; duration: number } {
  const gain = ac.createGain();
  gain.gain.value = o.gain ?? 1;
  const pan = ac.createStereoPanner();
  pan.pan.value = o.placement?.pan ?? 0;
  const lowpass = o.placement?.lowpass ?? 0;
  if (lowpass > 0) {
    const lp = ac.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.value = lowpass;
    gain.connect(lp).connect(pan);
  } else {
    gain.connect(pan);
  }
  pan.connect(bus.dry);
  if (o.reverb) {
    const send = ac.createGain();
    send.gain.value = o.reverb;
    gain.connect(send).connect(bus.wet);
  }
  const sources: AudioScheduledSourceNode[] = [];
  const duration = build({ ac, out: gain, t, rate: o.rate ?? 1, rng, sources });
  return { gain, sources, duration };
}

function silence(v: Voice, at: number): void {
  v.gain.gain.cancelScheduledValues(at);
  v.gain.gain.setTargetAtTime(0, at, STEAL_FADE / 4);
  const stopAt = at + STEAL_FADE;
  for (const src of v.sources) {
    try {
      src.stop(stopAt);
    } catch {
      /* already stopped */
    }
  }
  v.end = Math.min(v.end, stopAt);
}

/** `managed: false` admits every request unmerged (comparison renders only). */
export function createVoicePool(
  ac: BaseAudioContext,
  bus: Bus,
  rng: Rng,
  managed = true,
): VoicePool {
  const voices: Voice[] = [];
  const lastStart = new Map<string, number>();
  const carry = new Map<string, number>();
  const stats: VoiceStats = {
    started: 0,
    merged: 0,
    dropped: 0,
    stolen: 0,
    cancelled: 0,
    ducked: 0,
    peakVoices: 0,
  };

  const prune = (now: number) => {
    for (let i = voices.length - 1; i >= 0; i--) if (voices[i]!.end <= now) voices.splice(i, 1);
  };

  const steal = (v: Voice, now: number) => {
    silence(v, now);
    voices.splice(voices.indexOf(v), 1);
    stats.stolen++;
  };

  const victim = (pool: readonly Voice[]): Voice | undefined =>
    pool.reduce<Voice | undefined>(
      (best, v) =>
        !best ||
        v.priority < best.priority ||
        (v.priority === best.priority && v.start < best.start)
          ? v
          : best,
      undefined,
    );

  const admit = (r: SoundRequest, now: number): boolean => {
    const rule = RULES[r.kind];
    const ofKind = voices.filter((v) => v.kind === r.kind);
    if (ofKind.length >= rule.max) steal(victim(ofKind)!, now);
    if (voices.length >= VOICE_LIMIT) {
      const v = victim(voices)!;
      if (v.priority > r.priority) return false;
      steal(v, now);
    }
    return true;
  };

  const duck = (start: number, level: number): number => {
    let load = 0;
    for (const v of voices) if (Math.abs(v.start - start) < BUDGET.window) load += v.level;
    const room = BUDGET.level - load;
    if (level <= room) return 1;
    stats.ducked++;
    return Math.max(BUDGET.floor, room / level);
  };

  const merge = (requests: readonly SoundRequest[], now: number): SoundRequest[] => {
    const groups = new Map<string, SoundRequest[]>();
    for (const r of requests) {
      const g = groups.get(r.key);
      if (g) g.push(r);
      else groups.set(r.key, [r]);
    }
    const out: SoundRequest[] = [];
    for (const [key, group] of groups) {
      const rule = RULES[group[0]!.kind];
      const last = lastStart.get(key);
      const due = Math.min(...group.map((r) => now + r.delay));
      if (last !== undefined && due - last < rule.interval) {
        carry.set(key, (carry.get(key) ?? 0) + group.length);
        stats.merged += group.length;
        continue;
      }
      const carried = last !== undefined && due - last < CARRY_WINDOW ? (carry.get(key) ?? 0) : 0;
      carry.delete(key);
      group.sort((a, b) => b.priority - a.priority || b.placement.gain - a.placement.gain);
      const keep = group.slice(0, rule.perTick);
      stats.merged += group.length - keep.length;
      const folded = (group.length + carried) / keep.length;
      const boost = Math.min(MAX_VOLLEY_BOOST, 1 + 0.3 * Math.log2(folded));
      keep.forEach((r, i) => {
        out.push({
          ...r,
          delay: r.delay + (keep.length > 1 ? (VOLLEY_OFFSETS[i] ?? 0) : 0),
          gain: r.gain * (i === 0 ? boost : 0.6),
        });
      });
      lastStart.set(key, due);
    }
    return out.sort((a, b) => b.priority - a.priority);
  };

  return {
    stats,
    play(requests, now) {
      prune(now);
      for (const r of managed ? merge(requests, now) : requests) {
        if (managed && !admit(r, now)) {
          stats.dropped++;
          continue;
        }
        const rule = RULES[r.kind];
        const t = now + r.delay;
        const rate = 2 ** (((rng() * 2 - 1) * rule.cents) / 1200);
        const variance = 10 ** (((rng() * 2 - 1) * 1.5) / 20);
        const g = r.gain * rule.gain * r.placement.gain * variance;
        const ducking = managed ? duck(t, r.level * g) : 1;
        const { gain, sources, duration } = startVoice(ac, bus, t, rng, r.build, {
          rate,
          gain: g * ducking,
          placement: r.placement,
          reverb: rule.reverb,
        });
        voices.push({
          kind: r.kind,
          priority: r.priority,
          level: r.level * g * ducking,
          start: t,
          end: t + duration,
          gain,
          sources,
          owner: r.owner,
          interruptible: r.interruptible ?? false,
        });
        stats.started++;
      }
      stats.peakVoices = Math.max(stats.peakVoices, voices.length);
    },
    cancelOwner(owner, now) {
      for (let i = voices.length - 1; i >= 0; i--) {
        const v = voices[i]!;
        if (v.owner !== owner || v.end <= now) continue;
        if (v.start > now || v.interruptible) {
          silence(v, now);
          voices.splice(i, 1);
          stats.cancelled++;
        }
      }
    },
    active(now) {
      prune(now);
      return voices.length;
    },
  };
}
