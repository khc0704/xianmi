import type { CombatButton } from '@xianmi/shared';

const svg = (body: string) =>
  `<svg class="xm-icon" viewBox="0 0 48 48" aria-hidden="true" focusable="false">${body}</svg>`;

export const SKILL_ICONS: Record<CombatButton, string> = {
  attack: svg(
    '<path d="M42 6 39.5 14.5 21 33 15 27 33.5 8.5Z" fill="currentColor"/>' +
      '<path d="M39 9 20 28" stroke="#fff" stroke-opacity=".7" stroke-width="1.2"/>' +
      '<path d="M12 24 24 36" stroke="currentColor" stroke-width="3.6" stroke-linecap="round"/>' +
      '<path d="M17 31 9.5 38.5" stroke="currentColor" stroke-width="3.4" stroke-linecap="round"/>' +
      '<circle cx="8" cy="40" r="2.6" fill="currentColor"/>',
  ),
  skill1: svg(
    '<path d="M30 3 15 26h9.5L19 45 37 19.5h-9.8L33 3Z" fill="currentColor"/>' +
      '<path d="M4 17h9M2 24h8M5 31h7" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" opacity=".75"/>',
  ),
  skill2: svg(
    '<path d="M10 20c-4 0-6-3-5-6 1-3 4-4 6-3 0-5 5-8 9-6 2-4 9-5 12 0 4-1 8 2 7 6 3 0 5 3 4 6-1 2-3 3-5 3Z" fill="currentColor" opacity=".9"/>' +
      '<path d="M26 22 17 35h6.5L19 46l12-15h-6.5l4-9Z" fill="currentColor"/>' +
      '<path d="M12 24 9 30M38 24l2 5" stroke="currentColor" stroke-width="2" stroke-linecap="round" opacity=".7"/>',
  ),
  dodge: svg(
    '<path d="M38 12C30 5 16 6 10 16c-4 7-2 16 5 20" fill="none" stroke="currentColor" stroke-width="3.6" stroke-linecap="round"/>' +
      '<path d="M9 30l6 7 7-5" fill="none" stroke="currentColor" stroke-width="3.6" stroke-linecap="round" stroke-linejoin="round"/>' +
      '<path d="M40 20c-5-3-12-3-16 1M41 28c-4-2-9-2-12 1" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" opacity=".7"/>',
  ),
};
