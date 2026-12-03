import { describe, expect, it } from 'vitest';
import {
  createCombatWorld,
  getEntity,
  spawnEnemy,
  spawnPlayer,
  stepCombat,
  type CombatInput,
} from '@xianmi/shared';
import { LocalAutoplay, isManualControl } from './autoplay';

const idle: CombatInput = {
  move: { moveX: 0, moveZ: 0, toggleFlight: false },
  aimX: 0.3,
  aimZ: -0.9,
  pressed: {},
};

function arena() {
  const world = createCombatWorld({ seed: 11, idPrefix: 'a' });
  const player = spawnPlayer(world, { x: 0, z: 0 });
  spawnEnemy(world, 'inkling', 3, 4);
  return { world, player };
}

describe('isManualControl', () => {
  it('treats movement, buttons and flight as manual, aim alone as not', () => {
    expect(isManualControl(idle)).toBe(false);
    expect(isManualControl({ ...idle, move: { ...idle.move, moveX: 0.5 } })).toBe(true);
    expect(isManualControl({ ...idle, move: { ...idle.move, toggleFlight: true } })).toBe(true);
    expect(isManualControl({ ...idle, pressed: { dodge: true } })).toBe(true);
    expect(isManualControl({ ...idle, pressed: { attack: false } })).toBe(false);
  });
});

describe('LocalAutoplay', () => {
  it('drives the player until a manual input takes over', () => {
    const { world, player } = arena();
    const auto = new LocalAutoplay();
    expect(auto.start(world, player)).toBe(true);
    let acted = false;
    for (let i = 0; i < 90; i++) {
      const input = auto.input(world, player, idle);
      if (input.move.moveX !== 0 || input.move.moveZ !== 0 || Object.keys(input.pressed).length) {
        acted = true;
      }
      stepCombat(world, new Map([[player, input]]));
    }
    expect(acted).toBe(true);
    expect(auto.on).toBe(true);
    const manual: CombatInput = { ...idle, pressed: { attack: true } };
    expect(auto.input(world, player, manual)).toBe(manual);
    expect(auto.on).toBe(false);
  });

  it('stops on the player death and refuses to start while dead', () => {
    const { world, player } = arena();
    const auto = new LocalAutoplay();
    auto.start(world, player);
    auto.onEvents([{ type: 'death', tick: 1, target: player, kind: 'cultivator', x: 0, z: 0 }], player);
    expect(auto.on).toBe(false);
    const dead = getEntity(world, player)!;
    Object.assign(dead, { action: 'dead' });
    expect(auto.start(world, player)).toBe(false);
  });
});
