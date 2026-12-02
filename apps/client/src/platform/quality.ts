export type QualityTier = 'low' | 'medium' | 'high';

export interface QualitySettings {
  tier: QualityTier;
  pixelRatio: number;
  antialias: boolean;
  postProcessing: boolean;
  particleBudget: number;
  isTouch: boolean;
  reason?: string;
}

const PRESETS: Record<QualityTier, Omit<QualitySettings, 'tier' | 'isTouch' | 'reason'>> = {
  low: { pixelRatio: 1, antialias: false, postProcessing: false, particleBudget: 200 },
  medium: { pixelRatio: 1.5, antialias: true, postProcessing: true, particleBudget: 800 },
  high: { pixelRatio: 2, antialias: true, postProcessing: true, particleBudget: 3000 },
};

const PIXEL_BUDGET_MP: Record<QualityTier, number> = { low: 1.2, medium: 2.5, high: 5.5 };
const MIN_PIXEL_RATIO = 0.75;

export interface DeviceSignals {
  touch: boolean;
  screenShort: number;
  cores?: number;
  memoryGB?: number;
  dpr: number;
}

export function readDeviceSignals(): DeviceSignals {
  const mq = (q: string) => window.matchMedia?.(q).matches ?? false;
  const nav = navigator as Navigator & { deviceMemory?: number };
  const touchOverride = new URLSearchParams(location.search).get('touch');
  const touch =
    touchOverride === '1'
      ? true
      : touchOverride === '0'
        ? false
        : mq('(pointer: coarse)') || (navigator.maxTouchPoints > 0 && !mq('(any-pointer: fine)'));
  const sw = window.screen?.width || window.innerWidth;
  const sh = window.screen?.height || window.innerHeight;
  const cores = nav.hardwareConcurrency > 0 ? nav.hardwareConcurrency : undefined;
  const memoryGB =
    typeof nav.deviceMemory === 'number' && nav.deviceMemory > 0 ? nav.deviceMemory : undefined;
  return {
    touch,
    screenShort: Math.min(sw, sh),
    cores,
    memoryGB,
    dpr: window.devicePixelRatio || 1,
  };
}

export function chooseTier(sig: DeviceSignals): { tier: QualityTier; reason: string } {
  const parts: string[] = [];
  parts.push(sig.touch ? 'touch' : 'fine-ptr');
  parts.push(`${sig.screenShort}px`);
  if (sig.cores !== undefined) parts.push(`${sig.cores}c`);
  if (sig.memoryGB !== undefined) parts.push(`${sig.memoryGB}GB`);
  const why = parts.join(' ');

  const cores = sig.cores ?? 4;
  const mem = sig.memoryGB;
  const veryWeak = cores <= 2 || (mem !== undefined && mem <= 2);
  if (veryWeak) return { tier: 'low', reason: `${why} → weak cpu/ram` };

  if (sig.touch) {
    const phone = sig.screenShort < 600;
    if (mem !== undefined && mem <= 4) {
      return { tier: 'low', reason: `${why} → budget ${phone ? 'phone' : 'tablet'}` };
    }
    return { tier: 'medium', reason: `${why} → ${phone ? 'phone' : 'tablet'}` };
  }

  if (cores <= 4 || (mem !== undefined && mem <= 4)) {
    return { tier: 'medium', reason: `${why} → modest desktop` };
  }
  return { tier: 'high', reason: `${why} → desktop` };
}

export function choosePixelRatio(
  tier: QualityTier,
  dpr: number,
  cssWidth: number,
  cssHeight: number,
): number {
  const byPreset = Math.min(dpr, PRESETS[tier].pixelRatio);
  const cssPixels = Math.max(1, cssWidth * cssHeight);
  const byBudget = Math.sqrt((PIXEL_BUDGET_MP[tier] * 1e6) / cssPixels);
  const pr = Math.min(byPreset, byBudget);
  return Math.max(Math.min(MIN_PIXEL_RATIO, dpr), Math.round(pr * 100) / 100);
}

export function detectQuality(): QualitySettings {
  const sig = readDeviceSignals();
  const override = new URLSearchParams(location.search).get('quality');
  const auto = chooseTier(sig);
  const overridden = override === 'low' || override === 'medium' || override === 'high';
  const tier: QualityTier = overridden ? override : auto.tier;
  const preset = PRESETS[tier];
  return {
    tier,
    isTouch: sig.touch,
    ...preset,
    pixelRatio: choosePixelRatio(tier, sig.dpr, window.innerWidth, window.innerHeight),
    reason: overridden ? `?quality=${tier} (auto: ${auto.reason})` : auto.reason,
  };
}
