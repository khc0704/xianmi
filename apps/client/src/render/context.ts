import { Vector2, Vector3, type WebGPURenderer } from 'three/webgpu';
import { uniform } from 'three/tsl';
import type { QualityTier } from '../platform/quality';
import { paperColor } from './palette';

export const renderState: {
  postMRT: boolean;
  tier: QualityTier;
  renderer: WebGPURenderer | null;
} = {
  postMRT: false,
  tier: 'medium',
  renderer: null,
};

export const towardSun = uniform(new Vector3(-0.48, 0.78, -0.4).normalize());

export const windVector = uniform(new Vector2(1.1, 0.35));

export const focusPoint = uniform(new Vector3());

export const paperUniform = uniform(paperColor.clone());
