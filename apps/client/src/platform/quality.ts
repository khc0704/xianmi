// Device quality tiers. Owner: gameplay/client engineer.
// CONTRACT: keep exported names and field meanings stable; other teams read these.

export type QualityTier = 'low' | 'medium' | 'high';

export interface QualitySettings {
  tier: QualityTier;
  /** Device pixel ratio to render at (already clamped). */
  pixelRatio: number;
  antialias: boolean;
  /** Whether the ink-wash post-processing chain runs. */
  postProcessing: boolean;
  /** Upper bound on live particles for VFX/ambient effects. */
  particleBudget: number;
  /** Primary input is touch (show on-screen controls). */
  isTouch: boolean;
}

const PRESETS: Record<QualityTier, Omit<QualitySettings, 'tier' | 'isTouch'>> = {
  low: { pixelRatio: 1, antialias: false, postProcessing: false, particleBudget: 200 },
  medium: { pixelRatio: 1.5, antialias: true, postProcessing: true, particleBudget: 800 },
  high: { pixelRatio: 2, antialias: true, postProcessing: true, particleBudget: 3000 },
};

/** STUB — replace with real device heuristics. Supports `?quality=low|medium|high` override. */
export function detectQuality(): QualitySettings {
  const isTouch = window.matchMedia('(pointer: coarse)').matches;
  const override = new URLSearchParams(location.search).get('quality');
  const tier: QualityTier =
    override === 'low' || override === 'medium' || override === 'high'
      ? override
      : isTouch
        ? 'medium'
        : 'high';
  const preset = PRESETS[tier];
  return {
    tier,
    isTouch,
    ...preset,
    pixelRatio: Math.min(window.devicePixelRatio || 1, preset.pixelRatio),
  };
}
