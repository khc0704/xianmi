import { HoldRepeat } from './hold-repeat';
import { nowSec, type DeviceSample } from './device';

export interface MouseDevice {
  sample(): DeviceSample;
  reset(): void;
  dispose(): void;
}

export function createMouse(container: HTMLElement): MouseDevice {
  const attack = new HoldRepeat();
  let ndcX = 0;
  let ndcY = 0;
  let hasPointer = false;
  let zoomSteps = 0;

  const updateAim = (e: PointerEvent) => {
    const r = container.getBoundingClientRect();
    if (r.width <= 0 || r.height <= 0) return;
    ndcX = ((e.clientX - r.left) / r.width) * 2 - 1;
    ndcY = -(((e.clientY - r.top) / r.height) * 2 - 1);
    hasPointer = true;
  };

  const onMove = (e: PointerEvent) => {
    if (e.pointerType === 'mouse') updateAim(e);
  };
  const onDown = (e: PointerEvent) => {
    if (e.pointerType !== 'mouse') return;
    updateAim(e);
    if (e.button === 0) {
      e.preventDefault();
      attack.down(nowSec());
      try {
        container.setPointerCapture(e.pointerId);
      } catch {}
    }
  };
  const onUp = (e: PointerEvent) => {
    if (e.pointerType === 'mouse' && e.button === 0 && attack.held) attack.up();
  };
  const onContextMenu = (e: MouseEvent) => e.preventDefault();
  const onWheel = (e: WheelEvent) => {
    if (e.ctrlKey) return;
    e.preventDefault();
    zoomSteps += wheelSteps(e);
  };
  const reset = () => attack.reset();
  const onVisibility = () => {
    if (document.hidden) reset();
  };

  container.addEventListener('pointermove', onMove);
  container.addEventListener('pointerdown', onDown);
  container.addEventListener('pointerup', onUp);
  container.addEventListener('pointercancel', onUp);
  container.addEventListener('contextmenu', onContextMenu);
  container.addEventListener('wheel', onWheel, { passive: false });
  window.addEventListener('blur', reset);
  document.addEventListener('visibilitychange', onVisibility);

  return {
    sample: () => {
      const n = attack.take(nowSec());
      const zoom = zoomSteps;
      zoomSteps = 0;
      return {
        moveX: 0,
        moveY: 0,
        flightPresses: 0,
        presses: n > 0 ? { attack: n } : undefined,
        aim: hasPointer ? { kind: 'pointer', ndcX, ndcY } : undefined,
        zoom: zoom || undefined,
      };
    },
    reset: () => {
      reset();
      zoomSteps = 0;
    },
    dispose: () => {
      container.removeEventListener('pointermove', onMove);
      container.removeEventListener('pointerdown', onDown);
      container.removeEventListener('pointerup', onUp);
      container.removeEventListener('pointercancel', onUp);
      container.removeEventListener('contextmenu', onContextMenu);
      container.removeEventListener('wheel', onWheel);
      window.removeEventListener('blur', reset);
      document.removeEventListener('visibilitychange', onVisibility);
    },
  };
}

const WHEEL_PIXELS_PER_STEP = 100;
const WHEEL_LINES_PER_STEP = 3;
const MAX_STEPS_PER_EVENT = 3;

export function wheelSteps(e: Pick<WheelEvent, 'deltaY' | 'deltaMode'>): number {
  if (!Number.isFinite(e.deltaY)) return 0;
  const steps =
    e.deltaMode === 1
      ? e.deltaY / WHEEL_LINES_PER_STEP
      : e.deltaMode === 2
        ? e.deltaY * MAX_STEPS_PER_EVENT
        : e.deltaY / WHEEL_PIXELS_PER_STEP;
  return Math.max(-MAX_STEPS_PER_EVENT, Math.min(MAX_STEPS_PER_EVENT, steps));
}
