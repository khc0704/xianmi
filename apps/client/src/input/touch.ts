// Touch controls: floating virtual joystick (left half), combat action cluster (right): a large
// attack button with 驚雷步 / 天雷引 / 閃避 around it, plus the 御劍 flight button.
// Owner: gameplay engineer. Internal to input/ — game code only sees `InputFrame`.
// Pointer Events throughout (multi-touch safe: each control tracks its own pointerIds).
// Touch never sends an explicit aim: the sim auto-targets (docs/combat.md §4).
import './touch.css';
import type { CombatButton } from '@xianmi/shared';
import { STRINGS, bilingual, type StringKey } from '../ui/strings';
import { HoldRepeat } from './hold-repeat';
import { COMBAT_BUTTONS, nowSec, type ButtonCounts, type DeviceSample } from './device';

export interface TouchControls {
  sample(): DeviceSample;
  /** Show the flight button in its "airborne" state (tap again to land). */
  setFlightActive(active: boolean): void;
  /** Dim the combat buttons (e.g. while flying, when the sim ignores combat input). */
  setCombatEnabled(enabled: boolean): void;
  /** Remaining cooldown per slot (s), from the player's CombatEntityView. */
  setCooldowns(cooldowns: Partial<Record<CombatButton, number>> | undefined): void;
  /** Release every touch (blur / tab hidden). */
  reset(): void;
  dispose(): void;
}

/** Fraction of the travel radius ignored around the centre. */
const DEAD_ZONE = 0.14;
/** Beyond this fraction of the travel radius the stick reads as full tilt. */
const SATURATION = 0.9;
/** Knob travel radius as a fraction of the base size. */
const TRAVEL = 0.32;

// Brush-stroke ensō (圓相) ring; static, so the SVG filter is rasterised once.
const ensoSvg = (id: string) => `
<svg viewBox="0 0 100 100" aria-hidden="true" focusable="false">
  <defs>
    <filter id="xm-brush-${id}" x="-10%" y="-10%" width="120%" height="120%">
      <feTurbulence type="fractalNoise" baseFrequency="0.85" numOctaves="2" seed="7" result="n"/>
      <feDisplacementMap in="SourceGraphic" in2="n" scale="2.4" xChannelSelector="R" yChannelSelector="G"/>
    </filter>
    <radialGradient id="xm-wash-${id}">
      <stop offset="0" stop-color="#efe6d2" stop-opacity="0.34"/>
      <stop offset="0.78" stop-color="#efe6d2" stop-opacity="0.16"/>
      <stop offset="1" stop-color="#1a1714" stop-opacity="0.12"/>
    </radialGradient>
  </defs>
  <circle cx="50" cy="50" r="44" fill="url(#xm-wash-${id})"/>
  <g filter="url(#xm-brush-${id})" fill="none" stroke="#1a1714" stroke-linecap="round">
    <path d="M42.5 7.65 A43 43 0 1 1 17.06 22.36" stroke-width="2.6" stroke-opacity="0.6"/>
    <path d="M42.5 7.65 A43 43 0 0 1 82.94 77.64" stroke-width="5" stroke-opacity="0.32"/>
    <path d="M16.23 69.5 A39 39 0 0 1 16.23 30.5" stroke-width="1" stroke-opacity="0.3"/>
  </g>
</svg>`;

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
  stick.innerHTML = `<div class="xm-stick-base">${ensoSvg('stick')}</div><div class="xm-stick-knob"></div>`;
  const knob = stick.querySelector<HTMLDivElement>('.xm-stick-knob')!;

  // --- Action cluster ---------------------------------------------------------------------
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
    `<div class="xm-ring">${ensoSvg('flight')}</div><span class="xm-seal">${glyphs('flightButton')}</span>`,
  );

  const slotEls = {} as Record<CombatButton, HTMLDivElement>;
  const cdText = {} as Record<CombatButton, HTMLSpanElement>;
  for (const slot of COMBAT_BUTTONS) {
    const el = makeButton(
      `xm-act xm-act-${slot}`,
      SLOT_LABEL[slot],
      `<div class="xm-ring">${ensoSvg(slot)}</div>` +
        `<span class="xm-act-label">${glyphs(SLOT_LABEL[slot])}</span>` +
        `<div class="xm-cd"></div><span class="xm-cd-text"></span>`,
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
    } catch {
      // Synthetic / already-released pointers cannot be captured; tracking still works.
    }
  };
  const buzz = (ms: number) => {
    try {
      navigator.vibrate?.(ms);
    } catch {
      // Vibration unsupported / disallowed: ignore.
    }
  };

  // --- Joystick ---------------------------------------------------------------------------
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
      // Drag the base along behind the thumb so reversing direction responds immediately.
      originX += (dx / len) * (len - travel);
      originY += (dy / len) * (len - travel);
      place(originX, originY);
      dx = p.x - originX;
      dy = p.y - originY;
      len = travel;
    }
    placeKnob(dx, dy);
    const m01 = len / travel;
    const shaped =
      m01 <= DEAD_ZONE ? 0 : Math.min(1, (m01 - DEAD_ZONE) / (SATURATION - DEAD_ZONE));
    if (shaped === 0 || len === 0) {
      outX = 0;
      outY = 0;
    } else {
      outX = (dx / len) * shaped;
      outY = (-dy / len) * shaped; // screen y grows downward; InputFrame +y is up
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
    // Float the base to where the thumb landed, kept fully on screen.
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

  // --- Buttons (each tracks its own pointers; any number can be held at once) ----------------
  let flightPresses = 0;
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

  // --- Cooldown sweeps -----------------------------------------------------------------------
  const cdTotal: Partial<Record<CombatButton, number>> = {};
  const cdLast: Partial<Record<CombatButton, number>> = {};
  const cdShown: Partial<Record<CombatButton, string>> = {};

  const setCooldowns = (cooldowns: Partial<Record<CombatButton, number>> | undefined) => {
    for (const slot of COMBAT_BUTTONS) {
      const raw = cooldowns?.[slot] ?? 0;
      const rem = Number.isFinite(raw) && raw > 0 ? raw : 0;
      const last = cdLast[slot] ?? 0;
      // A jump up means a new cooldown started: remember its full length for the sweep.
      if (rem > last + 0.05) cdTotal[slot] = rem;
      cdLast[slot] = rem;
      const total = cdTotal[slot] ?? 0;
      const frac = rem > 0 && total > 0 ? Math.min(1, rem / total) : 0;
      const key = `${frac.toFixed(3)}|${rem >= 1 ? Math.ceil(rem) : ''}`;
      if (cdShown[slot] === key) continue;
      const el = slotEls[slot];
      const wasCooling = el.classList.contains('is-cooling');
      el.style.setProperty('--cd', frac.toFixed(3));
      el.classList.toggle('is-cooling', frac > 0);
      cdText[slot].textContent = rem >= 1 ? String(Math.ceil(rem)) : '';
      if (wasCooling && frac === 0) {
        // Ready again: a short ink pulse.
        el.classList.remove('is-ready');
        void el.offsetWidth;
        el.classList.add('is-ready');
      }
      cdShown[slot] = key;
    }
  };

  // --- Browser gesture suppression (scroll, pinch-zoom, double-tap zoom, long-press menus) ---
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
  document.addEventListener('gesturestart', prevent, opts); // iOS Safari pinch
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
      const s: DeviceSample = { moveX: outX, moveY: outY, flightPresses, presses };
      flightPresses = 0;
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
