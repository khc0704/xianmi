// Gamepad device (Gamepad API, polled). Owner: gameplay engineer. Internal to input/.
// Standard mapping: left stick / d-pad move, right stick aims; X attack (hold to repeat),
// A dodge, B or LB 驚雷步, RB or RT 天雷引, Y 御劍 (flight).
import type { CombatButton } from '@xianmi/shared';
import { HoldRepeat } from './hold-repeat';
import { nowSec, type ButtonCounts, type DeviceSample } from './device';

export interface GamepadDevice {
  sample(): DeviceSample;
  reset(): void;
}

const STICK_DEADZONE = 0.18;
const STICK_SATURATION = 0.95;
/** Right stick must be pushed this far to count as explicit aim. */
const AIM_THRESHOLD = 0.35;

/** Standard-mapping button indices. */
const BTN = { A: 0, B: 1, X: 2, Y: 3, LB: 4, RB: 5, LT: 6, RT: 7 } as const;
const DPAD_UP = 12;
const DPAD_DOWN = 13;
const DPAD_LEFT = 14;
const DPAD_RIGHT = 15;

/** Edge-triggered slots (attack is handled separately because it repeats while held). */
const EDGE_BUTTONS: ReadonlyArray<[CombatButton | 'flight', readonly number[]]> = [
  ['dodge', [BTN.A]],
  ['skill1', [BTN.B, BTN.LB]],
  ['skill2', [BTN.RB, BTN.RT]],
  ['flight', [BTN.Y]],
];

/** Radial dead zone with rescale, so the usable range still starts at 0 and reaches 1. */
export function shapeStick(x: number, y: number, dead = STICK_DEADZONE, sat = STICK_SATURATION) {
  const len = Math.hypot(x, y);
  if (!(len > dead)) return { x: 0, y: 0 };
  const m = Math.min(1, (len - dead) / (sat - dead));
  return { x: (x / len) * m, y: (y / len) * m };
}

export function createGamepad(): GamepadDevice {
  const supported = typeof navigator !== 'undefined' && typeof navigator.getGamepads === 'function';
  /** Previous pressed state per "padIndex:slot", for edge detection. */
  const wasDown = new Map<string, boolean>();
  const attack = new HoldRepeat();
  let attackDown = false;

  const pads = (): Gamepad[] => {
    if (!supported) return [];
    try {
      return navigator.getGamepads().filter((p): p is Gamepad => !!p && p.connected);
    } catch {
      return []; // blocked by permissions policy (e.g. in an iframe)
    }
  };
  const pressed = (pad: Gamepad, i: number) => pad.buttons[i]?.pressed ?? false;

  return {
    sample: () => {
      const now = nowSec();
      let best = { x: 0, y: 0 };
      let bestLen = 0;
      let aim: DeviceSample['aim'];
      let aimLen = 0;
      let flightPresses = 0;
      const presses: ButtonCounts = {};
      let anyAttack = false;

      for (const pad of pads()) {
        // Sticks: axes[1]/[3] are +down; InputFrame wants +up.
        let v = shapeStick(pad.axes[0] ?? 0, -(pad.axes[1] ?? 0));
        if (v.x === 0 && v.y === 0 && pad.mapping === 'standard') {
          const dx = (pressed(pad, DPAD_RIGHT) ? 1 : 0) - (pressed(pad, DPAD_LEFT) ? 1 : 0);
          const dy = (pressed(pad, DPAD_UP) ? 1 : 0) - (pressed(pad, DPAD_DOWN) ? 1 : 0);
          const k = dx !== 0 && dy !== 0 ? Math.SQRT1_2 : 1;
          v = { x: dx * k, y: dy * k };
        }
        const len = Math.hypot(v.x, v.y);
        if (len > bestLen) {
          best = v;
          bestLen = len;
        }
        const r = shapeStick(pad.axes[2] ?? 0, -(pad.axes[3] ?? 0));
        const rLen = Math.hypot(r.x, r.y);
        if (rLen > AIM_THRESHOLD && rLen > aimLen) {
          aim = { kind: 'stick', x: r.x, y: r.y };
          aimLen = rLen;
        }

        for (const [slot, indices] of EDGE_BUTTONS) {
          const key = `${pad.index}:${slot}`;
          const down = indices.some((i) => pressed(pad, i));
          if (down && !wasDown.get(key)) {
            if (slot === 'flight') flightPresses++;
            else presses[slot] = (presses[slot] ?? 0) + 1;
          }
          wasDown.set(key, down);
        }
        if (pressed(pad, BTN.X)) anyAttack = true;
      }

      if (anyAttack && !attackDown) attack.down(now);
      else if (!anyAttack && attackDown) attack.up();
      attackDown = anyAttack;
      const n = attack.take(now);
      if (n > 0) presses.attack = n;

      return { moveX: best.x, moveY: best.y, flightPresses, presses, aim };
    },
    // Re-prime edge detection with the current button states (a held button is not a new press).
    reset: () => {
      wasDown.clear();
      for (const pad of pads()) {
        for (const [slot, indices] of EDGE_BUTTONS) {
          wasDown.set(
            `${pad.index}:${slot}`,
            indices.some((i) => pressed(pad, i)),
          );
        }
      }
      attack.reset();
      attackDown = false;
    },
  };
}
