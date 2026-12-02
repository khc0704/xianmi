// Input abstraction: keyboard / mouse / gamepad on desktop, virtual joystick + buttons on touch.
// Owner: gameplay engineer.
// CONTRACT: game/ only ever sees `InputFrame`, never raw devices.
import type { CombatButton } from '@xianmi/shared';
import type { QualitySettings } from '../platform/quality';
import { addCounts, type AimIntent, type ButtonCounts, type DeviceSample } from './device';
import { createGamepad } from './gamepad';
import { createKeyboard } from './keyboard';
import { createMouse } from './mouse';
import { createTouchControls } from './touch';

export type { AimIntent, ButtonCounts } from './device';

export type InputDevice = 'keyboard' | 'mouse' | 'gamepad' | 'touch';

export interface InputFrame {
  /** Camera-relative intent: x = screen right, y = screen up. Magnitude 0..1. */
  moveX: number;
  moveY: number;
  /** Edge-triggered since the previous poll. */
  toggleFlight: boolean;
  /** Device that produced the movement this frame (undefined when idle). */
  device?: InputDevice;
  /**
   * Combat slot presses since the previous poll (edge-triggered; holding attack adds repeat
   * presses). Counts, so a frame that saw two taps reports 2.
   */
  combat?: ButtonCounts;
  /** Explicit aim (mouse pointer or right stick); absent = let the sim auto-target. */
  aim?: AimIntent;
}

export interface InputSource {
  poll(): InputFrame;
  /** Optional feedback from the game: reflect the airborne state on on-screen controls. */
  setFlightActive?(active: boolean): void;
  /** Optional: dim on-screen combat buttons while combat is unavailable (flying, dead). */
  setCombatEnabled?(enabled: boolean): void;
  /** Optional: remaining cooldowns (s) per slot, for on-screen cooldown sweeps. */
  setCooldowns?(cooldowns: Partial<Record<CombatButton, number>> | undefined): void;
  dispose(): void;
}

/**
 * Keyboard, mouse and gamepad are always on; the touch overlay only exists when `quality.isTouch`.
 * Movement comes from whichever device pushes hardest this frame (no blending of devices); presses
 * from every device are merged. Aim: a pushed right stick wins over the mouse pointer.
 */
export function createInput(container: HTMLElement, quality: QualitySettings): InputSource {
  const keyboard = createKeyboard(window);
  const mouse = createMouse(container);
  const gamepad = createGamepad();
  const touch = quality.isTouch ? createTouchControls(container) : null;

  return {
    poll: () => {
      const samples: Array<[InputDevice, DeviceSample]> = [
        ['keyboard', keyboard.sample()],
        ['mouse', mouse.sample()],
        ['gamepad', gamepad.sample()],
      ];
      if (touch) samples.push(['touch', touch.sample()]);

      let moveX = 0;
      let moveY = 0;
      let best = 0;
      let device: InputDevice | undefined;
      let flightPresses = 0;
      const combat: ButtonCounts = {};
      let aim: AimIntent | undefined;
      for (const [name, s] of samples) {
        flightPresses += s.flightPresses;
        addCounts(combat, s.presses);
        if (s.aim && (!aim || s.aim.kind === 'stick')) aim = s.aim;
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
      return {
        moveX,
        moveY,
        // Simultaneous presses on two devices within one frame are one intent, not two toggles.
        toggleFlight: flightPresses > 0,
        device,
        combat,
        aim,
      };
    },
    setFlightActive: (active) => touch?.setFlightActive(active),
    setCombatEnabled: (enabled) => touch?.setCombatEnabled(enabled),
    setCooldowns: (cooldowns) => touch?.setCooldowns(cooldowns),
    dispose: () => {
      keyboard.dispose();
      mouse.dispose();
      touch?.dispose();
    },
  };
}
