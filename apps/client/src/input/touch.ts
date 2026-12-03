import '../ui/theme.css';
import './touch.css';
import type { CombatButton } from '@xianmi/shared';
import { CooldownTracker } from '../ui/cooldown-tracker';
import { SKILL_ICONS } from '../ui/icons';
import { STRINGS, bilingual, type StringKey } from '../ui/strings';
import { HoldRepeat } from './hold-repeat';
import { COMBAT_BUTTONS, nowSec, type ButtonCounts, type DeviceSample } from './device';

export interface TouchControls {
  sample(): DeviceSample;
  setFlightActive(active: boolean): void;
  setCombatEnabled(enabled: boolean): void;
  setCooldowns(cooldowns: Partial<Record<CombatButton, number>> | undefined): void;
  setAutoplay(on: boolean): void;
  reset(): void;
  dispose(): void;
}

const DEAD_ZONE = 0.14;
const SATURATION = 0.9;
const TRAVEL = 0.32;

const glyphs = (key: StringKey) =>
  [...STRINGS[key]['zh-Hant']].map((c) => `<span>${c}</span>`).join('');

const SLOT_LABEL: Record<CombatButton, StringKey> = {
  attack: 'attackButton',
  skill1: 'skill1Button',
  skill2: 'skill2Button',
  dodge: 'dodgeButton',
};

interface PressButton {
  el: HTMLDivElement;
  pointers: Set<number>;
}

export function createTouchControls(container: HTMLElement): TouchControls {
  const root = document.createElement('div');
  root.className = 'xm-touch';

  const zone = document.createElement('div');
  zone.className = 'xm-stick-zone';
  zone.setAttribute('aria-label', bilingual('joystick'));

  const stick = document.createElement('div');
  stick.className = 'xm-stick';
  stick.innerHTML = '<div class="xm-stick-base"></div><div class="xm-stick-knob"></div>';
  const knob = stick.querySelector<HTMLDivElement>('.xm-stick-knob')!;

  const actions = document.createElement('div');
  actions.className = 'xm-actions';

  const makeButton = (cls: string, label: StringKey, inner: string): HTMLDivElement => {
    const el = document.createElement('div');
    el.className = cls;
    el.setAttribute('role', 'button');
    el.setAttribute('aria-label', bilingual(label));
    el.innerHTML = inner;
    actions.appendChild(el);
    return el;
  };

  const flightEl = makeButton(
    'xm-flight',
    'flightButton',
    `<span class="xm-seal">${glyphs('flightButton')}</span>`,
  );
  const autoEl = makeButton(
    'xm-auto-btn',
    'autoplayButton',
    `<span class="xm-seal">${glyphs('autoplayButton')}</span>`,
  );
  autoEl.setAttribute('aria-pressed', 'false');

  const slotEls = {} as Record<CombatButton, HTMLDivElement>;
  const cdText = {} as Record<CombatButton, HTMLSpanElement>;
  for (const slot of COMBAT_BUTTONS) {
    const el = makeButton(
      `xm-act xm-act-${slot}`,
      SLOT_LABEL[slot],
      `<div class="xm-rim"></div><div class="xm-face">${SKILL_ICONS[slot]}</div>` +
        '<div class="xm-cd"></div><span class="xm-cd-text"></span>',
    );
    el.dataset.slot = slot;
    slotEls[slot] = el;
    cdText[slot] = el.querySelector<HTMLSpanElement>('.xm-cd-text')!;
  }

  root.append(zone, stick, actions);
  container.appendChild(root);

  const capture = (el: HTMLElement, id: number) => {
    try {
      el.setPointerCapture(id);
    } catch {}
  };
  const buzz = (ms: number) => {
    try {
      navigator.vibrate?.(ms);
    } catch {}
  };

  let stickId: number | null = null;
  let originX = 0;
  let originY = 0;
  let outX = 0;
  let outY = 0;

  const size = () => stick.offsetWidth || 128;

  const place = (x: number, y: number) => {
    const half = size() / 2;
    stick.style.transform = `translate3d(${x - half}px, ${y - half}px, 0)`;
  };
  const placeKnob = (dx: number, dy: number) => {
    knob.style.transform = `translate(-50%, -50%) translate3d(${dx}px, ${dy}px, 0)`;
  };
  const placeAtRest = () => {
    const w = root.clientWidth;
    const h = root.clientHeight;
    const half = size() / 2;
    place(Math.max(half + 24, w * 0.14), h - Math.max(half + 24, h * 0.22));
    placeKnob(0, 0);
  };

  const local = (e: PointerEvent) => {
    const r = root.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  };

  const track = (e: PointerEvent) => {
    const p = local(e);
    const travel = size() * TRAVEL;
    let dx = p.x - originX;
    let dy = p.y - originY;
    let len = Math.hypot(dx, dy);
    if (len > travel) {
      originX += (dx / len) * (len - travel);
      originY += (dy / len) * (len - travel);
      place(originX, originY);
      dx = p.x - originX;
      dy = p.y - originY;
      len = travel;
    }
    placeKnob(dx, dy);
    const m01 = len / travel;
    const shaped = m01 <= DEAD_ZONE ? 0 : Math.min(1, (m01 - DEAD_ZONE) / (SATURATION - DEAD_ZONE));
    if (shaped === 0 || len === 0) {
      outX = 0;
      outY = 0;
    } else {
      outX = (dx / len) * shaped;
      outY = (-dy / len) * shaped;
    }
  };

  const releaseStick = () => {
    stickId = null;
    outX = 0;
    outY = 0;
    stick.classList.remove('is-active');
    placeAtRest();
  };

  const onStickDown = (e: PointerEvent) => {
    if (stickId !== null || (e.pointerType === 'mouse' && e.button !== 0)) return;
    e.preventDefault();
    stickId = e.pointerId;
    capture(zone, e.pointerId);
    const p = local(e);
    const half = size() / 2 + 4;
    originX = Math.min(Math.max(p.x, half), Math.max(half, root.clientWidth - half));
    originY = Math.min(Math.max(p.y, half), Math.max(half, root.clientHeight - half));
    place(originX, originY);
    stick.classList.add('is-active');
    track(e);
  };
  const onStickMove = (e: PointerEvent) => {
    if (e.pointerId === stickId) track(e);
  };
  const onStickUp = (e: PointerEvent) => {
    if (e.pointerId === stickId) releaseStick();
  };

  zone.addEventListener('pointerdown', onStickDown);
  zone.addEventListener('pointermove', onStickMove);
  zone.addEventListener('pointerup', onStickUp);
  zone.addEventListener('pointercancel', onStickUp);
  zone.addEventListener('lostpointercapture', onStickUp);

  let flightPresses = 0;
  let autoplayPresses = 0;
  let presses: ButtonCounts = {};
  const attackRepeat = new HoldRepeat();
  const buttons: PressButton[] = [];

  const bindButton = (el: HTMLDivElement, onDown: () => void, onUp: () => void) => {
    const b: PressButton = { el, pointers: new Set() };
    buttons.push(b);
    el.addEventListener('pointerdown', (e) => {
      if (e.pointerType === 'mouse' && e.button !== 0) return;
      e.preventDefault();
      if (b.pointers.size === 0) {
        onDown();
        el.classList.add('is-pressed');
      }
      b.pointers.add(e.pointerId);
      capture(el, e.pointerId);
    });
    const up = (e: PointerEvent) => {
      if (!b.pointers.delete(e.pointerId)) return;
      if (b.pointers.size === 0) {
        el.classList.remove('is-pressed');
        onUp();
      }
    };
    el.addEventListener('pointerup', up);
    el.addEventListener('pointercancel', up);
    el.addEventListener('lostpointercapture', up);
  };

  bindButton(
    flightEl,
    () => {
      flightPresses++;
      buzz(12);
    },
    () => {},
  );
  bindButton(
    autoEl,
    () => {
      autoplayPresses++;
      buzz(12);
    },
    () => {},
  );
  const isolate = (e: Event) => e.stopPropagation();
  for (const type of ['pointerdown', 'pointerup', 'click'] as const) autoEl.addEventListener(type, isolate);
  bindButton(
    slotEls.attack,
    () => {
      attackRepeat.down(nowSec());
      buzz(8);
    },
    () => attackRepeat.up(),
  );
  for (const slot of ['skill1', 'skill2', 'dodge'] as const) {
    bindButton(
      slotEls[slot],
      () => {
        presses[slot] = (presses[slot] ?? 0) + 1;
        buzz(10);
      },
      () => {},
    );
  }

  const cooldowns = {} as Record<CombatButton, CooldownTracker>;
  for (const slot of COMBAT_BUTTONS) cooldowns[slot] = new CooldownTracker();
  const cdShown: Partial<Record<CombatButton, string>> = {};

  const setCooldowns = (remaining: Partial<Record<CombatButton, number>> | undefined) => {
    for (const slot of COMBAT_BUTTONS) {
      const tracker = cooldowns[slot];
      const frac = tracker.update(remaining?.[slot]);
      const rem = tracker.remaining;
      const key = `${frac.toFixed(3)}|${rem >= 1 ? Math.ceil(rem) : ''}`;
      if (cdShown[slot] === key) continue;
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
      cdShown[slot] = key;
    }
  };

  const prevent = (e: Event) => {
    if (e.cancelable) e.preventDefault();
  };
  const preventPinch = (e: TouchEvent) => {
    if (e.touches.length > 1 && e.cancelable) e.preventDefault();
  };
  const opts: AddEventListenerOptions = { passive: false };
  root.addEventListener('touchstart', prevent, opts);
  root.addEventListener('touchmove', prevent, opts);
  root.addEventListener('contextmenu', prevent);
  container.addEventListener('contextmenu', prevent);
  container.addEventListener('dblclick', prevent);
  document.addEventListener('touchmove', preventPinch, opts);
  // iOS Safari pinch-zoom only fires its non-standard gesture* events.
  document.addEventListener('gesturestart', prevent, opts);
  container.addEventListener('selectstart', prevent);

  const reset = () => {
    releaseStick();
    attackRepeat.reset();
    for (const b of buttons) {
      b.pointers.clear();
      b.el.classList.remove('is-pressed');
    }
  };
  const onVisibility = () => {
    if (document.hidden) reset();
  };
  window.addEventListener('blur', reset);
  document.addEventListener('visibilitychange', onVisibility);
  window.addEventListener('resize', placeAtRest);
  placeAtRest();

  return {
    sample: () => {
      const n = attackRepeat.take(nowSec());
      if (n > 0) presses.attack = (presses.attack ?? 0) + n;
      const s: DeviceSample = { moveX: outX, moveY: outY, flightPresses, autoplayPresses, presses };
      flightPresses = 0;
      autoplayPresses = 0;
      presses = {};
      return s;
    },
    setFlightActive: (active) => {
      flightEl.classList.toggle('is-airborne', active);
    },
    setCombatEnabled: (enabled) => {
      actions.classList.toggle('is-combat-disabled', !enabled);
    },
    setCooldowns,
    setAutoplay: (on) => {
      autoEl.classList.toggle('is-on', on);
      autoEl.setAttribute('aria-pressed', String(on));
    },
    reset,
    dispose: () => {
      window.removeEventListener('blur', reset);
      window.removeEventListener('resize', placeAtRest);
      document.removeEventListener('visibilitychange', onVisibility);
      document.removeEventListener('touchmove', preventPinch);
      document.removeEventListener('gesturestart', prevent);
      container.removeEventListener('selectstart', prevent);
      container.removeEventListener('contextmenu', prevent);
      container.removeEventListener('dblclick', prevent);
      root.remove();
    },
  };
}
