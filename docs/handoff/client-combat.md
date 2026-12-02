# 交接：戰鬥操作、整合、卡肉、傷害數字、HUD（客戶端 #1，M1）

> 接手者先讀本檔，再讀 `docs/combat.md`（§5 卡肉表）、`docs/decisions.md`（D-013、D-015），
> 以及 `docs/tech/hit-feel.md`、`docs/tech/input.md`、`docs/tech/client-loop.md`（撰寫中）。

## 目標

把共用戰鬥模擬（`@xianmi/shared` 的 `stepCombat`）接進客戶端：戰鬥輸入（滑鼠/鍵盤/手把/觸控）、
固定 30 Hz tick 推進、所有實體內插、事件 → 卡肉/特效/音效/傷害數字、HUD；測試用競技場波次。

## 負責檔案

- `apps/client/src/game/**`、`apps/client/src/input/**`、`apps/client/src/ui/**`、`apps/client/src/platform/**`
- `apps/client/src/main.ts`（僅最小改動：把 `quality` 傳給 `Game`）
- `scripts/touch-check.mjs`
- `docs/handoff/client-combat.md`、`docs/tech/{movement,input,hit-feel,client-loop}.md`

**不可編輯**：`packages/shared/src/combat/**`（戰鬥 #1）、`apps/client/src/render/**`（技術美術）、
`apps/client/src/audio/**`（客戶端 #2；只呼叫 `createSfx()` 合約）。

## 已完成

- 輸入：`input/mouse.ts`（滑鼠瞄準 + 左鍵攻擊）、鍵盤 Q/E/Space、手把 X/A/B/RB/Y + 右搖桿瞄準、
  觸控四顆水墨按鈕（冷卻掃描）、`input/hold-repeat.ts`（按住連擊）。
- 純邏輯：`game/hitfeel.ts`（逐實體卡肉時鐘）、`game/entity-history.ts`（快照歷史取樣）、
  `game/arena.ts`（波次生成）、`game/combat-input.ts`（按鍵鎖存、瞄準換算）。
- 表現：`game/entities.ts`（實體外觀生命週期）、`ui/damage-numbers.ts`、`ui/combat-hud.ts`、
  `ui/screen-flash.ts`、`ui/strings.ts`（新字串）。

## 進行中

- 重寫 `game/game.ts`：接上戰鬥世界、事件分派、開發用假事件掛鉤 `window.__xianmi.fake`。

## 下一步

1. `game.ts` 整合 + `main.ts` 傳入 `quality`。
2. 單元測試：hitfeel、combat-input、hold-repeat、arena、entity-history。
3. 依新規則刪減 M0/M1 檔案註解，概念移到 `docs/tech/`。
4. typecheck / test / build；5202 埠截圖；擴充 `scripts/touch-check.mjs`。
5. 對真模擬重跑驗證，回報總監。

## 注意事項

- 音效改由客戶端 #2 負責：只呼叫 `createSfx()`（`unlock` / `onEvents` / `setMuted` / `muted`），M 鍵切換靜音。
- 卡肉只影響表現（D-013）：模擬時間永不暫停；每個實體有自己的視覺時鐘，落後後平滑追上。
- 開發伺服器用 5202 埠並加 `--bypass-lock`；截圖一律 `?backend=webgl2`。
- 不可執行任何改變 git 狀態的指令。
