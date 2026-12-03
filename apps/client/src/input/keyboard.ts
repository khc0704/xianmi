import type { CombatButton } from '@xianmi/shared';
import type { ButtonCounts, DeviceSample } from './device';

export type { DeviceSample } from './device';

export interface KeyboardDevice {
  sample(): DeviceSample;
  reset(): void;
  dispose(): void;
}

const LEFT = ['KeyA', 'ArrowLeft'];
const RIGHT = ['KeyD', 'ArrowRight'];
const UP = ['KeyW', 'ArrowUp'];
const DOWN = ['KeyS', 'ArrowDown'];
const FLIGHT = 'KeyF';
const AUTOPLAY = 'KeyT';
const COMBAT_KEYS: Record<string, CombatButton> = {
  KeyQ: 'skill1',
  KeyE: 'skill2',
  Space: 'dodge',
};
const GAME_KEYS = new Set([
  ...LEFT,
  ...RIGHT,
  ...UP,
  ...DOWN,
  FLIGHT,
  AUTOPLAY,
  ...Object.keys(COMBAT_KEYS),
]);

function isTextEntry(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  return (
    target.isContentEditable ||
    target instanceof HTMLInputElement ||
    target instanceof HTMLTextAreaElement ||
    target instanceof HTMLSelectElement
  );
}

export function createKeyboard(target: Window = window): KeyboardDevice {
  const held = new Map<string, number>();
  let order = 0;
  let flightPresses = 0;
  let autoplayPresses = 0;
  let presses: ButtonCounts = {};

  const onDown = (e: KeyboardEvent) => {
    if (isTextEntry(e.target) || e.ctrlKey || e.metaKey || e.altKey) return;
    if (GAME_KEYS.has(e.code)) e.preventDefault();
    if (e.code === FLIGHT && !e.repeat) flightPresses++;
    if (e.code === AUTOPLAY && !e.repeat) autoplayPresses++;
    const button = COMBAT_KEYS[e.code];
    if (button && !e.repeat) presses[button] = (presses[button] ?? 0) + 1;
    if (!held.has(e.code)) held.set(e.code, ++order);
  };
  const onUp = (e: KeyboardEvent) => {
    held.delete(e.code);
  };
  const reset = () => held.clear();
  const onVisibility = () => {
    if (document.hidden) reset();
  };

  target.addEventListener('keydown', onDown);
  target.addEventListener('keyup', onUp);
  target.addEventListener('blur', reset);
  document.addEventListener('visibilitychange', onVisibility);

  const axis = (neg: string[], pos: string[]) => {
    const n = Math.max(0, ...neg.map((k) => held.get(k) ?? 0));
    const p = Math.max(0, ...pos.map((k) => held.get(k) ?? 0));
    return p > n ? 1 : n > p ? -1 : 0;
  };

  return {
    sample: () => {
      let x = axis(LEFT, RIGHT);
      let y = axis(DOWN, UP);
      if (x !== 0 && y !== 0) {
        x *= Math.SQRT1_2;
        y *= Math.SQRT1_2;
      }
      const s: DeviceSample = { moveX: x, moveY: y, flightPresses, autoplayPresses, presses };
      flightPresses = 0;
      autoplayPresses = 0;
      presses = {};
      return s;
    },
    reset,
    dispose: () => {
      target.removeEventListener('keydown', onDown);
      target.removeEventListener('keyup', onUp);
      target.removeEventListener('blur', reset);
      document.removeEventListener('visibilitychange', onVisibility);
    },
  };
}
