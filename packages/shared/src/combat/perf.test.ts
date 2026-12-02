import { describe, expect, it } from 'vitest';
import { createAutoplay } from './autoplay';
import { actorOf, input } from './test-helpers';
import type { CombatButton, CombatInput, CombatWorldOptions, EntityId } from './types';
import {
  createCombatWorld,
  getEntities,
  spawnEnemy,
  spawnPlayer,
  stepCombat,
  type CombatWorld,
} from './world';

const { performance, console } = globalThis as unknown as {
  performance: { now(): number };
  console: { log(message: string): void };
};

const GOLDEN_ANGLE = 2.399963229728653;
const CYCLE: (CombatButton | undefined)[] = ['attack', undefined, 'skill1', 'skill2', 'dodge'];

function arena(opts: { players: number; enemies: number; pvp?: CombatWorldOptions['pvp'] }) {
  const w = createCombatWorld({
    seed: 1,
    idPrefix: 'perf',
    ...(opts.pvp ? { pvp: opts.pvp } : {}),
  });
  const players: EntityId[] = [];
  for (let i = 0; i < opts.players; i++) {
    const id = spawnPlayer(w, {
      x: (i % 5) * 2 - 4,
      z: Math.floor(i / 5) * 2 - 2,
      faction: i % 2 === 0 ? 'red' : 'blue',
    });
    actorOf(w, id).hp = 1e9;
    players.push(id);
  }
  for (let i = 0; i < opts.enemies; i++) {
    const angle = i * GOLDEN_ANGLE;
    const radius = 4 + (i % 10) * 1.5;
    const kind = i % 15 === 0 ? 'stoneGolem' : 'inkling';
    const id = spawnEnemy(w, kind, Math.sin(angle) * radius, Math.cos(angle) * radius);
    actorOf(w, id).hp = 1e7;
  }
  return { w, players };
}

function measure(
  label: string,
  w: CombatWorld,
  inputsAt: (tick: number) => Map<EntityId, CombatInput>,
): number {
  const timings: number[] = [];
  let events = 0;
  for (let t = 0; t < 300; t++) {
    const inputs = inputsAt(t);
    const t0 = performance.now();
    events += stepCombat(w, inputs).length;
    timings.push(performance.now() - t0);
  }
  const avg = timings.reduce((a, b) => a + b, 0) / timings.length;
  const steady = timings.slice(60).reduce((a, b) => a + b, 0) / (timings.length - 60);
  const worst = Math.max(...timings);
  const entities = [...getEntities(w)].length;
  console.log(
    `[combat perf] ${label}: ${entities} entities × 300 ticks: avg ${avg.toFixed(3)} ms/tick, ` +
      `steady ${steady.toFixed(3)} ms, worst ${worst.toFixed(3)} ms, ${events} events`,
  );
  return avg;
}

function playerInput(t: number, i: number, viewLag: number | undefined): CombatInput {
  return input({
    move: [Math.sin((t + i * 7) / 20), Math.cos((t + i * 5) / 25)],
    press: CYCLE[(t + i) % 10],
    ...(viewLag !== undefined ? { viewTick: t - viewLag } : {}),
  });
}

describe('performance', () => {
  it('1 player + 150 enemies, 300 ticks', () => {
    const { w, players } = arena({ players: 1, enemies: 150 });
    const avg = measure('PvE', w, (t) => new Map([[players[0]!, playerInput(t, 0, undefined)]]));
    expect([...getEntities(w)].filter((v) => v.action !== 'dead')).toHaveLength(151);
    expect(avg).toBeLessThan(10);
  });

  it('1 player rewinding 10 ticks + 150 enemies, 300 ticks', () => {
    const { w, players } = arena({ players: 1, enemies: 150 });
    const avg = measure(
      'PvE + lag comp',
      w,
      (t) => new Map([[players[0]!, playerInput(t, 0, 10)]]),
    );
    expect(avg).toBeLessThan(10);
  });

  it('20 players in two factions with lag comp + 100 enemies, 300 ticks', () => {
    const { w, players } = arena({ players: 20, enemies: 100, pvp: { mode: 'teams' } });
    const avg = measure(
      'PvP teams + lag comp',
      w,
      (t) => new Map(players.map((id, i) => [id, playerInput(t, i, 4 + (i % 9))])),
    );
    expect(avg).toBeLessThan(10);
  });

  it('autoplay decision with 100 enemies nearby', () => {
    const { w, players } = arena({ players: 1, enemies: 100 });
    const player = players[0]!;
    const autoplay = createAutoplay({ anchor: { x: 0, z: 0 }, leashRadius: 15 });
    const timings: number[] = [];
    for (let t = 0; t < 900; t++) {
      const t0 = performance.now();
      const decided = autoplay.decide(w, player);
      timings.push(performance.now() - t0);
      stepCombat(w, new Map([[player, decided]]));
    }
    const avg = timings.reduce((a, b) => a + b, 0) / timings.length;
    const steady = timings.slice(300).reduce((a, b) => a + b, 0) / (timings.length - 300);
    const sorted = [...timings].sort((a, b) => a - b);
    const p99 = sorted[Math.floor(sorted.length * 0.99)]!;
    console.log(
      `[combat perf] autoplay, 100 enemies: avg ${(avg * 1000).toFixed(1)} µs/decision, ` +
        `steady ${(steady * 1000).toFixed(1)} µs, p99 ${(p99 * 1000).toFixed(1)} µs, ` +
        `worst ${(sorted[sorted.length - 1]! * 1000).toFixed(1)} µs`,
    );
    expect(avg).toBeLessThan(1);
  });
});
