# 交接：角色卡通渲染（技術美術 #5）

> 接手者先讀本檔，再讀 `docs/tech/toon.md`（概念、參數、成本）與 `docs/art-direction.md` §角色（D-057）。
> 最後更新：2026-12-03（檢查點 1）。

## 目標

D-057：所有角色改二次元卡通渲染（原神、鳴潮風），場景維持寫實 PBR。卡通角色要好看，而且站在寫實場景裡不突兀。
與角色美術 #6 共用 `lead-anime.glb` 合約（見 toon.md §素材合約）。

## 擁有的檔案

- `apps/client/src/render/toon-material.ts`（材質、光照模型、外描邊、ACES 補償、參數）
- `apps/client/src/render/toon-assets.ts`（glTF → 卡通幾何、貼圖槽、臉部橢球法線、描邊法線）
- `apps/client/src/render/toon-tone.ts`、`toon-tone.test.ts`（ACES 正反算，CPU 版與測試）
- `apps/client/src/render/toon-lookdev.ts`（只給 lookdev：靜態 VRM / glTF 樣本）
- `apps/client/src/render/character-skinned-assets.ts`（`?hero=` 選擇、卡通分支）、`character-skinned.ts`（掛描邊網格）、`character-model.ts`、`character-lod.ts`
- `apps/client/src/render/debug/lookdev.*`
- `docs/tech/toon.md`、本檔

## 已完成

- 檢查點 1：`?hero=anime` 載入 `assets/characters/lead-anime.glb` 並用卡通材質；`?hero=<名稱>&toon=1` 用卡通材質顯示任何英雄（例：`?hero=lead&toon=1`）。不帶參數的預設程序化修士與 `?hero=lead` 不變。
- 卡通材質第一版：兩階色階 + 柔和交界、陰影色調（每頂點 `shade`）、平坦天光、環境陰影（排除自陰影）、邊緣光、頭髮光環、金屬高光、外擴背面描邊、ACES 補償。
- 用 lead.glb 改名做的合約測試檔（`toon_*` 材質名、`_XM_OUTLINE`、`COLOR_0`）驗證過讀取流程；測試檔只放在 scratchpad，沒有留在 repo。

## 進行中

- 外觀調整（VRoid CC0 樣本做臉與頭髮的 lookdev）。

## 下一步

- 調臉部光、頭髮光環、描邊粗細；截圖給總監。
- 量 draw call 與幀時間成本。

## 注意事項

- 截圖一律 `?backend=webgl2`；SwiftShader 很慢，`scripts/screenshot.mjs` 的 30 秒截圖逾時常常不夠，我用 scratchpad 的 `ta5/tools/shot.mjs`（逾時 240 秒）。
- `freeze=1` 時，英雄載入後 lookdev 會先跑 `t` 秒（預設 1.5）的動作，否則會停在 T-pose。
- 輪廓網格要設 `userData.castShadow = false`，否則 `contact-shadows.ts` 會把它打開投影。
