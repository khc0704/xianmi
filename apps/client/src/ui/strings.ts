// Player-facing strings for ui/ and input/. Owner: gameplay engineer.
// Placeholder until the i18n layer exists: every entry carries zh-Hant + en so it can be moved over
// mechanically. Do not hard-code player-facing text anywhere else.

export const STRINGS = {
  rotateHint: { 'zh-Hant': '橫向遊玩體驗更佳', en: 'Rotate for the best experience' },
  flightButton: { 'zh-Hant': '御劍', en: 'Fly' },
  joystick: { 'zh-Hant': '移動', en: 'Move' },
} as const;
