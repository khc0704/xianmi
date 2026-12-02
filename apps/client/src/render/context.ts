import { Vector2, Vector3 } from 'three/webgpu';
import { uniform } from 'three/tsl';
import type { QualityTier } from '../platform/quality';
import { paperColor } from './palette';

export const renderState: { writeOutlineBuffer: boolean; tier: QualityTier } = {
  writeOutlineBuffer: false,
  tier: 'medium',
};

export const towardSun = uniform(new Vector3(-0.55, 0.78, 0.32).normalize());

export const windVector = uniform(new Vector2(1.1, 0.35));

export const focusPoint = uniform(new Vector3());

export const paperUniform = uniform(paperColor.clone());
