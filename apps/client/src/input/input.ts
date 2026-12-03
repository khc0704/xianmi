import type { CombatButton } from '@xianmi/shared';
import type { QualitySettings } from '../platform/quality';
import { createSkillBar } from '../ui/skill-bar';
import { addCounts, type AimIntent, type ButtonCounts, type DeviceSample } from './device';
import { createGamepad } from './gamepad';
import { createKeyboard } from './keyboard';
import { createMouse } from './mouse';
import { createTouchControls } from './touch';

export type { AimIntent, ButtonCounts } from './device';

export type InputDevice = 'keyboard' | 'mouse' | 'gamepad' | 'touch';

export interface InputFrame {
  moveX: number;
  moveY: number;
  toggleFlight: boolean;
  toggleAutoplay?: boolean;
  device?: InputDevice;
  combat?: ButtonCounts;
  aim?: AimIntent;
  zoom?: number;
}

export interface InputSource {
  poll(): InputFrame;
  setFlightActive?(active: boolean): void;
  setCombatEnabled?(enabled: boolean): void;
  setCooldowns?(cooldowns: Partial<Record<CombatButton, number>> | undefined): void;
  setAutoplay?(on: boolean): void;
  dispose(): void;
}

export function createInput(container: HTMLElement, quality: QualitySettings): InputSource {
  const keyboard = createKeyboard(window);
  const mouse = createMouse(container);
  const gamepad = createGamepad();
  const touch = quality.isTouch ? createTouchControls(container) : null;
  const skillBar = touch ? null : createSkillBar(container);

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
      let autoplayPresses = 0;
      const combat: ButtonCounts = {};
      let aim: AimIntent | undefined;
      let zoom = 0;
      for (const [name, s] of samples) {
        flightPresses += s.flightPresses;
        autoplayPresses += s.autoplayPresses ?? 0;
        addCounts(combat, s.presses);
        if (s.zoom) zoom += s.zoom;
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
        toggleFlight: flightPresses > 0,
        toggleAutoplay: autoplayPresses > 0 || undefined,
        device,
        combat,
        aim,
        zoom: zoom || undefined,
      };
    },
    setFlightActive: (active) => {
      touch?.setFlightActive(active);
      skillBar?.setFlightActive(active);
    },
    setCombatEnabled: (enabled) => {
      touch?.setCombatEnabled(enabled);
      skillBar?.setCombatEnabled(enabled);
    },
    setCooldowns: (cooldowns) => {
      touch?.setCooldowns(cooldowns);
      skillBar?.setCooldowns(cooldowns);
    },
    setAutoplay: (on) => touch?.setAutoplay(on),
    dispose: () => {
      keyboard.dispose();
      mouse.dispose();
      touch?.dispose();
      skillBar?.dispose();
    },
  };
}
