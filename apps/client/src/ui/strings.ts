export type Lang = 'zh-Hant' | 'en';

export const STRINGS = {
  rotateHint: { 'zh-Hant': '橫向遊玩體驗更佳', en: 'Rotate for the best experience' },
  flightButton: { 'zh-Hant': '御劍', en: 'Fly' },
  joystick: { 'zh-Hant': '移動', en: 'Move' },
  attackButton: { 'zh-Hant': '斬', en: 'Attack' },
  skill1Button: { 'zh-Hant': '驚雷步', en: 'Thunder Step' },
  skill2Button: { 'zh-Hant': '天雷引', en: 'Heaven’s Call' },
  dodgeButton: { 'zh-Hant': '閃避', en: 'Dodge' },
  hpLabel: { 'zh-Hant': '氣血', en: 'HP' },
  energyLabel: { 'zh-Hant': '雷勁', en: 'Thunder charge' },
  wandererName: { 'zh-Hant': '散修', en: 'Wanderer' },
  poiseLabel: { 'zh-Hant': '破防', en: 'Poise' },
  defeated: { 'zh-Hant': '力竭', en: 'Defeated' },
  reviving: { 'zh-Hant': '調息中…', en: 'Recovering…' },
  waveIncoming: { 'zh-Hant': '墨妖來襲', en: 'Inklings approach' },
  muted: { 'zh-Hant': '已靜音', en: 'Muted' },
  unmuted: { 'zh-Hant': '聲音開啟', en: 'Sound on' },
  thunderBurst: { 'zh-Hant': '雷爆', en: 'Thunderburst' },
  poiseBreak: { 'zh-Hant': '破防', en: 'Break' },
  evade: { 'zh-Hant': '閃', en: 'Evade' },
  stun: { 'zh-Hant': '麻痺', en: 'Stunned' },
  autoplayButton: { 'zh-Hant': '掛機', en: 'Auto' },
  autoplayOn: { 'zh-Hant': '掛機中', en: 'Auto-battle' },
  autoplayHintKeys: { 'zh-Hant': '按 T 或移動即可接管', en: 'Press T or move to take over' },
  autoplayHintTouch: { 'zh-Hant': '移動或出招即可接管', en: 'Move or attack to take over' },
  autoplayOff: { 'zh-Hant': '掛機結束', en: 'Auto-battle off' },
  netConnecting: { 'zh-Hant': '連線中…', en: 'Connecting…' },
  netReconnecting: { 'zh-Hant': '重新連線中…', en: 'Reconnecting…' },
  netOnline: { 'zh-Hant': '已連線', en: 'Connected' },
  netOffline: { 'zh-Hant': '無法連線，改為單機', en: 'Offline: playing solo' },
} as const satisfies Record<string, Record<Lang, string>>;

export type StringKey = keyof typeof STRINGS;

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

export function t(key: StringKey): string {
  return STRINGS[key][LANG];
}

export function bilingual(key: StringKey): string {
  return `${STRINGS[key]['zh-Hant']} / ${STRINGS[key].en}`;
}
