# 交接：戰鬥鏡頭構圖與浮字安全區（客戶端 #1）

> 接手者先讀本檔，再讀 `docs/tech/camera.md`（調整理由與數值）、`docs/tech/client-loop.md`。

## 目標

1. 戰鬥鏡頭構圖（2.5D：3D 渲染 + 2D 平面玩法，固定斜俯視）：俯角恆 40°、yaw 恆 0；修士約佔桌機畫面高 12–14%、手機略大；
   玩家略低於中心（前方空間多）；北方 8–10 m 的敵人要在畫面內；FOV 35–40°（不用廣角）；依移動/瞄準方向小幅平面前視；
   飛行、交戰、滾輪只改距離（合併 0.8–1.25 倍，飛行上限 1.35 倍）。`shake()` 合約不變。
2. 浮字（傷害數字、標籤、標題）夾在視窗安全區內（`env(safe-area-inset-*)`），不改世界錨點。

## 負責檔案

- `apps/client/src/game/camera.ts`、`apps/client/src/game/game.ts`（鏡頭提示、視窗尺寸、滾輪）
- `apps/client/src/input/mouse.ts`、`input/input.ts`、`input/device.ts`（滾輪 → `InputFrame.zoom`）
- `apps/client/src/ui/damage-numbers.ts`、新 `apps/client/src/ui/safe-area.ts`
- `docs/tech/camera.md`（新）、本檔

**不可編輯**：`render/**`、`ui/*.css`、`net/**`、`packages/shared/src/combat/**`。

## 已完成（2026-12-02）

- `game/camera.ts`：
  - 固定視角：俯角恆 40°、yaw 恆 0，提供 `pitch`/`yaw` 唯讀；不再有飛行俯角混合。
  - `framingFor(w, h)`：FOV 38°（直式 +2° ≤ 40°），以修士佔螢幕短邊比例算距離（桌機 13%、手機 13.5%），直式保底 9 m 寬。
  - 玩家略低於中心：看向點往北平移，胸口落在 NDC y = −0.20（畫面高 60%）。
  - 距離倍率 = 飛行 ×1.35 · 交戰 ×0.95 · 滾輪（0.8–1.25），合併後夾 0.8–1.25（飛行上限 1.35）。
  - 前瞻（移動 + 瞄準，地面上限 2.2 m，平面位移）；交戰拉近維持 1.5 s 後慢慢拉回；`zoomBy`、`setViewport(w, h)`、`zoom`。
- 滾輪：`input/mouse.ts` → `DeviceSample.zoom` → `InputFrame.zoom`（加總）→ `camera.zoomBy`；Ctrl+滾輪不處理。
- `game/combat-input.ts`：`aimLookAhead(aim, aspect, yaw)`（滑鼠用螢幕方向，不會自我回饋）。
- `game/game.ts`：交戰判定（10 m 內有活著的敵人）、`setViewport`、前瞻/滾輪提示；開發掛勾加 `project(x, y, z)`、`cameraZoom`、`cameraLookAt`。
- 浮字安全區：`ui/safe-area.ts`（`env(safe-area-inset-*)` 探針 + `clampIntoView`）、`ui/damage-numbers.ts` 夾取（錨點在畫面內才夾）。
- 測試：`camera.test.ts`（構圖比例 12–14%、FOV 35–40°、直式寬度、各狀態俯角/yaw 不變（含震動、直式）、玩家胸口 NDC −0.20、
  北方 10 m 墨妖血條 / 8 m 石魈血條 / 10 m 石魈腳在畫面內（桌機/手機橫直、含交戰）、合併倍率上下限、交戰拉近/拉回、滾輪上下限、飛行拉遠、前瞻上限、震動衰減）、
  `combat-input.test.ts`（`aimLookAhead`）、`input/mouse.test.ts`（`wheelSteps`）、`ui/safe-area.test.ts`。
- 文件：`docs/tech/camera.md`（理由、公式、實測表）、`docs/tech/client-loop.md`。
- 截圖：`screenshots/ce-cam-{desktop,landscape,portrait}-{explore,combat,edge-float}.png`、`ce-cam-desktop-wheel-out.png`、`ce-cam-desktop-flight.png`。

## 下一步

- 技術美術：`render/lab` 的 `cam=game`/`cam=flight` 預設（50°/20 m、55°/27 m）與 `ink-rendering.md`「俯角 50°、頂端在水平線下 30°」要改成
  固定 40°、地面約 16.3 m、飛行 ×1.35（俯角不變）、FOV 38°，頂端在水平線下約 21°（不是我的檔案，已在報告提出）。
  40° 下更多遠景會入鏡（平台中央頂端約看到前方 19 m；靠近邊緣才看到雲海），霧與遠景的距離可能要重調。
- 視需要依監製回饋微調 `RIG.bodyFraction*`、`playerDrop`、`combatZoom`、`aimAheadGround`；改了要重跑 `camera.test.ts`（北方敵人可見性是硬限制）。

## 注意事項

- 驗證用 5202 埠 + `?backend=webgl2`；凍結版 Vite（`hmr: false`）改檔後要重啟。
- 無頭 Chromium 約 4 fps，鏡頭每幀 dt 上限 0.1 s，所以截圖裡彈簧看起來比實機慢；量測要等夠久。
- 截圖腳本在 scratchpad（`camera-shots.mjs desktop|landscape|portrait`），用 `__xianmi.project()` 量修士投影高度。
