import './theme.css';
import './skill-bar.css';
import type { CombatButton } from '@xianmi/shared';
import { COMBAT_BUTTONS } from '../input/device';
import { CooldownTracker } from './cooldown-tracker';
import { SKILL_ICONS } from './icons';
import { STRINGS, bilingual, type StringKey } from './strings';

export interface SkillBar {
  setCooldowns(remaining: Partial<Record<CombatButton, number>> | undefined): void;
  setCombatEnabled(enabled: boolean): void;
  setFlightActive(active: boolean): void;
  dispose(): void;
}

const MOUSE_LEFT =
  '<svg class="xm-key-mouse" viewBox="0 0 12 16" aria-hidden="true">' +
  '<rect x="1" y="1" width="10" height="14" rx="5"/><path d="M6 1.2V7H1.2A5 5 0 0 1 6 1.2Z"/></svg>';

const SLOTS: Record<CombatButton, { label: StringKey; key: string }> = {
  attack: { label: 'attackButton', key: MOUSE_LEFT },
  skill1: { label: 'skill1Button', key: 'Q' },
  skill2: { label: 'skill2Button', key: 'E' },
  dodge: { label: 'dodgeButton', key: 'Space' },
};

const glyphs = (key: StringKey) =>
  [...STRINGS[key]['zh-Hant']].map((c) => `<span>${c}</span>`).join('');

export function createSkillBar(container: HTMLElement): SkillBar {
  const root = document.createElement('div');
  root.className = 'xm-skillbar';

  const slotEls = {} as Record<CombatButton, HTMLDivElement>;
  const cdText = {} as Record<CombatButton, HTMLSpanElement>;
  for (const slot of COMBAT_BUTTONS) {
    const el = document.createElement('div');
    el.className = `xm-slot xm-slot-${slot}`;
    el.setAttribute('aria-label', bilingual(SLOTS[slot].label));
    el.innerHTML =
      `<div class="xm-slot-face">${SKILL_ICONS[slot]}</div><div class="xm-slot-cd"></div>` +
      `<div class="xm-slot-rim"></div><span class="xm-slot-cd-text"></span>` +
      `<span class="xm-key">${SLOTS[slot].key}</span>`;
    root.appendChild(el);
    slotEls[slot] = el;
    cdText[slot] = el.querySelector<HTMLSpanElement>('.xm-slot-cd-text')!;
  }

  const flight = document.createElement('div');
  flight.className = 'xm-slot-flight';
  flight.setAttribute('aria-label', bilingual('flightButton'));
  flight.innerHTML = `<span class="xm-seal">${glyphs('flightButton')}</span><span class="xm-key">F</span>`;
  root.appendChild(flight);
  container.appendChild(root);

  const trackers = {} as Record<CombatButton, CooldownTracker>;
  for (const slot of COMBAT_BUTTONS) trackers[slot] = new CooldownTracker();
  const shown: Partial<Record<CombatButton, string>> = {};

  return {
    setCooldowns: (remaining) => {
      for (const slot of COMBAT_BUTTONS) {
        const tracker = trackers[slot];
        const frac = tracker.update(remaining?.[slot]);
        const rem = tracker.remaining;
        const key = `${frac.toFixed(3)}|${rem >= 1 ? Math.ceil(rem) : ''}`;
        if (shown[slot] === key) continue;
        const el = slotEls[slot];
        const wasCooling = el.classList.contains('is-cooling');
        el.style.setProperty('--cd', frac.toFixed(3));
        el.classList.toggle('is-cooling', frac > 0);
        cdText[slot].textContent = rem >= 1 ? String(Math.ceil(rem)) : '';
        if (wasCooling && frac === 0) {
          el.classList.remove('is-ready');
          void el.offsetWidth;
          el.classList.add('is-ready');
        }
        shown[slot] = key;
      }
    },
    setCombatEnabled: (enabled) => root.classList.toggle('is-combat-disabled', !enabled),
    setFlightActive: (active) => flight.classList.toggle('is-airborne', active),
    dispose: () => root.remove(),
  };
}
