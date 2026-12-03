import './theme.css';
import './combat-hud.css';
import type { EntityId, EntityKind } from '@xianmi/shared';
import { LANG, bilingual, t } from './strings';

export interface EnemyBarInfo {
  id: EntityId;
  kind: EntityKind;
  hp: number;
  maxHp: number;
  poise?: number;
  maxPoise?: number;
  marks: number;
  sx?: number;
  sy?: number;
  dying: boolean;
  name?: string;
  hostile?: boolean;
}

export interface PlayerBarInfo {
  hp: number;
  maxHp: number;
  energy01?: number;
}

export type BannerTone = 'wave' | 'defeat';

export type NetStatusTone = 'connecting' | 'reconnecting' | 'online' | 'offline';

export interface NetStatusInfo {
  tone: NetStatusTone;
  text: string;
}

export interface AutoplayBadgeInfo {
  on: boolean;
  hint: string;
}

export interface CombatHud {
  update(dt: number, player: PlayerBarInfo | undefined, enemies: readonly EnemyBarInfo[]): void;
  banner(text: string, seconds?: number, tone?: BannerTone): void;
  toast(text: string): void;
  setAutoplay(info: AutoplayBadgeInfo): void;
  setNetStatus(info: NetStatusInfo | undefined): void;
  dispose(): void;
}

const CHIP_HOLD = 0.4;
const CHIP_RATE = 0.6;
const ENEMY_POOL = 24;
const LOW_HP = 0.3;
const NET_ONLINE_SECONDS = 1.6;
const ENERGY_ZIGZAG =
  '0,6 14,2 22,9 36,3 44,10 58,2 68,9 82,3 90,10 104,2 114,9 128,3 136,10 150,2 160,9 174,3 182,10 200,5';

interface ChipState {
  value: number;
  hold: number;
  last: number;
}

interface EnemyBar {
  el: HTMLDivElement;
  name: HTMLSpanElement;
  frame: HTMLDivElement;
  fill: HTMLDivElement;
  chip: HTMLDivElement;
  poise: HTMLDivElement;
  poiseFill: HTMLDivElement;
  pips: HTMLSpanElement[];
  id: EntityId | null;
  chip01: ChipState;
  shownKey: string;
}

function createBar(cls: string) {
  const frame = document.createElement('div');
  frame.className = `xm-bar-frame ${cls}`;
  const el = document.createElement('div');
  el.className = 'xm-bar';
  const chip = document.createElement('div');
  chip.className = 'xm-bar-chip';
  const fill = document.createElement('div');
  fill.className = 'xm-bar-fill';
  const seg = document.createElement('div');
  seg.className = 'xm-bar-seg';
  el.append(chip, fill, seg);
  frame.append(el);
  return { frame, chip, fill };
}

function stepChip(c: ChipState, hp01: number, dt: number): void {
  if (hp01 < c.last - 1e-6) c.hold = CHIP_HOLD;
  c.last = hp01;
  if (hp01 >= c.value) {
    c.value = hp01;
    c.hold = 0;
  } else if (c.hold > 0) c.hold -= dt;
  else c.value = Math.max(hp01, c.value - CHIP_RATE * dt);
}

const clamp01 = (v: number) => Math.max(0, Math.min(1, v));
const scaleX = (v: number) => `scaleX(${v.toFixed(4)})`;

export function createCombatHud(container: HTMLElement): CombatHud {
  const root = document.createElement('div');
  root.className = 'xm-chud';
  container.appendChild(root);

  const panel = document.createElement('div');
  panel.className = 'xm-player xm-panel has-clouds';
  const label = document.createElement('span');
  label.className = 'xm-player-label xm-title';
  label.textContent = t('hpLabel');
  label.lang = LANG;
  const playerBar = createBar('xm-bar-player');
  const energy = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  energy.setAttribute('class', 'xm-energy');
  energy.setAttribute('viewBox', '0 0 200 12');
  energy.setAttribute('preserveAspectRatio', 'none');
  energy.setAttribute('aria-label', bilingual('energyLabel'));
  energy.innerHTML =
    `<polyline class="xm-energy-track" points="${ENERGY_ZIGZAG}" pathLength="100"/>` +
    `<polyline class="xm-energy-fill" points="${ENERGY_ZIGZAG}" pathLength="100"/>`;
  const energyFill = energy.querySelector<SVGPolylineElement>('.xm-energy-fill')!;
  const nums = document.createElement('span');
  nums.className = 'xm-player-nums';
  panel.append(label, playerBar.frame, nums, energy);
  root.appendChild(panel);
  const playerChip: ChipState = { value: 1, hold: 0, last: 1 };
  let playerKey = '';

  const ebarLayer = document.createElement('div');
  ebarLayer.className = 'xm-ebars';
  root.appendChild(ebarLayer);
  const pool: EnemyBar[] = [];
  for (let i = 0; i < ENEMY_POOL; i++) {
    const el = document.createElement('div');
    el.className = 'xm-ebar';
    const b = createBar('xm-bar-enemy');
    const poise = document.createElement('div');
    poise.className = 'xm-poise';
    const poiseFill = document.createElement('div');
    poiseFill.className = 'xm-poise-fill';
    poise.appendChild(poiseFill);
    const pipRow = document.createElement('div');
    pipRow.className = 'xm-pips';
    const pips = [0, 1, 2].map(() => pipRow.appendChild(document.createElement('span')));
    const name = document.createElement('span');
    name.className = 'xm-ebar-name';
    el.append(name, b.frame, poise, pipRow);
    el.style.display = 'none';
    ebarLayer.appendChild(el);
    pool.push({
      el,
      name,
      frame: b.frame,
      fill: b.fill,
      chip: b.chip,
      poise,
      poiseFill,
      pips,
      id: null,
      chip01: { value: 1, hold: 0, last: 1 },
      shownKey: '',
    });
  }
  const byId = new Map<EntityId, EnemyBar>();

  const bannerEl = document.createElement('div');
  bannerEl.className = 'xm-banner';
  const bannerText = document.createElement('span');
  bannerText.className = 'xm-banner-text xm-title';
  bannerEl.appendChild(bannerText);
  root.appendChild(bannerEl);
  let bannerLeft = 0;
  const toastEl = document.createElement('div');
  toastEl.className = 'xm-toast xm-panel';
  root.appendChild(toastEl);
  let toastLeft = 0;

  const autoBadge = document.createElement('div');
  autoBadge.className = 'xm-auto-badge';
  autoBadge.setAttribute('role', 'status');
  const autoLabel = document.createElement('span');
  autoLabel.className = 'xm-auto-badge-label xm-title';
  autoLabel.textContent = t('autoplayOn');
  autoLabel.lang = LANG;
  const autoHint = document.createElement('span');
  autoHint.className = 'xm-auto-badge-hint';
  autoHint.lang = LANG;
  autoBadge.append(autoLabel, autoHint);
  autoBadge.hidden = true;
  root.appendChild(autoBadge);
  let autoKey = '';

  const netEl = document.createElement('div');
  netEl.className = 'xm-net-status';
  netEl.setAttribute('role', 'status');
  netEl.lang = LANG;
  netEl.hidden = true;
  root.appendChild(netEl);
  let netKey = '';
  let netOnlineLeft = 0;

  const updatePlayer = (dt: number, player: PlayerBarInfo | undefined) => {
    if (!player || !(player.maxHp > 0)) return;
    const hp01 = clamp01(player.hp / player.maxHp);
    stepChip(playerChip, hp01, dt);
    const energy01 = player.energy01 === undefined ? undefined : clamp01(player.energy01);
    const key = `${hp01.toFixed(3)}|${playerChip.value.toFixed(3)}|${energy01?.toFixed(3)}`;
    if (key === playerKey) return;
    playerKey = key;
    playerBar.fill.style.transform = scaleX(hp01);
    playerBar.chip.style.transform = scaleX(playerChip.value);
    nums.textContent = `${Math.ceil(Math.max(0, player.hp))} / ${player.maxHp}`;
    panel.classList.toggle('is-low', hp01 < LOW_HP);
    energy.style.display = energy01 === undefined ? 'none' : '';
    if (energy01 !== undefined) {
      energyFill.style.strokeDasharray = `${(energy01 * 100).toFixed(2)} 100`;
      energy.classList.toggle('is-full', energy01 >= 1);
    }
  };

  const claim = (e: EnemyBarInfo): EnemyBar | undefined => {
    const existing = byId.get(e.id);
    if (existing) return existing;
    const b = pool.find((p) => p.id === null);
    if (!b) return undefined;
    b.id = e.id;
    b.chip01 = { value: 1, hold: 0, last: 1 };
    b.shownKey = '';
    b.el.className = `xm-ebar xm-ebar-${e.kind}`;
    b.el.style.display = '';
    byId.set(e.id, b);
    return b;
  };

  const updateEnemies = (dt: number, enemies: readonly EnemyBarInfo[]) => {
    const seen = new Set<EntityId>();
    for (const e of enemies) {
      const hasPoise = e.poise !== undefined && e.maxPoise !== undefined && e.maxPoise > 0;
      const poise01 = hasPoise ? clamp01(e.poise! / e.maxPoise!) : 1;
      const engaged = e.hp < e.maxHp || e.marks > 0 || poise01 < 1;
      if ((!engaged && !e.name) || e.sx === undefined || e.sy === undefined) continue;
      const b = claim(e);
      if (!b) continue;
      seen.add(e.id);
      const hp01 = e.maxHp > 0 ? clamp01(e.hp / e.maxHp) : 0;
      stepChip(b.chip01, hp01, dt);
      b.el.style.transform = `translate3d(${e.sx.toFixed(1)}px, ${e.sy.toFixed(1)}px, 0) translate(-50%, -100%)`;
      const key = `${hp01.toFixed(3)}|${b.chip01.value.toFixed(3)}|${poise01.toFixed(3)}|${e.marks}|${e.dying}|${engaged}|${e.name}|${e.hostile}`;
      if (key === b.shownKey) continue;
      b.shownKey = key;
      b.name.textContent = e.name ?? '';
      b.name.style.display = e.name ? '' : 'none';
      b.frame.style.display = engaged ? '' : 'none';
      b.el.classList.toggle('is-hostile', e.hostile === true);
      b.el.classList.toggle('is-friendly', e.hostile === false);
      b.fill.style.transform = scaleX(hp01);
      b.chip.style.transform = scaleX(b.chip01.value);
      b.poise.style.display = hasPoise && engaged ? '' : 'none';
      const pipRow = b.pips[0]?.parentElement;
      if (pipRow) pipRow.style.display = engaged ? '' : 'none';
      b.poiseFill.style.transform = scaleX(poise01);
      b.poise.classList.toggle('is-broken', hasPoise && poise01 === 0);
      b.pips.forEach((p, i) => p.classList.toggle('is-lit', i < e.marks));
      b.el.classList.toggle('is-dying', e.dying);
    }
    for (const [id, b] of byId) {
      if (seen.has(id)) continue;
      b.id = null;
      b.el.style.display = 'none';
      byId.delete(id);
    }
  };

  return {
    update: (dt, player, enemies) => {
      updatePlayer(dt, player);
      updateEnemies(dt, enemies);
      if (bannerLeft > 0) {
        bannerLeft -= dt;
        if (bannerLeft <= 0) bannerEl.classList.remove('is-visible');
      }
      if (toastLeft > 0) {
        toastLeft -= dt;
        if (toastLeft <= 0) toastEl.classList.remove('is-visible');
      }
      if (netOnlineLeft > 0) {
        netOnlineLeft -= dt;
        if (netOnlineLeft <= 0) netEl.hidden = true;
      }
    },
    banner: (text, seconds = 2, tone = 'wave') => {
      bannerText.textContent = text;
      bannerEl.className = `xm-banner is-${tone}`;
      void bannerEl.offsetWidth;
      bannerEl.classList.add('is-visible');
      bannerLeft = seconds;
    },
    toast: (text) => {
      toastEl.textContent = text;
      toastEl.classList.add('is-visible');
      toastLeft = 1.4;
    },
    setAutoplay: ({ on, hint }) => {
      const key = `${on}|${hint}`;
      if (key === autoKey) return;
      autoKey = key;
      autoBadge.hidden = !on;
      autoBadge.classList.toggle('is-on', on);
      autoHint.textContent = hint;
    },
    setNetStatus: (info) => {
      const key = info ? `${info.tone}|${info.text}` : '';
      if (key === netKey) return;
      const wasShown = netKey !== '';
      netKey = key;
      if (!info) {
        netEl.hidden = true;
        netOnlineLeft = 0;
        return;
      }
      netEl.className = `xm-net-status is-${info.tone}`;
      netEl.textContent = info.text;
      if (info.tone === 'online') {
        netEl.hidden = !wasShown;
        netOnlineLeft = wasShown ? NET_ONLINE_SECONDS : 0;
      } else {
        netEl.hidden = false;
        netOnlineLeft = 0;
      }
    },
    dispose: () => root.remove(),
  };
}
