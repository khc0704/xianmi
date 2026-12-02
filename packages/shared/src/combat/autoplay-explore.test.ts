import { it } from 'vitest';
import { createAutoplay } from './autoplay';
import { ofType } from './test-helpers';
import type { CombatEvent } from './types';
import {
  createCombatWorld,
  getEntities,
  getEntity,
  spawnEnemy,
  spawnPlayer,
  stepCombat,
} from './world';

const { console } = globalThis as unknown as { console: { log(m: string): void } };

function scenario(seed: number, kind: 'pack' | 'golem' | 'tank' | 'mixed' | 'lowhp') {
  const w = createCombatWorld({ seed, idPrefix: 'x' });
  const p = spawnPlayer(w, { x: 0, z: 0 });
  if (kind === 'pack') {
    for (let i = 0; i < 6; i++) {
      const a = (i * Math.PI) / 3 + seed * 0.3;
      const r = 6 + (i % 3);
      spawnEnemy(w, 'inkling', Math.sin(a) * r, Math.cos(a) * r);
    }
  } else if (kind === 'mixed') {
    spawnEnemy(w, 'stoneGolem', Math.sin(seed) * 7, Math.cos(seed) * 7);
    for (let i = 0; i < 8; i++) {
      const a = (i * Math.PI) / 4 + seed;
      spawnEnemy(w, 'inkling', Math.sin(a) * (5 + i), Math.cos(a) * (5 + i));
    }
  } else if (kind === 'lowhp') {
    w.actors.get(p)!.hp = 200;
    for (let i = 0; i < 4; i++) {
      const a = (i * Math.PI) / 2 + seed;
      spawnEnemy(w, 'inkling', Math.sin(a) * 9, Math.cos(a) * 9);
    }
    stepCombat(w, new Map());
  } else {
    const g = spawnEnemy(w, 'stoneGolem', Math.sin(seed) * 7, Math.cos(seed) * 7);
    if (kind === 'tank') w.actors.get(g)!.hp = 20000;
  }
  const ap = createAutoplay({ anchor: { x: 0, z: 0 }, leashRadius: 15 });
  const events: CombatEvent[] = [];
  let t = 0;
  let slamsLanded = 0;
  let maxD = 0;
  for (; t < (kind === 'lowhp' ? 300 : 3600); t++) {
    const input = ap.decide(w, p);
    events.push(...stepCombat(w, new Map([[p, input]])));
    const me = getEntity(w, p)!;
    maxD = Math.max(maxD, Math.hypot(me.movement.x, me.movement.z));
    for (const v of getEntities(w)) {
      if (v.skillId === 'golem.slam' && Math.round(v.actionTime * 30) === 27) slamsLanded++;
    }
    if (me.action === 'dead') break;
    if (kind === 'lowhp' && t % 30 === 0) {
      const near = Math.min(...[...getEntities(w)].filter((v) => v.team === 'enemy' && v.action !== 'dead').map((v) => Math.hypot(v.movement.x - me.movement.x, v.movement.z - me.movement.z)));
      console.log(`  t ${t} hp ${me.hp} pos ${me.movement.x.toFixed(1)},${me.movement.z.toFixed(1)} nearest ${near.toFixed(2)} press ${Object.keys(input.pressed).join()}`);
    }
    if ([...getEntities(w)].every((v) => v.team === 'player' || v.action === 'dead')) break;
  }
  const me = getEntity(w, p)!;
  const hitsOnMe = ofType(events, 'hit').filter((e) => e.target === p);
  const bySkill: Record<string, number> = {};
  for (const h of hitsOnMe) bySkill[h.skillId] = (bySkill[h.skillId] ?? 0) + 1;
  const casts: Record<string, number> = {};
  for (const s of ofType(events, 'skillStart').filter((e) => e.caster === p)) {
    casts[s.skillId] = (casts[s.skillId] ?? 0) + 1;
  }
  const golemCasts: Record<string, number> = {};
  for (const s of ofType(events, 'skillStart').filter((e) => e.caster !== p)) {
    golemCasts[s.skillId] = (golemCasts[s.skillId] ?? 0) + 1;
  }
  console.log(
    `${kind} seed ${seed}: ${t} ticks, hp ${me.hp}, deaths ${ofType(events, 'death').length}, ` +
      `hits on me ${JSON.stringify(bySkill)}, evades ${ofType(events, 'evade').filter((e) => e.target === p).length}, ` +
      `slams landed ${slamsLanded}, bursts ${ofType(events, 'thunderBurst').length}, maxD ${maxD.toFixed(2)}, ` +
      `casts ${JSON.stringify(casts)}, enemy ${JSON.stringify(golemCasts)}`,
  );
}

it('explore', () => {
  for (const seed of [1, 2, 3, 4, 5]) scenario(seed, 'tank');
  for (const seed of [1, 2, 3, 4, 5]) scenario(seed, 'mixed');
  for (const seed of [1, 2]) scenario(seed, 'lowhp');
});
