// Input abstraction: keyboard / gamepad on desktop, virtual joystick + buttons on touch.
// Owner: gameplay engineer.
// CONTRACT: game/ only ever sees `InputFrame`, never raw devices.
import type { QualitySettings } from '../platform/quality';
import { createGamepad } from './gamepad';
import { createKeyboard, type DeviceSample } from './keyboard';
import { createTouchControls } from './touch';

export type InputDevice = 'keyboard' | 'gamepad' | 'touch';

export interface InputFrame {
  /** Camera-relative intent: x = screen right, y = screen up. Magnitude 0..1. */
  moveX: number;
  moveY: number;
  /** Edge-triggered since the previous poll. */
  toggleFlight: boolean;
  /** Device that produced the movement this frame (undefined when idle). */
  device?: InputDevice;
}

export interface InputSource {
  poll(): InputFrame;
  /** Optional feedback from the game: reflect the airborne state on on-screen controls. */
  setFlightActive?(active: boolean): void;
  dispose(): void;
}

/**
 * Keyboard + gamepad are always on; the touch overlay only exists when `quality.isTouch`.
 * Movement comes from whichever device pushes hardest this frame (no blending of devices);
 * flight presses from any device are merged.
 */
export function createInput(container: HTMLElement, quality: QualitySettings): InputSource {
  const keyboard = createKeyboard(window);
  const gamepad = createGamepad();
  const touch = quality.isTouch ? createTouchControls(container) : null;

  return {
    poll: () => {
      const samples: Array<[InputDevice, DeviceSample]> = [
        ['keyboard', keyboard.sample()],
        ['gamepad', gamepad.sample()],
      ];
      if (touch) samples.push(['touch', touch.sample()]);

      let moveX = 0;
      let moveY = 0;
      let best = 0;
      let device: InputDevice | undefined;
      let presses = 0;
      for (const [name, s] of samples) {
        presses += s.flightPresses;
        const x = Number.isFinite(s.moveX) ? s.moveX : 0;
        const y = Number.isFinite(s.moveY) ? s.moveY : 0;
        const len = Math.hypot(x, y);
        if (len > best) {
          best = len;
          moveX = x;
          moveY = y;
          device = name;
        }
      }
      if (best > 1) {
        moveX /= best;
        moveY /= best;
      }
      // Simultaneous presses on two devices within one frame are one intent, not two toggles.
      return { moveX, moveY, toggleFlight: presses > 0, device };
    },
    setFlightActive: (active) => touch?.setFlightActive(active),
    dispose: () => {
      keyboard.dispose();
      touch?.dispose();
    },
  };
}
