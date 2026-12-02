// Render-module shared state: global uniforms (sun, wind, focus) and the active post configuration.
// Internal to render/ — other modules go through the contracts in renderer/scenery/characters.
// Owner: technical artist (render team).
import { Vector2, Vector3 } from 'three/webgpu';
import { uniform } from 'three/tsl';
import { paperColor } from './palette';

/**
 * Set by createRenderer before scenery/characters are built (main.ts call order).
 * `mrt` = the ink post chain is active, so ink materials also write the normal/outline buffer.
 */
export const renderState = {
  mrt: false,
};

/** Direction *towards* the light (world space). Upper-left-front, like a painter's light. */
export const sunDirection = uniform(new Vector3(-0.55, 0.78, 0.32).normalize());

/** Horizontal wind (world XZ, m/s-ish). Drives grass, bamboo, petals, mist, robes. */
export const windVector = uniform(new Vector2(1.1, 0.35));

/** The point the camera follows (updated by Scenery.update). Particles/mist live around it. */
export const focusPoint = uniform(new Vector3());

/** Paper colour as a uniform so fog, mist and post share one value. */
export const paperUniform = uniform(paperColor.clone());
