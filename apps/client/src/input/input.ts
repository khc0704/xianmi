// Input abstraction: keyboard / mouse on desktop, virtual joystick + buttons on touch.
// Owner: gameplay engineer.
// CONTRACT: game/ only ever sees `InputFrame`, never raw devices.
import type { QualitySettings } from '../platform/quality';

export interface InputFrame {
  /** Camera-relative intent: x = screen right, y = screen up. Magnitude 0..1. */
  moveX: number;
  moveY: number;
  /** Edge-triggered since the previous poll. */
  toggleFlight: boolean;
}

export interface InputSource {
  poll(): InputFrame;
  dispose(): void;
}

/** STUB — WASD / arrows + F only. */
export function createInput(_container: HTMLElement, _quality: QualitySettings): InputSource {
  const down = new Set<string>();
  let flightPressed = false;
  const onDown = (e: KeyboardEvent) => {
    if (e.code === 'KeyF' && !e.repeat) flightPressed = true;
    down.add(e.code);
  };
  const onUp = (e: KeyboardEvent) => down.delete(e.code);
  window.addEventListener('keydown', onDown);
  window.addEventListener('keyup', onUp);
  const axis = (neg: string[], pos: string[]) =>
    (pos.some((k) => down.has(k)) ? 1 : 0) - (neg.some((k) => down.has(k)) ? 1 : 0);
  return {
    poll: () => {
      const frame: InputFrame = {
        moveX: axis(['KeyA', 'ArrowLeft'], ['KeyD', 'ArrowRight']),
        moveY: axis(['KeyS', 'ArrowDown'], ['KeyW', 'ArrowUp']),
        toggleFlight: flightPressed,
      };
      flightPressed = false;
      return frame;
    },
    dispose: () => {
      window.removeEventListener('keydown', onDown);
      window.removeEventListener('keyup', onUp);
    },
  };
}
