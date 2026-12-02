import type { Actor } from './actor';
import { createCombatWorld, stepCombat, type CombatWorld } from './world';
import type { CombatButton, CombatEvent, CombatInput, EntityId } from './types';

export const IDLE: CombatInput = {
  move: { moveX: 0, moveZ: 0, toggleFlight: false },
  aimX: 0,
  aimZ: 0,
  pressed: {},
};

export function input(
  opts: {
    move?: readonly [number, number];
    aim?: readonly [number, number];
    press?: CombatButton;
    toggleFlight?: boolean;
    viewTick?: number;
  } = {},
): CombatInput {
  return {
    move: {
      moveX: opts.move?.[0] ?? 0,
      moveZ: opts.move?.[1] ?? 0,
      toggleFlight: opts.toggleFlight ?? false,
    },
    aimX: opts.aim?.[0] ?? 0,
    aimZ: opts.aim?.[1] ?? 0,
    pressed: opts.press ? { [opts.press]: true } : {},
    ...(opts.viewTick !== undefined ? { viewTick: opts.viewTick } : {}),
  };
}

export function newWorld(seed = 1): CombatWorld {
  return createCombatWorld({ seed, idPrefix: 't' });
}

export function actorOf(world: CombatWorld, id: EntityId): Actor {
  const a = world.actors.get(id);
  if (!a) throw new Error(`no actor ${id}`);
  return a;
}

/**
 * Step `ticks` times. `script(tick)` returns per-entity inputs for that tick; `dummies` always get
 * IDLE, which overrides their AI.
 */
export function run(
  world: CombatWorld,
  ticks: number,
  script: (tick: number) => Record<EntityId, CombatInput> = () => ({}),
  dummies: readonly EntityId[] = [],
): CombatEvent[] {
  const all: CombatEvent[] = [];
  for (let i = 0; i < ticks; i++) {
    const inputs = new Map<EntityId, CombatInput>();
    for (const d of dummies) inputs.set(d, IDLE);
    for (const [id, inp] of Object.entries(script(world.tick))) inputs.set(id, inp);
    all.push(...stepCombat(world, inputs));
  }
  return all;
}

export function ofType<T extends CombatEvent['type']>(
  events: readonly CombatEvent[],
  type: T,
): Extract<CombatEvent, { type: T }>[] {
  return events.filter((e): e is Extract<CombatEvent, { type: T }> => e.type === type);
}
