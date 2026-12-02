# 交接：戰鬥特效（技術美術 #3，M1）

> 最後更新：發光風格（D-020）完成、實驗台完成、逐一截圖調整過一輪。接手者先讀本檔，再讀 `docs/tech/vfx.md`。

## 目標

實作 `apps/client/src/render/vfx.ts` 的 `createVfx(scene, quality): Vfx`：消費 `CombatEvent`，以**發光、可 bloom** 的 POE / Lost Ark 特效語言（白熱核心、元素色外光、火花、光屑、餘燼）表現所有戰鬥事件。全部池化、遵守 `quality.particleBudget`、TSL 材質（WebGPU / WebGL2 同一份程式）。

**水墨方向已取消（D-020）。** 劍光拖尾不歸本任務（技術美術 #2，角色內）。

## 已完成

- 系統：`vfx-pool.ts`（環形實例池、只上傳寫過的範圍）、`vfx-system.ts`（事件分派、延遲觸發、跟隨實體、驚雷步軌跡、打斷推斷、預算）、`vfx-recipes.ts`（各效果組成）。
- 著色（發光風格）：`vfx-sprites.ts`（物質＋發光粒子）、`vfx-strokes.ts`（閃電 / 裂紋 / 焦痕 / 光痕）、`vfx-ground.ts`（貼花，含法陣符文）、`vfx-telegraph.ts`（朱紅預警）、`vfx-style.ts`（色表、`createVfxMaterial`、`setOverAdd`）。
- bloom：發光經 `applyGlowMRT` 寫進 `emissive` MRT（#1 的 `post.ts` 只對它做 bloom）。依賴細節見 `docs/tech/vfx.md` §5。
- 實驗台：`lab/vfx.html` + `render/lab/vfx-lab.ts`，`fx` / `t` 定格參數、`stress` 混戰、`vfx=0` 基準（`docs/tech/vfx.md` §9）。
- 修正：著色器 NaN（`pow` 負底、`smoothstep` 相等邊界）曾讓 medium/high 的遊戲畫面整片白；已修，遊戲 `index.html` 載入無錯誤。地面四邊形改雙面（原本被背面剔除，看不到）。
- 截圖（`screenshots/ta3-*.png`，gitignored）：每個效果一張，見最終回報。另在遊戲出生點的淺色石廣場（`at=0,0`）檢查過預警與法陣的可讀性（法陣加了較寬的深色襯底）。

## 進行中

- 無。

## 下一步（建議）

1. 真機（WebGPU）檢查一次亮度與 bloom；容器內只能驗 WebGL2。
2. 天雷引落下瞬間（約 0.1 s）的大白環仍偏亮，可再降 `heavenStrike` 的 Burst / Ring 強度。
3. 若模擬層新增 `castInterrupted` 事件，刪掉 `vfx-system.ts` 的打斷推斷（`interrupt`）。
4. 雷印目前由特效層畫；技術美術 #2 的角色也有雷印軌道（`character-rig.ts`），兩者同時出現時需協調只留一個。

## 注意事項（坑）

- `facing` 慣例：方向向量 = (sin facing, cos facing)，facing 0 = +Z。
- 場景粒子（落花）佔 `particleBudget` 約 30 %，特效最多用 70 %。
- **著色器 NaN 會讓整個畫面變白**（bloom 擴散）。不要 `pow(可能為負, y)`、不要 `smoothstep` 兩邊界可能相等。
- 發光太強會把元素色沖成白：外光為主、核心只在最內側、底下加深色襯底（`docs/tech/vfx.md` §5）。全域增益 `EMISSION_GAIN` 在 `vfx-style.ts`。
- 施法被打斷沒有專屬事件：以 `hit.knockback > 0`、`stun`、`poiseBreak`、`death`（目標＝施法者）推斷。
- 其他成員常改 `render/` 檔案，Vite 會整頁重載；實驗台截圖偶爾拍到重載中的空白頁，重拍即可。
- 世界場景（`buildScenery`）由 #1 持續修改；實驗台失敗時會退回 `scene=plain`。

## 擁有的檔案

- `apps/client/src/render/vfx.ts`、`apps/client/src/render/vfx-*.ts`
- `apps/client/lab/vfx.html`、`apps/client/src/render/lab/vfx-lab.ts`
- `docs/tech/vfx.md`、`docs/handoff/ta-vfx.md`
