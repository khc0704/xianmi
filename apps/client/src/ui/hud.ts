// DOM overlay HUD (debug info now; game UI later). Owner: gameplay engineer.
// CONTRACT: `createHud` + `Hud` are consumed by main.ts and game/.
import type { QualitySettings } from '../platform/quality';

export interface HudInfo {
  backend: 'webgpu' | 'webgl2';
  quality: QualitySettings;
}

export interface Hud {
  /** Called once per rendered frame. */
  update(dt: number, stats: { mode: string }): void;
}

/** STUB — plain text line. */
export function createHud(container: HTMLElement, info: HudInfo): Hud {
  const el = document.createElement('div');
  el.style.cssText =
    'position:absolute;left:8px;top:8px;font:12px monospace;color:#2b2620;pointer-events:none';
  container.appendChild(el);
  return {
    update: (_dt, stats) => {
      el.textContent = `${info.backend} · ${info.quality.tier} · ${stats.mode}`;
    },
  };
}
