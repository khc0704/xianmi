import { sanitizeMovementInput, type MovementInput } from '../movement';
import { clearIntent, type Intent } from './actor';
import type { CombatButton, CombatInput } from './types';

/** Later entries win when several buttons arrive on the same tick. */
export const BUTTONS_BY_PRIORITY: readonly CombatButton[] = ['attack', 'skill1', 'skill2', 'dodge'];

const NO_AIM_BELOW = 1e-6;

export function sanitizeCombatInput(raw: unknown): CombatInput {
  const it = readIntent(raw, clearIntent({} as Intent));
  const pressed: Partial<Record<CombatButton, boolean>> = {};
  const rawPressed = isObject(raw) ? (raw as { pressed?: unknown }).pressed : undefined;
  if (isObject(rawPressed)) {
    for (const b of BUTTONS_BY_PRIORITY) {
      if ((rawPressed as Record<string, unknown>)[b] === true) pressed[b] = true;
    }
  }
  return {
    move: { moveX: it.moveX, moveZ: it.moveZ, toggleFlight: it.toggleFlight },
    aimX: it.aimX,
    aimZ: it.aimZ,
    pressed,
    ...(it.viewTick !== undefined ? { viewTick: it.viewTick } : {}),
  };
}

export function readIntent(raw: unknown, out: Intent): Intent {
  clearIntent(out);
  if (!isObject(raw)) return out;
  const r = raw as Partial<Record<keyof CombatInput, unknown>>;
  if (isObject(r.move)) {
    const mv = r.move as Partial<Record<keyof MovementInput, unknown>>;
    const move = sanitizeMovementInput({
      moveX: finiteOr0(mv.moveX),
      moveZ: finiteOr0(mv.moveZ),
      toggleFlight: mv.toggleFlight === true,
    });
    out.moveX = move.moveX;
    out.moveZ = move.moveZ;
    out.toggleFlight = move.toggleFlight;
  }
  let ax = finiteOr0(r.aimX);
  let az = finiteOr0(r.aimZ);
  const largest = Math.max(Math.abs(ax), Math.abs(az));
  if (largest > NO_AIM_BELOW) {
    ax /= largest;
    az /= largest;
    const len = Math.sqrt(ax * ax + az * az);
    out.aimX = ax / len;
    out.aimZ = az / len;
  }
  if (isObject(r.pressed)) {
    const pressed = r.pressed as Record<string, unknown>;
    for (const b of BUTTONS_BY_PRIORITY) if (pressed[b] === true) out.press = b;
  }
  if (typeof r.viewTick === 'number' && Number.isFinite(r.viewTick)) {
    out.viewTick = Math.floor(r.viewTick);
  }
  return out;
}

function isObject(v: unknown): v is object {
  return typeof v === 'object' && v !== null;
}

function finiteOr0(v: unknown): number {
  return typeof v === 'number' && Number.isFinite(v) ? v : 0;
}
