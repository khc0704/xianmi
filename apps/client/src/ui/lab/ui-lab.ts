import type { CombatButton } from '@xianmi/shared';
import { createTouchControls } from '../../input/touch';
import { createCombatHud, type EnemyBarInfo, type NetStatusTone } from '../combat-hud';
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
const hpBefore = Number(params.get('hpFrom') ?? hp + 140);
const frozenAt = Number(params.get('freeze') ?? NaN);
const hpDropAt = Number.isFinite(frozenAt) ? frozenAt - 0.45 : 0.55;

const allEnemies: EnemyBarInfo[] = [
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
  {
    id: 'f',
    kind: 'cultivator',
    hp: 820,
    maxHp: 1000,
    marks: 0,
    dying: false,
    name: '青嵐',
    hostile: false,
  },
  {
    id: 'h',
    kind: 'cultivator',
    hp: 610,
    maxHp: 1000,
    marks: 1,
    dying: false,
    name: 'Kestrel',
    hostile: true,
  },
  {
    id: 'p',
    kind: 'cultivator',
    hp: 1000,
    maxHp: 1000,
    marks: 0,
    dying: false,
    name: '雲中君',
    hostile: false,
  },
];
const enemies = allEnemies.filter((e) => params.get('names') !== '0' || !e.name);
const anchors: Record<string, [number, number]> = {
  a: [0.24, 0.5],
  b: [0.38, 0.44],
  g: [0.62, 0.47],
  f: [0.13, 0.37],
  h: [0.87, 0.3],
  p: [0.2, 0.25],
};

const floatSet: Array<[FloatStyle, string, number, number, string?]> = [
  ['normal', '42', 0.2, 0.62],
  ['heavy', '118', 0.31, 0.6],
  ['crit', '137', 0.42, 0.58],
  ['thunder', '188', 0.53, 0.64],
  ['burst', '420', 0.66, 0.6, t('thunderBurst')],
  ['hurt', '35', 0.5, 0.74],
  ['break', t('poiseBreak'), 0.76, 0.42],
  ['evade', t('evade'), 0.12, 0.72],
  ['stun', t('stun'), 0.84, 0.6],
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
let last = performance.now();
let elapsed = Number(params.get('t') ?? 0);
let floatTimer = Number.isFinite(frozenAt) ? 1.4 - Math.max(0, frozenAt - elapsed - 0.3) : 0;
if (params.get('toast')) hud.toast(t(params.get('toast') === 'on' ? 'unmuted' : 'muted'));
const bannerParam = params.get('banner');
if (bannerParam !== '0') {
  const defeat = bannerParam === 'defeat';
  hud.banner(t(defeat ? 'defeated' : 'waveIncoming'), 1e9, defeat ? 'defeat' : 'wave');
}
if (params.get('flash'))
  flash.flash(HIT_FEEL.screenFlash[params.get('flash') as 'thunder' | 'burst' | 'hurt']);
if (!Number.isFinite(frozenAt)) spawnFloats();
touch?.setCooldowns({ skill1: 4, skill2: 9 });
skillBar?.setCooldowns({ skill1: 4, skill2: 9 });
if (params.get('fly') === '1') {
  touch?.setFlightActive(true);
  skillBar?.setFlightActive(true);
}
if (params.get('auto') === '1') {
  touch?.setAutoplay(true);
  hud.setAutoplay({ on: true, hint: t(touch ? 'autoplayHintTouch' : 'autoplayHintKeys') });
}
const NET_TEXT = {
  connecting: 'netConnecting',
  reconnecting: 'netReconnecting',
  online: 'netOnline',
  offline: 'netOffline',
} as const;
const netParam = params.get('net') as NetStatusTone | null;
if (netParam && netParam in NET_TEXT) {
  if (netParam === 'online') hud.setNetStatus({ tone: 'connecting', text: t('netConnecting') });
  hud.setNetStatus({ tone: netParam, text: t(NET_TEXT[netParam]) });
}

Object.assign(window, { __lab: { hud, floats, skillBar, touch } });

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
  const hpNow = elapsed < hpDropAt ? hpBefore : hp;
  hud.update(step, { hp: hpNow, maxHp: 1000, energy01: Math.min(1, 0.35 + elapsed / 9) }, enemies);
  floats.update(step, project);
  flash.update(step);
  requestAnimationFrame(frame);
};
requestAnimationFrame(frame);
