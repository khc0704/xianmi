// DOM overlay HUD (debug info now; game UI later). Owner: gameplay engineer.
// CONTRACT: `createHud` + `Hud` are consumed by main.ts and game/.
import './hud.css';
import type { QualitySettings } from '../platform/quality';
import { STRINGS } from './strings';

export interface HudInfo {
  backend: 'webgpu' | 'webgl2';
  quality: QualitySettings;
}

export interface HudStats {
  mode: string;
  /** Interpolated player position / altitude (m). */
  x?: number;
  z?: number;
  altitude?: number;
  /** Planar speed (m/s). */
  speed?: number;
  /** Renderer draw calls / triangles in the last rendered frame. */
  drawCalls?: number;
  triangles?: number;
  /** Simulation ticks run this frame. */
  ticks?: number;
  /** Device driving movement this frame. */
  device?: string;
  /** Combat: entities in the world, living enemies, wave number, events this frame. */
  entities?: number;
  enemies?: number;
  wave?: number;
  events?: number;
  /** Player action state (cast / dodge / hitstun…) and current skill. */
  action?: string;
}

export interface Hud {
  /** Called once per rendered frame. `dt` is the real (unclamped) frame time in seconds. */
  update(dt: number, stats: HudStats): void;
  /** Show / hide the debug panel (also toggled with the ` key). */
  setDebugVisible?(visible: boolean): void;
}

/** How often the debug text is rewritten (Hz); FPS is smoothed continuously. */
const TEXT_RATE = 4;
const FPS_SMOOTHING = 0.5;

export function createHud(container: HTMLElement, info: HudInfo): Hud {
  const root = document.createElement('div');
  root.className = 'xm-hud';
  container.appendChild(root);

  // --- Debug panel -------------------------------------------------------------------------
  const panel = document.createElement('pre');
  panel.className = 'xm-hud-debug';
  root.appendChild(panel);
  const flag = new URLSearchParams(location.search).get('hud');
  let debugVisible = flag === '1' ? true : flag === '0' ? false : import.meta.env.DEV;
  const applyVisibility = () => panel.classList.toggle('is-hidden', !debugVisible);
  applyVisibility();

  const onKey = (e: KeyboardEvent) => {
    if (e.code !== 'Backquote' || e.repeat || e.ctrlKey || e.metaKey || e.altKey) return;
    debugVisible = !debugVisible;
    applyVisibility();
  };
  window.addEventListener('keydown', onKey);

  // --- Portrait hint (phones only; never blocks input) -----------------------------------------
  const hint = document.createElement('div');
  hint.className = 'xm-hud-rotate';
  hint.setAttribute('role', 'status');
  hint.innerHTML =
    '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="7" y="3" width="10" height="18" rx="2"/>' +
    '<path d="M3 13a9 9 0 0 0 7 7M21 11a9 9 0 0 0-7-7"/><path d="M8 18.5l2 1.5-1.5 2M16 5.5L14 4l1.5-2"/></svg>' +
    `<div class="xm-hud-rotate-text"><span lang="zh-Hant">${STRINGS.rotateHint['zh-Hant']}</span>` +
    `<span lang="en">${STRINGS.rotateHint.en}</span></div>`;
  root.appendChild(hint);
  const isPhone = () =>
    info.quality.isTouch && Math.min(window.screen?.width ?? 0, window.screen?.height ?? 0) < 600;
  const portraitQuery = window.matchMedia?.('(orientation: portrait)');
  let dimTimer = 0;
  const updateHint = () => {
    const show = isPhone() && (portraitQuery?.matches ?? window.innerHeight > window.innerWidth);
    hint.classList.toggle('is-visible', show);
    hint.classList.remove('is-dim');
    window.clearTimeout(dimTimer);
    // After a few seconds fade back so it does not compete with play.
    if (show) dimTimer = window.setTimeout(() => hint.classList.add('is-dim'), 5000);
  };
  portraitQuery?.addEventListener?.('change', updateHint);
  window.addEventListener('resize', updateHint);
  updateHint();

  // --- Stats -------------------------------------------------------------------------------
  let avgDt = 1 / 60;
  let sinceText = Infinity;
  const header = `${info.backend} · ${info.quality.tier} · pr ${info.quality.pixelRatio}${info.quality.isTouch ? ' · touch' : ''}`;
  const reason = info.quality.reason ? `\n${info.quality.reason}` : '';
  const f1 = (v: number | undefined) => (v === undefined ? '–' : v.toFixed(1));

  return {
    update: (dt, stats) => {
      if (dt > 0 && Number.isFinite(dt)) {
        // Frame-time EMA; clamp outliers (tab switches) so one hitch doesn't skew the reading.
        const k = 1 - Math.exp(-Math.min(dt, 0.25) / FPS_SMOOTHING);
        avgDt += (Math.min(dt, 0.25) - avgDt) * k;
      }
      sinceText += dt;
      if (!debugVisible || sinceText < 1 / TEXT_RATE) return;
      sinceText = 0;
      const lines = [
        `${(1 / avgDt).toFixed(0).padStart(3)} fps  ${(avgDt * 1000).toFixed(1)} ms`,
        header + reason,
        `mode ${stats.mode}${stats.device ? ` · ${stats.device}` : ''}${stats.ticks !== undefined ? ` · ${stats.ticks} tick` : ''}`,
        `pos ${f1(stats.x)}, ${f1(stats.z)}  alt ${f1(stats.altitude)}  v ${f1(stats.speed)}`,
      ];
      if (stats.entities !== undefined) {
        lines.push(
          `ent ${stats.entities}  foes ${stats.enemies ?? '–'}  wave ${stats.wave ?? '–'}  ev ${stats.events ?? 0}${stats.action ? `  ${stats.action}` : ''}`,
        );
      }
      if (stats.drawCalls !== undefined) {
        lines.push(
          `draws ${stats.drawCalls}${stats.triangles !== undefined ? `  tris ${Math.round(stats.triangles).toLocaleString('en')}` : ''}`,
        );
      }
      panel.textContent = lines.join('\n');
    },
    setDebugVisible: (visible) => {
      debugVisible = visible;
      applyVisibility();
    },
  };
}
