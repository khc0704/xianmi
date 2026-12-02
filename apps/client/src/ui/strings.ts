// Player-facing strings for ui/, input/ and game/. Owner: gameplay engineer.
// Placeholder until the i18n layer exists: every entry carries zh-Hant + en so it can be moved over
// mechanically. Do not hard-code player-facing text anywhere else.

export type Lang = 'zh-Hant' | 'en';

export const STRINGS = {
  rotateHint: { 'zh-Hant': '橫向遊玩體驗更佳', en: 'Rotate for the best experience' },
  flightButton: { 'zh-Hant': '御劍', en: 'Fly' },
  joystick: { 'zh-Hant': '移動', en: 'Move' },
  // Combat buttons (the seal glyphs are shown in zh-Hant in every language, like a logo; the
  // `en` text is used for aria-labels and tooltips).
  attackButton: { 'zh-Hant': '斬', en: 'Attack' },
  skill1Button: { 'zh-Hant': '驚雷步', en: 'Thunder Step' },
  skill2Button: { 'zh-Hant': '天雷引', en: 'Heaven’s Call' },
  dodgeButton: { 'zh-Hant': '閃避', en: 'Dodge' },
  // HUD
  hpLabel: { 'zh-Hant': '氣血', en: 'HP' },
  poiseLabel: { 'zh-Hant': '破防', en: 'Poise' },
  defeated: { 'zh-Hant': '力竭', en: 'Defeated' },
  reviving: { 'zh-Hant': '調息中…', en: 'Recovering…' },
  waveIncoming: { 'zh-Hant': '墨妖來襲', en: 'Inklings approach' },
  muted: { 'zh-Hant': '已靜音', en: 'Muted' },
  unmuted: { 'zh-Hant': '聲音開啟', en: 'Sound on' },
  // Floating combat text
  thunderBurst: { 'zh-Hant': '雷爆', en: 'Thunderburst' },
  poiseBreak: { 'zh-Hant': '破防', en: 'Break' },
  evade: { 'zh-Hant': '閃', en: 'Evade' },
  stun: { 'zh-Hant': '麻痺', en: 'Stunned' },
} as const satisfies Record<string, Record<Lang, string>>;

export type StringKey = keyof typeof STRINGS;

/** `?lang=zh-Hant|en` overrides; otherwise Chinese browsers get zh-Hant and everyone else en. */
function detectLang(): Lang {
  try {
    const q = new URLSearchParams(location.search).get('lang');
    if (q === 'en' || q === 'zh-Hant') return q;
    const langs = navigator.languages?.length ? navigator.languages : [navigator.language];
    return langs.some((l) => /^zh\b/i.test(l ?? '')) ? 'zh-Hant' : 'en';
  } catch {
    return 'zh-Hant';
  }
}

export const LANG: Lang = detectLang();

/** Text for the current language. */
export function t(key: StringKey): string {
  return STRINGS[key][LANG];
}

/** "zh / en" label for aria-label / title attributes. */
export function bilingual(key: StringKey): string {
  return `${STRINGS[key]['zh-Hant']} / ${STRINGS[key].en}`;
}
