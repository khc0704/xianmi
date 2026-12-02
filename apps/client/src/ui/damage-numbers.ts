import './theme.css';
import './damage-numbers.css';
import { clampIntoView, createSafeAreaProbe, type Insets } from './safe-area';

export type FloatStyle =
  'normal' | 'heavy' | 'crit' | 'thunder' | 'burst' | 'hurt' | 'break' | 'evade' | 'stun';

export interface FloatSpawn {
  x: number;
  y: number;
  z: number;
  text: string;
  style: FloatStyle;
  caption?: string;
}

export type Projector = (x: number, y: number, z: number, out: { x: number; y: number }) => boolean;

export interface DamageNumbers {
  spawn(s: FloatSpawn): void;
  update(dt: number, project: Projector): void;
  clear(): void;
  dispose(): void;
}

const POOL = 48;
const POP: Record<FloatStyle, number> = {
  normal: 0.5,
  heavy: 0.6,
  crit: 0.9,
  thunder: 0.6,
  burst: 1.0,
  hurt: 0.45,
  break: 0.8,
  evade: 0.3,
  stun: 0.4,
};
const LIFE: Record<FloatStyle, number> = {
  normal: 0.8,
  heavy: 0.9,
  crit: 1.05,
  thunder: 0.95,
  burst: 1.25,
  hurt: 0.95,
  break: 1.3,
  evade: 0.75,
  stun: 1.0,
};
const RISE = 46;
const EDGE_MARGIN = 6;

interface Item {
  el: HTMLDivElement;
  text: HTMLSpanElement;
  caption: HTMLSpanElement;
  active: boolean;
  x: number;
  y: number;
  z: number;
  age: number;
  life: number;
  driftX: number;
  born: number;
  pop: number;
  width: number;
  height: number;
}

export function createDamageNumbers(
  container: HTMLElement,
  opts: { reducedMotion?: boolean } = {},
): DamageNumbers {
  const layer = document.createElement('div');
  layer.className = 'xm-floats';
  container.appendChild(layer);
  const reduced = opts.reducedMotion ?? false;
  const p = { x: 0, y: 0 };
  let serial = 0;

  const pool: Item[] = [];
  for (let i = 0; i < POOL; i++) {
    const el = document.createElement('div');
    el.className = 'xm-float';
    const caption = document.createElement('span');
    caption.className = 'xm-float-caption';
    const text = document.createElement('span');
    text.className = 'xm-float-text';
    el.append(caption, text);
    layer.appendChild(el);
    pool.push({
      el,
      text,
      caption,
      active: false,
      x: 0,
      y: 0,
      z: 0,
      age: 0,
      life: 1,
      driftX: 0,
      born: 0,
      pop: 0,
      width: -1,
      height: 0,
    });
  }

  const safeArea = createSafeAreaProbe(layer);
  const view = { width: 0, height: 0 };
  let insets: Insets = { top: 0, right: 0, bottom: 0, left: 0 };
  let viewDirty = true;
  const markViewDirty = () => {
    viewDirty = true;
  };
  const resizeObserver =
    typeof ResizeObserver !== 'undefined' ? new ResizeObserver(markViewDirty) : null;
  resizeObserver?.observe(layer);
  if (!resizeObserver) window.addEventListener('resize', markViewDirty);

  const hide = (it: Item) => {
    it.active = false;
    it.el.style.display = 'none';
  };
  pool.forEach(hide);

  const popScale = (age: number, amp: number) => {
    if (reduced) return 1;
    const k = Math.min(1, age / 0.14);
    return 1 + amp * (1 - k) ** 2;
  };

  return {
    spawn: (s) => {
      let it = pool.find((i) => !i.active);
      if (!it) it = pool.reduce((a, b) => (a.born < b.born ? a : b));
      it.active = true;
      it.x = s.x;
      it.y = s.y;
      it.z = s.z;
      it.age = 0;
      it.life = LIFE[s.style];
      it.pop = POP[s.style];
      it.born = serial++;
      it.driftX =
        (Math.random() - 0.5) *
        (s.style === 'normal' || s.style === 'heavy' || s.style === 'thunder' ? 34 : 14);
      it.el.className = `xm-float xm-float-${s.style}`;
      it.text.textContent = s.text;
      it.caption.textContent = s.caption ?? '';
      it.caption.style.display = s.caption ? '' : 'none';
      it.el.style.display = '';
      it.el.style.zIndex = String(it.born % 1000);
      it.width = -1;
    },
    update: (dt, project) => {
      if (viewDirty) {
        viewDirty = false;
        view.width = layer.clientWidth;
        view.height = layer.clientHeight;
        insets = safeArea.read();
      }
      for (const it of pool) {
        if (!it.active || it.width >= 0) continue;
        it.width = it.el.offsetWidth;
        it.height = it.el.offsetHeight;
      }
      for (const it of pool) {
        if (!it.active) continue;
        it.age += dt;
        if (it.age >= it.life || !project(it.x, it.y, it.z, p)) {
          hide(it);
          continue;
        }
        const k = it.age / it.life;
        const rise = (reduced ? 0.4 : 1) * RISE * (1 - (1 - k) ** 2);
        const fade = k < 0.6 ? 1 : 1 - (k - 0.6) / 0.4;
        const scale = popScale(it.age, it.pop);
        let x = p.x + it.driftX * Math.min(1, it.age * 4);
        let y = p.y - rise;
        if (p.x >= 0 && p.x <= view.width && p.y >= 0 && p.y <= view.height) {
          const c = clampIntoView(
            x,
            y - it.height / 2,
            (it.width * scale) / 2,
            (it.height * scale) / 2,
            view,
            insets,
            EDGE_MARGIN,
          );
          x = c.x;
          y = c.y + it.height / 2;
        }
        it.el.style.transform = `translate3d(${x.toFixed(1)}px, ${y.toFixed(1)}px, 0) translate(-50%, -100%) scale(${scale.toFixed(3)})`;
        it.el.style.opacity = fade.toFixed(3);
      }
    },
    clear: () => pool.forEach(hide),
    dispose: () => {
      resizeObserver?.disconnect();
      if (!resizeObserver) window.removeEventListener('resize', markViewDirty);
      safeArea.dispose();
      layer.remove();
    },
  };
}
