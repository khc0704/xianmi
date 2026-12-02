// Touch controls: floating virtual joystick (left half) + 御劍 flight button (right).
// Owner: gameplay engineer. Internal to input/ — game code only sees `InputFrame`.
// Pointer Events throughout (multi-touch safe: each control tracks its own pointerId).
import './touch.css';
import { STRINGS } from '../ui/strings';
import type { DeviceSample } from './keyboard';

export interface TouchControls {
  sample(): DeviceSample;
  /** Show the flight button in its "airborne" state (tap again to land). */
  setFlightActive(active: boolean): void;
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
const ENSO_SVG = `
<svg viewBox="0 0 100 100" aria-hidden="true" focusable="false">
  <defs>
    <filter id="xm-brush" x="-10%" y="-10%" width="120%" height="120%">
      <feTurbulence type="fractalNoise" baseFrequency="0.85" numOctaves="2" seed="7" result="n"/>
      <feDisplacementMap in="SourceGraphic" in2="n" scale="2.4" xChannelSelector="R" yChannelSelector="G"/>
    </filter>
    <radialGradient id="xm-wash">
      <stop offset="0" stop-color="#efe6d2" stop-opacity="0.34"/>
      <stop offset="0.78" stop-color="#efe6d2" stop-opacity="0.16"/>
      <stop offset="1" stop-color="#1a1714" stop-opacity="0.12"/>
    </radialGradient>
  </defs>
  <circle cx="50" cy="50" r="44" fill="url(#xm-wash)"/>
  <g filter="url(#xm-brush)" fill="none" stroke="#1a1714" stroke-linecap="round">
    <path d="M42.5 7.65 A43 43 0 1 1 17.06 22.36" stroke-width="2.6" stroke-opacity="0.6"/>
    <path d="M42.5 7.65 A43 43 0 0 1 82.94 77.64" stroke-width="5" stroke-opacity="0.32"/>
    <path d="M16.23 69.5 A39 39 0 0 1 16.23 30.5" stroke-width="1" stroke-opacity="0.3"/>
  </g>
</svg>`;

export function createTouchControls(container: HTMLElement): TouchControls {
  const root = document.createElement('div');
  root.className = 'xm-touch';

  const zone = document.createElement('div');
  zone.className = 'xm-stick-zone';
  zone.setAttribute('aria-label', `${STRINGS.joystick['zh-Hant']} / ${STRINGS.joystick.en}`);

  const stick = document.createElement('div');
  stick.className = 'xm-stick';
  stick.innerHTML = `<div class="xm-stick-base">${ENSO_SVG}</div><div class="xm-stick-knob"></div>`;
  const knob = stick.querySelector<HTMLDivElement>('.xm-stick-knob')!;

  const button = document.createElement('div');
  button.className = 'xm-flight';
  button.setAttribute('role', 'button');
  button.setAttribute(
    'aria-label',
    `${STRINGS.flightButton['zh-Hant']} / ${STRINGS.flightButton.en}`,
  );
  button.innerHTML = `<div class="xm-flight-ring">${ENSO_SVG.replace(/xm-(brush|wash)/g, 'xm-$1-b')}</div><span class="xm-seal">${[...STRINGS.flightButton['zh-Hant']].map((c) => `<span>${c}</span>`).join('')}</span>`;

  root.append(zone, stick, button);
  container.appendChild(root);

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
    const shaped = m01 <= DEAD_ZONE ? 0 : Math.min(1, (m01 - DEAD_ZONE) / (SATURATION - DEAD_ZONE));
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

  const capture = (el: HTMLElement, id: number) => {
    try {
      el.setPointerCapture(id);
    } catch {
      // Synthetic / already-released pointers cannot be captured; tracking still works.
    }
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

  // --- Flight button ----------------------------------------------------------------------
  const buttonPointers = new Set<number>();
  let flightPresses = 0;

  const onButtonDown = (e: PointerEvent) => {
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    e.preventDefault();
    if (buttonPointers.size === 0) {
      flightPresses++;
      try {
        navigator.vibrate?.(12);
      } catch {
        // Vibration unsupported / disallowed: ignore.
      }
    }
    buttonPointers.add(e.pointerId);
    capture(button, e.pointerId);
    button.classList.add('is-pressed');
  };
  const onButtonUp = (e: PointerEvent) => {
    buttonPointers.delete(e.pointerId);
    if (buttonPointers.size === 0) button.classList.remove('is-pressed');
  };
  button.addEventListener('pointerdown', onButtonDown);
  button.addEventListener('pointerup', onButtonUp);
  button.addEventListener('pointercancel', onButtonUp);
  button.addEventListener('lostpointercapture', onButtonUp);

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
    buttonPointers.clear();
    button.classList.remove('is-pressed');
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
      const s: DeviceSample = { moveX: outX, moveY: outY, flightPresses };
      flightPresses = 0;
      return s;
    },
    setFlightActive: (active) => {
      button.classList.toggle('is-airborne', active);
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
