// Full-screen flash overlay (雷光閃屏 / hurt vignette). Owner: gameplay engineer.
// One element; a stronger flash replaces a weaker one. Never intercepts input.
import type { ScreenFlashSpec } from '../game/hitfeel';

export interface ScreenFlash {
  flash(spec: ScreenFlashSpec): void;
  /** Per rendered frame (real time). */
  update(dt: number): void;
  dispose(): void;
}

export function createScreenFlash(container: HTMLElement): ScreenFlash {
  const el = document.createElement('div');
  el.style.cssText =
    'position:absolute;inset:0;pointer-events:none;z-index:6;opacity:0;will-change:opacity';
  container.appendChild(el);
  let alpha = 0;
  let duration = 1;
  let t = 1;

  const current = () => (t < duration ? alpha * (1 - t / duration) ** 2 : 0);

  return {
    flash: (spec) => {
      if (!(spec.alpha > 0) || !(spec.duration > 0)) return;
      if (spec.alpha < current()) return;
      alpha = spec.alpha;
      duration = spec.duration;
      t = 0;
      el.style.background = spec.vignette
        ? `radial-gradient(ellipse at center, transparent 42%, ${spec.color} 100%)`
        : `radial-gradient(ellipse at center, ${spec.color} 0%, ${spec.color}cc 60%, ${spec.color}88 100%)`;
      el.style.opacity = String(alpha);
    },
    update: (dt) => {
      if (t >= duration) return;
      t += dt;
      el.style.opacity = current().toFixed(3);
    },
    dispose: () => el.remove(),
  };
}
