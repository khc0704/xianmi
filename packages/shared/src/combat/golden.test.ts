import { describe, expect, it } from 'vitest';
import { createRng, rngNext } from './rng';
import { actorOf, input } from './test-helpers';
import type { CombatButton } from './types';
import { createCombatWorld, getEntities, spawnEnemy, spawnPlayer, stepCombat } from './world';

const GOLDEN_PVE_TRACE = { length: 1096166, fnv1a: 2727714605 };

function fnv1a(text: string, hash = 0x811c9dc5): number {
  for (let i = 0; i < text.length; i++) hash = Math.imul(hash ^ text.charCodeAt(i), 0x01000193);
  return hash >>> 0;
}

function pveTrace(): { length: number; fnv1a: number } {
  const w = createCombatWorld({
    seed: 2026,
    idPrefix: 'gold',
    walkable: { distanceToEdge: (x, z) => 18 - Math.hypot(x, z) },
  });
  const hero = spawnPlayer(w, { id: 'hero', x: 0, z: 0 });
  actorOf(w, hero).hp = 1e5;
  for (let i = 0; i < 15; i++)
    spawnEnemy(w, 'inkling', ((i % 5) - 2) * 3, 6 + Math.floor(i / 5) * 2);
  spawnEnemy(w, 'stoneGolem', 0, -8);
  const script = createRng(7);
  const buttons: (CombatButton | undefined)[] = ['attack', 'attack', 'skill1', 'skill2', 'dodge'];
  let hash = 0x811c9dc5;
  let length = 0;
  for (let t = 0; t < 600; t++) {
    const press = rngNext(script) < 0.3 ? buttons[Math.floor(rngNext(script) * 5)] : undefined;
    const move: [number, number] = [rngNext(script) * 2 - 1, rngNext(script) * 2 - 1];
    const aim: [number, number] =
      rngNext(script) < 0.5 ? [0, 0] : [rngNext(script) * 2 - 1, rngNext(script) * 2 - 1];
    const events = stepCombat(w, new Map([[hero, input({ move, aim, press })]]));
    const text = JSON.stringify(events) + JSON.stringify([...getEntities(w)]);
    hash = fnv1a(text, hash);
    length += text.length;
  }
  return { length, fnv1a: hash };
}

describe('golden PvE trace', () => {
  it('matches the recorded trace (re-recorded for weighted body separation and wider auto-aim)', () => {
    expect(pveTrace()).toEqual(GOLDEN_PVE_TRACE);
  });
});
