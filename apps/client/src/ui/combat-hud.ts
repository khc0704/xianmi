// Combat HUD: player 氣血 bar, enemy bars over heads (only when damaged), elite poise, 雷印 pips,
// centre banner and toast. Owner: gameplay engineer. DOM overlay; never intercepts input.
import './combat-hud.css';
import type { EntityId, EntityKind } from '@xianmi/shared';
import { LANG, t } from './strings';

export interface EnemyBarInfo {
  id: EntityId;
  kind: EntityKind;
  hp: number;
  maxHp: number;
  poise?: number;
  maxPoise?: number;
  marks: number;
  /** Screen position of the bar anchor (CSS px), or undefined when off-screen / behind camera. */
  sx?: number;
  sy?: number;
  dying: boolean;
}

export interface CombatHud {
  /** Per rendered frame (real dt). */
  update(dt: number, player: { hp: number; maxHp: number } | undefined, enemies: readonly EnemyBarInfo[]): void;
  /** Big centred text (wave start, defeat). `seconds` = how long it stays. */
  banner(text: string, seconds?: number, tone?: 'ink' | 'seal'): void;
  /** Small transient message (mute toggled…). */
  toast(text: string): void;
  dispose(): void;
}

/** Delay (s) before the damage chip starts draining, and its drain rate (fraction of max / s). */
const CHIP_HOLD = 0.4;
const CHIP_RATE = 0.6;
const ENEMY_POOL = 24;

interface EnemyBar {
  el: HTMLDivElement;
  fill: HTMLDivElement;
  chip: HTMLDivElement;
  poise: HTMLDivElement | null;
  poiseFill: HTMLDivElement;
  pips: HTMLSpanElement[];
  id: EntityId | null;
  kind: EntityKind | null;
  chipValue: number;
  chipHold: number;
  lastHp01: number;
  shownKey: string;
}

const bar = (cls: string) => {
  const el = document.createElement('div');
  el.className = `xm-bar ${cls}`;
  const chip = document.createElement('div');
  chip.className = 'xm-bar-chip';
  const fill = document.createElement('div');
  fill.className = 'xm-bar-fill';
  el.append(chip, fill);
  return { el, chip, fill };
};

export function createCombatHud(container: HTMLElement): CombatHud {
  const root = document.createElement('div');
  root.className = 'xm-chud';
  container.appendChild(root);

  // --- Player panel ------------------------------------------------------------------------
  const panel = document.createElement('div');
  panel.className = 'xm-player';
  const label = document.createElement('span');
  label.className = 'xm-player-label';
  label.textContent = t('hpLabel');
  label.lang = LANG;
  const pbar = bar('xm-bar-player');
  const nums = document.createElement('span');
  nums.className = 'xm-player-nums';
  panel.append(label, pbar.el, nums);
  root.appendChild(panel);
  let playerChip = 1;
  let playerChipHold = 0;
  let playerLast = 1;
  let playerKey = '';

  // --- Enemy bars --------------------------------------------------------------------------
  const ebarLayer = document.createElement('div');
  ebarLayer.className = 'xm-ebars';
  root.appendChild(ebarLayer);
  const pool: EnemyBar[] = [];
  for (let i = 0; i < ENEMY_POOL; i++) {
    const wrap = document.createElement('div');
    wrap.className = 'xm-ebar';
    const b = bar('xm-bar-enemy');
    const pips = document.createElement('div');
    pips.className = 'xm-pips';
    const pipEls = [0, 1, 2].map(() => {
      const s = document.createElement('span');
      pips.appendChild(s);
      return s;
    });
    const poise = document.createElement('div');
    poise.className = 'xm-poise';
    const poiseFill = document.createElement('div');
    poiseFill.className = 'xm-poise-fill';
    poise.appendChild(poiseFill);
    wrap.append(b.el, poise, pips);
    wrap.style.display = 'none';
    ebarLayer.appendChild(wrap);
    pool.push({
      el: wrap,
      fill: b.fill,
      chip: b.chip,
      poise,
      poiseFill,
      pips: pipEls,
      id: null,
      kind: null,
      chipValue: 1,
      chipHold: 0,
      lastHp01: 1,
      shownKey: '',
    });
  }
  const byId = new Map<EntityId, EnemyBar>();

  // --- Banner & toast ----------------------------------------------------------------------
  const bannerEl = document.createElement('div');
  bannerEl.className = 'xm-banner';
  root.appendChild(bannerEl);
  let bannerLeft = 0;
  const toastEl = document.createElement('div');
  toastEl.className = 'xm-toast';
  root.appendChild(toastEl);
  let toastLeft = 0;

  const chipStep = (value: number, hp01: number, hold: number, dt: number) => {
    if (hp01 >= value) return { value: hp01, hold: 0 };
    if (hold > 0) return { value, hold: hold - dt };
    return { value: Math.max(hp01, value - CHIP_RATE * dt), hold: 0 };
  };

  return {
    update: (dt, player, enemies) => {
      // Player.
      if (player && player.maxHp > 0) {
        const hp01 = Math.max(0, Math.min(1, player.hp / player.maxHp));
        if (hp01 < playerLast - 1e-6) playerChipHold = CHIP_HOLD;
        playerLast = hp01;
        const c = chipStep(playerChip, hp01, playerChipHold, dt);
        playerChip = c.value;
        playerChipHold = c.hold;
        const key = `${hp01.toFixed(3)}|${playerChip.toFixed(3)}`;
        if (key !== playerKey) {
          pbar.fill.style.transform = `scaleX(${hp01.toFixed(4)})`;
          pbar.chip.style.transform = `scaleX(${playerChip.toFixed(4)})`;
          nums.textContent = `${Math.ceil(Math.max(0, player.hp))} / ${player.maxHp}`;
          panel.classList.toggle('is-low', hp01 < 0.3);
          playerKey = key;
        }
      }

      // Enemies: show bars only when damaged (or marked / poise dented) and on screen.
      const seen = new Set<EntityId>();
      for (const e of enemies) {
        const damaged =
          e.hp < e.maxHp ||
          e.marks > 0 ||
          (e.poise !== undefined && e.maxPoise !== undefined && e.poise < e.maxPoise);
        if (!damaged || e.sx === undefined || e.sy === undefined) continue;
        let b = byId.get(e.id);
        if (!b) {
          b = pool.find((p) => p.id === null);
          if (!b) continue;
          b.id = e.id;
          b.kind = e.kind;
          b.chipValue = 1;
          b.chipHold = 0;
          b.lastHp01 = 1;
          b.shownKey = '';
          b.el.className = `xm-ebar xm-ebar-${e.kind}`;
          b.el.style.display = '';
          byId.set(e.id, b);
        }
        seen.add(e.id);
        const hp01 = e.maxHp > 0 ? Math.max(0, Math.min(1, e.hp / e.maxHp)) : 0;
        if (hp01 < b.lastHp01 - 1e-6) b.chipHold = CHIP_HOLD;
        b.lastHp01 = hp01;
        const c = chipStep(b.chipValue, hp01, b.chipHold, dt);
        b.chipValue = c.value;
        b.chipHold = c.hold;
        b.el.style.transform = `translate3d(${e.sx.toFixed(1)}px, ${e.sy.toFixed(1)}px, 0) translate(-50%, -100%)`;
        const hasPoise = e.poise !== undefined && e.maxPoise !== undefined && e.maxPoise > 0;
        const poise01 = hasPoise ? Math.max(0, Math.min(1, e.poise! / e.maxPoise!)) : 0;
        const key = `${hp01.toFixed(3)}|${b.chipValue.toFixed(3)}|${poise01.toFixed(3)}|${e.marks}|${e.dying}`;
        if (key !== b.shownKey) {
          b.fill.style.transform = `scaleX(${hp01.toFixed(4)})`;
          b.chip.style.transform = `scaleX(${b.chipValue.toFixed(4)})`;
          if (b.poise) {
            b.poise.style.display = hasPoise ? '' : 'none';
            b.poiseFill.style.transform = `scaleX(${poise01.toFixed(4)})`;
            b.poise.classList.toggle('is-broken', hasPoise && poise01 === 0);
          }
          b.pips.forEach((p, i) => p.classList.toggle('is-lit', i < e.marks));
          b.el.classList.toggle('is-dying', e.dying);
          b.shownKey = key;
        }
      }
      for (const [id, b] of byId) {
        if (seen.has(id)) continue;
        b.id = null;
        b.el.style.display = 'none';
        byId.delete(id);
      }

      // Banner / toast.
      if (bannerLeft > 0) {
        bannerLeft -= dt;
        if (bannerLeft <= 0) bannerEl.classList.remove('is-visible');
      }
      if (toastLeft > 0) {
        toastLeft -= dt;
        if (toastLeft <= 0) toastEl.classList.remove('is-visible');
      }
    },
    banner: (text, seconds = 2, tone = 'ink') => {
      bannerEl.textContent = text;
      bannerEl.classList.toggle('is-seal', tone === 'seal');
      bannerEl.classList.remove('is-visible');
      void bannerEl.offsetWidth;
      bannerEl.classList.add('is-visible');
      bannerLeft = seconds;
    },
    toast: (text) => {
      toastEl.textContent = text;
      toastEl.classList.add('is-visible');
      toastLeft = 1.4;
    },
    dispose: () => root.remove(),
  };
}
