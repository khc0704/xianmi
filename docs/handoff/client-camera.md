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

- （進行中）

## 下一步

1. camera.ts 重寫構圖參數與 API（`setViewport`、`zoomBy`、提示 `aimX/aimZ/combat01`）。
2. 滾輪輸入；game.ts 傳入提示。
3. 浮字安全區夾取。
4. 截圖驗證（桌機、手機橫/直），量測修士佔畫面比例；測試、typecheck。

## 注意事項

- 驗證用 5202 埠 + `?backend=webgl2`；凍結版 Vite（`hmr: false`）改檔後要重啟。
