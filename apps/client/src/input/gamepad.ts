// Gamepad device (Gamepad API, polled): left stick / d-pad to move, A (Cross) or Y (Triangle) to
// toggle flight. Owner: gameplay engineer. Internal to input/.
import type { DeviceSample } from './keyboard';

export interface GamepadDevice {
  sample(): DeviceSample;
  reset(): void;
}

const STICK_DEADZONE = 0.18;
const STICK_SATURATION = 0.95;
/** Standard-mapping button indices. */
const BTN_FLIGHT = [0, 3];
const DPAD_UP = 12;
const DPAD_DOWN = 13;
const DPAD_LEFT = 14;
const DPAD_RIGHT = 15;

/** Radial dead zone with rescale, so the usable range still starts at 0 and reaches 1. */
export function shapeStick(x: number, y: number, dead = STICK_DEADZONE, sat = STICK_SATURATION) {
  const len = Math.hypot(x, y);
  if (!(len > dead)) return { x: 0, y: 0 };
  const m = Math.min(1, (len - dead) / (sat - dead));
  return { x: (x / len) * m, y: (y / len) * m };
}

export function createGamepad(): GamepadDevice {
  const supported = typeof navigator !== 'undefined' && typeof navigator.getGamepads === 'function';
  /** Previous flight-button state per pad index, for edge detection. */
  const wasDown = new Map<number, boolean>();

  const pads = (): Gamepad[] => {
    if (!supported) return [];
    try {
      return navigator.getGamepads().filter((p): p is Gamepad => !!p && p.connected);
    } catch {
      return []; // blocked by permissions policy (e.g. in an iframe)
    }
  };

  return {
    sample: () => {
      let best = { x: 0, y: 0 };
      let bestLen = 0;
      let flightPresses = 0;
      for (const pad of pads()) {
        const pressed = (i: number) => pad.buttons[i]?.pressed ?? false;
        // Stick: axes[1] is +down, InputFrame wants +up.
        let v = shapeStick(pad.axes[0] ?? 0, -(pad.axes[1] ?? 0));
        if (v.x === 0 && v.y === 0 && pad.mapping === 'standard') {
          const dx = (pressed(DPAD_RIGHT) ? 1 : 0) - (pressed(DPAD_LEFT) ? 1 : 0);
          const dy = (pressed(DPAD_UP) ? 1 : 0) - (pressed(DPAD_DOWN) ? 1 : 0);
          const k = dx !== 0 && dy !== 0 ? Math.SQRT1_2 : 1;
          v = { x: dx * k, y: dy * k };
        }
        const len = Math.hypot(v.x, v.y);
        if (len > bestLen) {
          best = v;
          bestLen = len;
        }
        const down = BTN_FLIGHT.some(pressed);
        if (down && !wasDown.get(pad.index)) flightPresses++;
        wasDown.set(pad.index, down);
      }
      return { moveX: best.x, moveY: best.y, flightPresses };
    },
    // Re-prime edge detection with the current button states (a held button is not a new press).
    reset: () => {
      wasDown.clear();
      for (const pad of pads()) {
        wasDown.set(
          pad.index,
          BTN_FLIGHT.some((i) => pad.buttons[i]?.pressed ?? false),
        );
      }
    },
  };
}
