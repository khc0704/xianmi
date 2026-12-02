// Mouse device: pointer position = aim (game/ ray-casts it onto the ground), left button = attack
// (hold to keep attacking). Owner: gameplay engineer. Internal to input/.
// Only `pointerType === 'mouse'` is handled here; touch / pen go to the on-screen controls.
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
      e.preventDefault(); // no text selection / focus stealing
      attack.down(nowSec());
      try {
        container.setPointerCapture(e.pointerId); // keep the release even if the cursor leaves
      } catch {
        // ignore
      }
    }
  };
  const onUp = (e: PointerEvent) => {
    if (e.pointerType === 'mouse' && e.button === 0 && attack.held) attack.up();
  };
  const onContextMenu = (e: MouseEvent) => e.preventDefault(); // right button reserved for later
  const reset = () => attack.reset();
  const onVisibility = () => {
    if (document.hidden) reset();
  };

  container.addEventListener('pointermove', onMove);
  container.addEventListener('pointerdown', onDown);
  container.addEventListener('pointerup', onUp);
  container.addEventListener('pointercancel', onUp);
  container.addEventListener('contextmenu', onContextMenu);
  window.addEventListener('blur', reset);
  document.addEventListener('visibilitychange', onVisibility);

  return {
    sample: () => {
      const n = attack.take(nowSec());
      return {
        moveX: 0,
        moveY: 0,
        flightPresses: 0,
        presses: n > 0 ? { attack: n } : undefined,
        aim: hasPointer ? { kind: 'pointer', ndcX, ndcY } : undefined,
      };
    },
    reset,
    dispose: () => {
      container.removeEventListener('pointermove', onMove);
      container.removeEventListener('pointerdown', onDown);
      container.removeEventListener('pointerup', onUp);
      container.removeEventListener('pointercancel', onUp);
      container.removeEventListener('contextmenu', onContextMenu);
      window.removeEventListener('blur', reset);
      document.removeEventListener('visibilitychange', onVisibility);
    },
  };
}
