# 交接：戰鬥操作、整合、卡肉、傷害數字、HUD（客戶端 #1，M1）

> 接手者先讀本檔，再讀 `docs/combat.md`（§5 卡肉表）、`docs/decisions.md`（D-013、D-015），
> 以及 `docs/tech/hit-feel.md`、`docs/tech/input.md`、`docs/tech/client-loop.md`。

## 目標

把共用戰鬥模擬（`@xianmi/shared` 的 `stepCombat`）接進客戶端：戰鬥輸入（滑鼠/鍵盤/手把/觸控）、
固定 30 Hz tick 推進、所有實體內插、事件 → 卡肉/特效/音效/傷害數字、HUD；測試用競技場波次。

## 負責檔案

- 邏輯：`apps/client/src/game/**`、`apps/client/src/input/*.ts`、`apps/client/src/ui/*.ts`（不含 `icons.ts` 圖示內容）、`apps/client/src/platform/**`
- `apps/client/src/main.ts`（僅最小改動：把 `quality` 傳給 `Game`）
- `scripts/touch-check.mjs`
- `docs/handoff/client-combat.md`、`docs/tech/{movement,input,hit-feel,client-loop}.md`

**不可編輯**：
- `packages/shared/src/combat/**`（戰鬥 #1）、`apps/client/src/render/**`（技術美術）、`apps/client/src/audio/**`（客戶端 #2；只呼叫 `createSfx()` 合約）。
- 視覺層（UI 視覺設計師）：`ui/*.css`、`ui/theme.css`、`input/touch.css`、`ui/art/**`、`ui/icons.ts` 的圖示、`ui/lab/**`、`docs/tech/ui.md`。
- `apps/client/src/net/**`（後端，M2 網路層）：**尚未接入**，等總監指示。

## 已完成

- 輸入：`input/mouse.ts`（滑鼠瞄準 + 左鍵攻擊）、鍵盤 Q/E/Space、手把 X/A/B/RB/Y + 右搖桿瞄準、
  觸控四顆按鈕（冷卻掃描，`ui/cooldown-tracker.ts` 由剩餘秒數推算總長）、`input/hold-repeat.ts`（按住連擊）。
- 純邏輯：`game/hitfeel.ts`、`game/entity-history.ts`、`game/arena.ts`（只生在 `isLand`）、`game/combat-input.ts`、`game/combat-text.ts`。
- 表現：`game/entities.ts`、`ui/damage-numbers.ts`、`ui/combat-hud.ts`、`ui/screen-flash.ts`、`ui/strings.ts`。
- `game/game.ts`：戰鬥世界（`walkable: PLATEAU_WALKABLE`）、波次、事件分派（卡肉/特效/音效/傷害數字）、
  復活、HUD（含「雷勁」能量線 = 天雷引冷卻恢復進度）、`game/dev-hook.ts`（`window.__xianmi`，含假事件 `fake(kind, target?)`）。
- 音效只呼叫合約：第一個手勢 `unlock()`、每 tick `onEvents`（ctx 含 `self: playerId`、`listener.yaw`）、
  `start()` 時 `startAmbience?.()`、`dispose()` 時 `stopAmbience?.()`、M 鍵 `setMuted` 並存 localStorage。
- 單元測試：hitfeel、combat-input、hold-repeat、arena、entity-history、combat-text、cooldown-tracker（全綠）。
- `scripts/touch-check.mjs` 第 3 節：戰鬥鍵可見/不重疊、點擊各 +1（經 `__xianmi.pressed`）、冷卻掃描、按住連擊、搖桿 + 攻擊同時、飛行時戰鬥鍵停用。
- 第一版 D-020 改色（已被監製否決，視覺改由 UI 視覺設計師負責；結構與類別名保留）。

## 進行中

- 無。M1 戰鬥整合已在真遊戲頁驗證（2026-12-02）：桌機/手機截圖、`scripts/touch-check.mjs` 36 項全過、
  桌機輸入檢查（左鍵攻擊 + 滑鼠瞄準、Q/E/Space、M 靜音）、HUD/傷害數字錨點與網格位置一致。

## 下一步

1. 等 UI 視覺設計師改完後，用 `scripts/touch-check.mjs` 重跑功能檢查（只驗邏輯，不評視覺）。
2. 總監指示後接入 `src/net/**`（M2）。

## URL 參數（開發用）

- `?seed=<n>` 戰鬥世界種子；`?arena=0` 關閉波次（移動/觸控檢查用）；`?lang=zh-Hant|en`。

## DOM 合約（給 UI 視覺設計師；改 class 名請同步通知）

- 戰鬥 HUD 根 `.xm-chud`：
  - 玩家面板 `.xm-player.xm-panel.has-clouds`（低血 `.is-low`）＞ `.xm-player-label.xm-title`（帶 `lang`）、
    `.xm-bar-frame.xm-bar-player > .xm-bar > .xm-bar-chip + .xm-bar-fill + .xm-bar-seg`、`.xm-player-nums`、
    `svg.xm-energy`（`polyline.xm-energy-track` + `polyline.xm-energy-fill`，`pathLength=100`，以 `stroke-dasharray` 填充；滿時 `.is-full`）。
  - 怪物血條 `.xm-ebars > .xm-ebar.xm-ebar-{inkling|stoneGolem}`（消失中 `.is-dying`）＞ `.xm-bar-frame.xm-bar-enemy`、
    `.xm-poise > .xm-poise-fill`（破防 `.is-broken`）、`.xm-pips > span`（點亮 `.is-lit`）。
  - 橫幅 `.xm-banner.is-{wave|defeat}`（顯示 `.is-visible`）＞ `.xm-banner-text.xm-title`；提示 `.xm-toast.xm-panel`（`.is-visible`）。
  - 填充/殘影都用 `transform: scaleX()`，CSS 不可覆寫 `transform`。
- 傷害數字 `.xm-floats > .xm-float.xm-float-{normal|heavy|crit|thunder|burst|hurt|break|evade|stun}` ＞ 選用 `.xm-float-caption` + `.xm-float-text`；位置與透明度由 JS 每幀寫入 `transform`/`opacity`。
- 觸控 `.xm-touch`：搖桿 `.xm-stick(.is-active) > .xm-stick-base + .xm-stick-knob`；
  按鈕 `.xm-actions(.is-combat-disabled) > .xm-act.xm-act-{attack|skill1|skill2|dodge}(.is-pressed .is-cooling .is-ready)`
  ＞ `.xm-rim`、`.xm-face > svg.xm-icon`、`.xm-cd`（CSS 變數 `--cd` 0..1）、`.xm-cd-text`；
  御劍 `.xm-flight(.is-pressed .is-airborne) > .xm-seal`。按鈕位置 `--dx/--dy` 與碰撞框 `::before` 由 CSS 決定，touch-check 會檢查不重疊。
- 全螢幕閃光 `ui/screen-flash.ts`：顏色/強度來自 `game/hitfeel.ts` 的調整表（邏輯），不是 CSS。

## 注意事項

- 音效改由客戶端 #2 負責：只呼叫 `createSfx()`（`unlock` / `onEvents` / `setMuted` / `muted`），M 鍵切換靜音。
- 卡肉只影響表現（D-013）：模擬時間永不暫停；每個實體有自己的視覺時鐘，落後後平滑追上。
- 開發伺服器用 5202 埠並加 `--bypass-lock`；截圖一律 `?backend=webgl2`。
  其他人存檔會觸發 HMR 重新整理，長時間檢查可另用 `hmr: false, watch: null` 的設定檔啟動（改自己的檔後要重啟）。
- 無頭 Chromium 只有 2–7 fps，觸控事件按幀送達，`pointerup` 可能晚 1 秒：觸控檢查的「剛好 +1」用合成 PointerEvent，真觸控只驗 ≥ 1。
- 閒置玩家按攻擊時自動鎖定錐形（±60°、9 m）常找不到敵人；滑鼠瞄準就會打中（模擬行為，已在 M1 報告中提給總監轉戰鬥工程師）。
- 傷害數字錨在命中當下的世界位置（不跟著實體走）；玩家被擊退後數字會留在原地，屬預期行為。
- 墨妖會疊在玩家身上（模擬沒有玩家/敵人互相推開），已在 M1 報告中提給總監。
- 不可執行任何改變 git 狀態的指令。
