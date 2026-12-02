import { describe, expect, it } from 'vitest';
import { actorOf, input } from './test-helpers';
import type { CombatButton } from './types';
import { createCombatWorld, getEntities, spawnEnemy, spawnPlayer, stepCombat } from './world';

const { performance, console } = globalThis as unknown as {
  performance: { now(): number };
  console: { log(message: string): void };
};

describe('performance', () => {
  it('1 player + 150 enemies for 300 ticks stays well under the 33 ms tick budget', () => {
    const w = createCombatWorld({ seed: 1, idPrefix: 'perf' });
    const hero = spawnPlayer(w, { x: 0, z: 0 });
    actorOf(w, hero).hp = 1e9;
    for (let i = 0; i < 150; i++) {
      const angle = i * 2.399963229728653;
      const radius = 4 + (i % 10) * 1.5;
      const id = spawnEnemy(
        w,
        i % 15 === 0 ? 'stoneGolem' : 'inkling',
        Math.sin(angle) * radius,
        Math.cos(angle) * radius,
      );
      actorOf(w, id).hp = 1e7;
    }
    const cycle: (CombatButton | undefined)[] = ['attack', undefined, 'skill1', 'skill2', 'dodge'];
    const heroInput = (t: number) =>
      new Map([[hero, input({ move: [Math.sin(t / 20), 0], press: cycle[t % 10] })]]);

    const timings: number[] = [];
    let events = 0;
    for (let t = 0; t < 300; t++) {
      const t0 = performance.now();
      events += stepCombat(w, heroInput(t)).length;
      timings.push(performance.now() - t0);
    }
    const avg = timings.reduce((a, b) => a + b, 0) / timings.length;
    const steady = timings.slice(60).reduce((a, b) => a + b, 0) / (timings.length - 60);
    const worst = Math.max(...timings);
    const alive = [...getEntities(w)].filter((v) => v.action !== 'dead').length;
    console.log(
      `[combat perf] 151 entities × 300 ticks: avg ${avg.toFixed(3)} ms/tick, ` +
        `steady ${steady.toFixed(3)} ms, worst ${worst.toFixed(3)} ms, ${events} events, ${alive} alive`,
    );
    expect(alive).toBe(151);
    expect(avg).toBeLessThan(10);
  });
});
