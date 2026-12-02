import { it } from 'vitest';
import { createAutoplay } from './autoplay';
import { createCombatWorld, getEntity, spawnEnemy, spawnPlayer, stepCombat } from './world';

const { console } = globalThis as unknown as { console: { log(m: string): void } };

it('trace', () => {
  const seed = 1;
  const w = createCombatWorld({ seed, idPrefix: 'x' });
  const p = spawnPlayer(w, { x: 0, z: 0 });
  const g = spawnEnemy(w, 'stoneGolem', Math.sin(seed) * 7, Math.cos(seed) * 7);
  const ap = createAutoplay({ anchor: { x: 0, z: 0 }, leashRadius: 15 });
  for (let t = 0; t < 190; t++) {
    const input = ap.decide(w, p);
    const ev = stepCombat(w, new Map([[p, input]]));
    const me = getEntity(w, p)!;
    const gv = getEntity(w, g);
    const press = Object.keys(input.pressed).join(',');
    const d = gv ? Math.hypot(gv.movement.x - me.movement.x, gv.movement.z - me.movement.z) : -1;
    const evs = ev
      .filter((e) => e.type !== 'spawn')
      .map(
        (e) =>
          e.type + ('skillId' in e ? ':' + e.skillId : '') + ('target' in e ? '>' + e.target : ''),
      )
      .join(' ');
    console.log(
      `${t} me ${me.action}/${me.skillId ?? ''}@${Math.round(me.actionTime * 30)} cd ${JSON.stringify(me.cooldowns)} d ${d.toFixed(2)} golem ${gv?.action}/${gv?.skillId ?? ''}@${gv ? Math.round(gv.actionTime * 30) : ''} tel ${gv?.telegraph ? Math.round(gv.telegraph.remaining * 30) : '-'} poise ${gv?.poise} | in mv ${input.move.moveX.toFixed(2)},${input.move.moveZ.toFixed(2)} press ${press} | ${evs}`,
    );
  }
});
