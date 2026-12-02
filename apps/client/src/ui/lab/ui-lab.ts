import type { CombatButton } from '@xianmi/shared';
import { createTouchControls } from '../../input/touch';
import { createCombatHud, type EnemyBarInfo } from '../combat-hud';
import { createDamageNumbers, type FloatStyle } from '../damage-numbers';
import { HIT_FEEL } from '../../game/hitfeel';
import { createScreenFlash } from '../screen-flash';
import { createSkillBar } from '../skill-bar';
import { t } from '../strings';

const app = document.getElementById('app')!;
const params = new URLSearchParams(location.search);
const hud = createCombatHud(app);
const floats = createDamageNumbers(app);
const flash = createScreenFlash(app);
const touchParam = params.get('touch');
const wantsTouch =
  touchParam === null ? matchMedia('(pointer: coarse)').matches : touchParam !== '0';
const touch = wantsTouch ? createTouchControls(app) : null;
const skillBar = wantsTouch ? null : createSkillBar(app);
const hp = Number(params.get('hp') ?? 640);

const enemies: EnemyBarInfo[] = [
  { id: 'a', kind: 'inkling', hp: 96, maxHp: 160, marks: 1, dying: false },
  { id: 'b', kind: 'inkling', hp: 40, maxHp: 160, marks: 3, dying: false },
  {
    id: 'g',
    kind: 'stoneGolem',
    hp: 1500,
    maxHp: 2400,
    poise: 120,
    maxPoise: 300,
    marks: 2,
    dying: false,
  },
];
const anchors: Record<string, [number, number]> = {
  a: [0.3, 0.42],
  b: [0.42, 0.36],
  g: [0.6, 0.3],
};

const floatSet: Array<[FloatStyle, string, number, number, string?]> = [
  ['normal', '42', 0.28, 0.55],
  ['heavy', '118', 0.36, 0.62],
  ['crit', '137', 0.47, 0.55],
  ['thunder', '188', 0.56, 0.62],
  ['burst', '420', 0.64, 0.5, t('thunderBurst')],
  ['hurt', '35', 0.5, 0.75],
  ['break', t('poiseBreak'), 0.7, 0.4],
  ['evade', t('evade'), 0.2, 0.7],
  ['stun', t('stun'), 0.78, 0.6],
];
const project = (x: number, y: number, _z: number, out: { x: number; y: number }) => {
  out.x = x * app.clientWidth;
  out.y = y * app.clientHeight;
  return true;
};
const spawnFloats = () => {
  for (const [style, text, x, y, caption] of floatSet)
    floats.spawn({ x, y, z: 0, text, style, caption });
};

const cooldowns: Partial<Record<CombatButton, number>> = {
  attack: 0,
  skill1: 0,
  skill2: 0,
  dodge: 0,
};
const frozenAt = Number(params.get('freeze') ?? NaN);
let last = performance.now();
let elapsed = 0;
let floatTimer = 0;
if (params.get('banner') !== '0')
  hud.banner(t(params.get('banner') === 'defeat' ? 'defeated' : 'waveIncoming'), 1e9,
    params.get('banner') === 'defeat' ? 'defeat' : 'wave');
if (params.get('flash'))
  flash.flash(HIT_FEEL.screenFlash[params.get('flash') as 'thunder' | 'burst' | 'hurt']);
spawnFloats();
touch?.setCooldowns({ skill1: 4, skill2: 9 });
skillBar?.setCooldowns({ skill1: 4, skill2: 9 });
if (params.get('fly') === '1') {
  touch?.setFlightActive(true);
  skillBar?.setFlightActive(true);
}

const frame = (now: number) => {
  const dt = Math.min(0.1, (now - last) / 1000);
  last = now;
  const run = !(elapsed >= frozenAt);
  if (run) elapsed += dt;
  const step = run ? dt : 0;
  cooldowns.skill1 = Math.max(0, 4 - elapsed);
  cooldowns.skill2 = Math.max(0, 9 - elapsed);
  touch?.setCooldowns(cooldowns);
  skillBar?.setCooldowns(cooldowns);
  floatTimer += step;
  if (floatTimer > 1.4) {
    floatTimer = 0;
    spawnFloats();
  }
  for (const e of enemies) {
    const [ax, ay] = anchors[e.id]!;
    e.sx = ax * app.clientWidth;
    e.sy = ay * app.clientHeight;
  }
  hud.update(step, { hp, maxHp: 1000, energy01: Math.min(1, 0.35 + elapsed / 9) }, enemies);
  floats.update(step, project);
  flash.update(step);
  requestAnimationFrame(frame);
};
requestAnimationFrame(frame);
