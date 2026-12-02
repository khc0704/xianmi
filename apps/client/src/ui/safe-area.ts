export interface Insets {
  top: number;
  right: number;
  bottom: number;
  left: number;
}

export interface SafeAreaProbe {
  read(): Insets;
  dispose(): void;
}

export function createSafeAreaProbe(parent: HTMLElement): SafeAreaProbe {
  const probe = document.createElement('div');
  probe.setAttribute('aria-hidden', 'true');
  probe.style.cssText =
    'position:absolute;left:0;top:0;width:0;height:0;visibility:hidden;pointer-events:none;' +
    'padding:env(safe-area-inset-top,0px) env(safe-area-inset-right,0px) ' +
    'env(safe-area-inset-bottom,0px) env(safe-area-inset-left,0px);';
  parent.appendChild(probe);
  return {
    read: () => {
      const cs = getComputedStyle(probe);
      return {
        top: px(cs.paddingTop),
        right: px(cs.paddingRight),
        bottom: px(cs.paddingBottom),
        left: px(cs.paddingLeft),
      };
    },
    dispose: () => probe.remove(),
  };
}

function px(v: string): number {
  const n = parseFloat(v);
  return Number.isFinite(n) ? n : 0;
}

export interface Box {
  width: number;
  height: number;
}

export function clampIntoView(
  cx: number,
  cy: number,
  halfW: number,
  halfH: number,
  view: Box,
  insets: Insets,
  margin: number,
): { x: number; y: number } {
  return {
    x: clampAxis(cx, halfW, insets.left + margin, view.width - insets.right - margin),
    y: clampAxis(cy, halfH, insets.top + margin, view.height - insets.bottom - margin),
  };
}

function clampAxis(c: number, half: number, lo: number, hi: number): number {
  if (hi - lo <= half * 2) return (lo + hi) / 2;
  return Math.min(hi - half, Math.max(lo + half, c));
}
