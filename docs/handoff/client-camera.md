# 交接：戰鬥鏡頭構圖與浮字安全區（客戶端 #1）

> 接手者先讀本檔，再讀 `docs/tech/camera.md`（調整理由與數值）、`docs/tech/client-loop.md`。

## 目標

1. 戰鬥鏡頭構圖（類 Lost Ark ARPG）：俯角約 52°，拉近到修士約佔桌機畫面高 9–11%、手機略大；
   依移動/瞄準方向小幅前視（平滑）；保留飛行拉遠；附近有敵人時輕微拉近、脫戰後緩慢回復；桌機滑鼠滾輪縮放（有上下限，不存檔）。
   `shake()` 合約不變。
2. 浮字（傷害數字、標籤、標題）夾在視窗安全區內（`env(safe-area-inset-*)`），不改世界錨點。

## 負責檔案

- `apps/client/src/game/camera.ts`、`apps/client/src/game/game.ts`（鏡頭提示、視窗尺寸、滾輪）
- `apps/client/src/input/mouse.ts`、`input/input.ts`、`input/device.ts`（滾輪 → `InputFrame.zoom`）
- `apps/client/src/ui/damage-numbers.ts`、新 `apps/client/src/ui/safe-area.ts`
- `docs/tech/camera.md`（新）、本檔

**不可編輯**：`render/**`、`ui/*.css`、`net/**`、`packages/shared/src/combat/**`。

## 已完成

- `game/camera.ts`：`framingFor(w, h)`（以修士佔螢幕短邊比例算距離，桌機 9.7%、手機 11.8%，直式保底 9 m 寬）、
  **固定視角（2.5D）**：俯角恆 52°、yaw 恆 0，飛行/交戰/滾輪只改距離（合併倍率 0.8–1.25，飛行上限 1.35）；
  飛行拉遠 ×1.35、前瞻（移動 + 瞄準，地面上限 2.2 m，平面位移）、交戰拉近 ×0.92（維持 1.5 s 後慢慢拉回）、
  `zoomBy`（0.8–1.25，不存檔）、`setViewport(w, h)`、`zoom`、`pitch`。`shake()` 不變。
- 滾輪：`input/mouse.ts` → `DeviceSample.zoom` → `InputFrame.zoom`（加總）→ `camera.zoomBy`；Ctrl+滾輪不處理。
- `game/combat-input.ts`：`aimLookAhead(aim, aspect, yaw)`（滑鼠用螢幕方向，不會自我回饋）。
- `game/game.ts`：交戰判定（10 m 內有活著的敵人）、`setViewport`、前瞻/滾輪提示；開發掛勾加 `project(x, y, z)`、`cameraZoom`。
- 浮字安全區：`ui/safe-area.ts`（`env(safe-area-inset-*)` 探針 + `clampIntoView`）、`ui/damage-numbers.ts` 夾取（錨點在畫面內才夾）。
- 測試：`camera.test.ts`（構圖比例、直式寬度、各狀態俯角/yaw 不變（含震動）、合併倍率上下限、交戰拉近/拉回、滾輪上下限、飛行拉遠、前瞻上限、震動衰減）、
  `combat-input.test.ts`（`aimLookAhead`）、`input/mouse.test.ts`（`wheelSteps`）、`ui/safe-area.test.ts`。
- 文件：`docs/tech/camera.md`（新，含實測表）、`docs/tech/client-loop.md`。
- 截圖：`screenshots/ce-cam-{desktop,landscape,portrait}-{explore,combat,edge-float}.png`、`ce-cam-desktop-wheel-out.png`。

## 下一步

- 技術美術的 `render/lab` `cam=game`/`cam=flight` 預設（50°/20 m、55°/27 m）與 `ink-rendering.md` 構圖說明要跟著改成固定 52°、地面約 16.6 m、飛行 ×1.35（俯角不變）（不是我的檔案，已在報告提出）。
- 視需要依監製回饋微調 `RIG.bodyFraction*`、`combatZoom`、`aimAheadGround`。

## 注意事項

- 驗證用 5202 埠 + `?backend=webgl2`；凍結版 Vite（`hmr: false`）改檔後要重啟。
- 無頭 Chromium 約 4 fps，鏡頭每幀 dt 上限 0.1 s，所以截圖裡彈簧看起來比實機慢；量測要等夠久。
- 截圖腳本在 scratchpad（`camera-shots.mjs desktop|landscape|portrait`），用 `__xianmi.project()` 量修士投影高度。
