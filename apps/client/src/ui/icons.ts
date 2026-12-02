import type { CombatButton } from '@xianmi/shared';

const svg = (body: string) =>
  `<svg class="xm-icon" viewBox="0 0 64 64" aria-hidden="true" focusable="false">${body}</svg>`;

export const SKILL_ICONS: Record<CombatButton, string> = {
  attack: svg(
    '<path class="t" opacity=".55" d="M5 27C17 9 43 3 57 13C46 9 26 13 13 27Z"/>' +
      '<path class="t" d="M7 21C24 5 52 4 60 22C49 12 27 11 11 24Z"/>' +
      '<path d="M20 40 46.9 13.1 55 9 50.9 17.1 24 44Z"/>' +
      '<path class="d" d="M22 42 48.9 15.1 55 9 50.9 17.1 24 44Z"/>' +
      '<rect class="t" x="-8.5" y="-2.3" width="17" height="4.6" rx="2.3" transform="translate(21 43) rotate(45)"/>' +
      '<circle class="t" cx="21" cy="43" r="3"/>' +
      '<rect x="-5" y="-1.9" width="10" height="3.8" rx="1" transform="translate(15.8 48.2) rotate(-45)"/>' +
      '<path class="d" d="M15.5 46.2 17.8 48.5M13.6 48.1 15.9 50.4" stroke-width="1" stroke="currentColor"/>' +
      '<circle class="t" cx="11" cy="53" r="2.7"/>' +
      '<path class="t" fill="none" stroke-width="1.6" stroke-linecap="round" d="M10 55.5C9 59 6.5 59.5 4.5 62M12 55.8C12.3 59.2 10.5 60.8 10 63.5"/>',
  ),
  skill1: svg(
    '<path class="t" opacity=".45" d="M1 48.5 28.2 24.9V35.3L52.8 29.7 23.3 48.9V38.5Z"/>' +
      '<path class="t" fill="none" stroke-width="2.6" stroke-linecap="round" d="M4 57 21 51M12 62 29 56M4 37 13 34"/>' +
      '<path d="M8 46 36.2 22.4V32.8L60.8 27.2 31.3 46.4V36Z"/>' +
      '<path class="d" d="M31.3 36V46.4L60.8 27.2 36.2 32.8Z"/>' +
      '<path d="M57 9 58.3 13.7 63 15 58.3 16.3 57 21 55.7 16.3 51 15 55.7 13.7Z"/>',
  ),
  skill2: svg(
    '<path class="t" d="M9 21.5C4.5 21.5 3.5 14.5 8.5 13.3 8.5 7.5 15.5 4.8 19.6 8.2 22 3 31 2 34 7.2 38 4.2 46.2 5.4 47 11.4 52.2 10.4 57.4 13.6 56.4 18.4 56 21 53.6 21.8 51 21.5Z"/>' +
      '<path class="d" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" d="M13 17C13 13.5 17 12.5 18.5 15M26 14C27 9.5 33 9.5 33.5 13.5M41 15.5C42.5 12.5 47 13.5 46.5 16.5"/>' +
      '<path d="M36.5 18 29.5 27.5H33.5L30.5 34.5 39 23.5H35L38.8 18Z"/>' +
      '<path d="M32 26.5 33.5 32.5 40 34 33.5 35.5 32 41.5 30.5 35.5 24 34 30.5 32.5Z"/>' +
      '<path d="M32 33.5 34.7 38V49.5H29.3V38Z"/>' +
      '<path class="d" d="M32 33.5 34.7 38V49.5H32Z"/>' +
      '<rect class="t" x="23.5" y="49" width="17" height="4.2" rx="2.1"/>' +
      '<circle class="t" cx="32" cy="51.1" r="2.8"/>' +
      '<rect x="30.1" y="53.2" width="3.8" height="6.4" rx=".8"/>' +
      '<circle class="t" cx="32" cy="61" r="2.4"/>' +
      '<path class="t" fill="none" stroke-width="1.8" stroke-linecap="round" d="M20 30.5 24.5 32.5M44 30.5 39.5 32.5M22.5 41 26.5 38.5M41.5 41 37.5 38.5"/>',
  ),
  dodge: svg(
    '<path d="M11 46C6 27 22 9 42 11.5 52 12.8 58.5 20 57 28.5 53.5 22 46 18.5 37 20 24 22.5 17 33 21 48Z"/>' +
      '<path class="d" d="M57 28.5C53.5 22 46 18.5 37 20 24 22.5 17 33 21 48L16 47.2C13 33 22 22.5 35 20.2 45 18.5 53 22 57 28.5Z"/>' +
      '<path class="t" d="M25 51C23 39 31 29.5 42.5 29.5 48.5 29.5 52.5 33 52 38 49 34.5 45 33.2 40.5 34 33 35.5 28.5 42 30.5 52Z"/>' +
      '<path class="t" fill="none" stroke-width="2.4" stroke-linecap="round" opacity=".85" d="M5 54 14 50.5M9 61 21 56M33 59 45 55.5"/>' +
      '<path class="t" d="M50 6C55 4.5 59.5 6 61 9.5 56.5 8.5 53 9 50 11.5 49 9.5 49.2 7.5 50 6Z"/>',
  ),
};
