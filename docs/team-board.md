# 團隊看板

> 總監維護。每個任務都有交接檔（`docs/handoff/`）；成員中斷時，接手者先讀交接檔。
>
> **2026-12-03：監製指示全專案暫停。** 恢復時先讀本表最後兩段與各交接檔；M2 仍待監製驗收，不開始 M3。

| 任務 | 區塊 | 里程碑 | 負責範圍 | 狀態 | 交接檔 |
|---|---|---|---|---|---|
| 水墨渲染、場景、佔位角色 | 技術美術 #1 | M0 | `render/` 中的 renderer、scenery 及其輔助檔 | 完成 | `handoff/ta-ink-rendering.md` |
| 地圖資料移至共用 | 技術美術 #1 | M1 | `packages/shared/src/zones/` | 完成 | — |
| 世界觀感重做（寫實光影、材質庫、場景） | 技術美術 #1 | M1 | `render/` 中除生物與特效以外的檔案、`packages/shared/src/zones/` | 第一版完成（寫實 PBR、CC0 貼圖、陰影、牌坊 / 亭 / 石燈 / 松桃、雲海石柱、地圖障礙 D-040）；下一步：瀑布、松樹冠與桃花重做、GLB LOD | `handoff/ta-world.md` |
| 所有生物：主角、怪物、戰鬥姿勢、劍光 | 技術美術 #2 | M1 | `render/enemies.ts`、`render/enemy-*.ts`、`render/characters.ts`、`render/character-*.ts` | 完成（PBR 生物三種、戰鬥姿勢、發光劍光、雷印；40 妖 + 1 石魈 83 draw calls） | `handoff/ta-creatures.md` |
| 戰鬥特效 | 技術美術 #3 | M1 | `render/vfx.ts` 與新增的 `render/vfx-*.ts` | 完成（發光特效全套、最多 5 draw calls、特效實驗室；實機確認預警與天雷引） | `handoff/ta-vfx.md` |
| 移動模擬、遊戲迴圈、鏡頭、輸入 | 客戶端 #1 | M0 | — | 完成 | — |
| 戰鬥操作、整合、卡肉、傷害數字、HUD（邏輯） | 客戶端 #1 | M1 | `game/`、`input/*.ts`、`ui/*.ts`、`platform/`、`main.ts` | 完成（觸控 36 項、桌機輸入、定位檢查通過） | `handoff/client-combat.md` |
| 戰鬥鏡頭構圖、飄字安全區 | 客戶端 #1 | M1 | `game/camera.ts`、`game/`、`ui/damage-numbers.ts` | 完成（固定 40°、角色佔畫面 13%、角度不變有測試） | `handoff/client-camera.md` |
| 合成音效 | 客戶端 #2 | M1 | `audio/` | 完成（待監製試聽：`lab/audio.html`） | `handoff/client-audio.md` |
| UI 視覺設計（字體、紋飾、HUD、技能圖示、觸控按鈕） | 客戶端 #3（UI 設計師） | M1 | `ui/*.css`、`ui/theme.css`、`ui/art/`、`ui/icons.ts` 圖示、`ui/lab/`、`input/touch.css` | 完成（HUD、技能圖示、觸控、橫幅、字體）；桌機技能列尚未接入 `input/input.ts` | `handoff/ui-design.md` |
| 劍 × 雷戰鬥模擬、怪物 AI | 戰鬥 #1 | M1 | `packages/shared/src/combat/` | 完成 | `handoff/combat-sim.md` |
| PvP 地基：延遲補償、陣營規則、控制遞減 | 戰鬥 #1 | M3 | `packages/shared/src/combat/` | 完成 | `handoff/combat-sim.md` |
| 挂機自動戰鬥 AI | 戰鬥 #1 | M2 | `packages/shared/src/combat/autoplay*.ts` | 完成（挂機 14 項測試、推擠、自動鎖定；shared 199 測試） | `handoff/combat-sim.md` |
| 權威伺服器、協議、客戶端網路層、壓力測試 | 後端 #1 | M2 | `apps/server/`、`packages/shared/src/protocol/`、`apps/client/src/net/` | 完成（單一分線 500 人，tick p99 約 10–13 ms） | `handoff/backend-realtime.md` |
| 伺服器權威戰鬥、刷怪、協議 v2、客戶端預測 | 後端 #1 | M2 | 同上 | 完成（389 測試通過；200 機器人戰鬥壓測 p99 約 15 ms） | `handoff/backend-realtime.md` |
| 伺服器端挂機開關 | 後端 #1 | M2 | 同上 | 完成（402 測試通過）；客戶端按鈕待接 | `handoff/backend-realtime.md` |
| 連線模式接入遊戲（`?server=`） | 客戶端 #1 | M2 | `game/`、`main.ts` | 完成（雙頁面連線 11 項檢查通過，單機不變） | `handoff/client-net.md` |
| 伺服器權威戰鬥、伺服器端刷怪、戰鬥協議 | 後端 #1（接手者） | M2 | 同上 + `scripts/load-test.mjs` | 進行中 | `handoff/backend-realtime.md` |

## 第二輪（2026-12-03 起）

| 任務 | 負責 | 里程碑 | 檔案 | 狀態 | 交接 |
|---|---|---|---|---|---|
| 主角改用 CC0 真人骨架與劍術動作（Quaternius UAL）+ 漢服配件 | 技術美術 #2 | M1 | `render/characters.ts`、`render/character-*.ts` | 完成 | `handoff/ta-creatures.md` |
| 重做松、竹、桃（插片葉叢）、瀑布、石材貼圖 | 技術美術 #1 | M1 | `render/**`（世界） | 完成 | `handoff/ta-world.md` |
| 挂機按鈕、連線按下即出招、連線狀態提示、字體預載 | 客戶端 #1 | M2 | `game/`、`ui/*.ts`、`input/` | 完成 | `handoff/client-net.md` |
| 二進位編碼、依距離降低更新頻率、壓測 | 後端 #1 | M2 | `apps/server/`、`protocol/`、`net/` | 完成（下行 ÷4.9） | `handoff/backend-realtime.md` |
| UI 字體子集化、挂機按鈕美術 | UI 設計師 | M1 | `ui/*.css`、`ui/art/`、`scripts/` 字體腳本 | 完成（字型 275→68 KiB） | `handoff/ui-design.md` |
| 出生點第一印象：廣場框景（樹、石燈、鼎）、鋪面變化、北側高台瀑布 | 技術美術 #1 | M1 | `render/**`（世界）、`zones/plateau.ts`（只新增障礙） | 完成（84→80 draws） | `handoff/ta-world.md` |
| 每次快照合併成單一封包（降 tick p99）、多人連線冒煙測試（M2 驗收） | 後端 #1 | M2 | `apps/server/`、`protocol/`、`net/`、`scripts/mp-smoke.mjs` | 完成（p99 26→15 ms；冒煙 9/9） | `handoff/backend-realtime.md` |
| 材質、光影、調色（look-dev）：水面、草地、AO、色調、地表材質 | 技術美術 #3 | M1 | `terrain.ts`、`grass.ts`、`surfaces.ts`、`post.ts`、`lighting.ts`、`sky.ts`、`atmosphere.ts`、`palette.ts`、`materials.ts` | 完成（67 draws / 31 萬面） | `handoff/ta-lookdev.md` |
| 程式建模角色：MakeHuman（CC0）身體 + 綁到 UAL 骨架流程（D-050） | 技術美術 #2 | M1 | `scripts/char-pipeline/`、`render/character-*.ts` | 完成（每位英雄 1 draw + 陰影、LOD1、30 人 1.2 ms，D-056）；寫實外觀由 D-057 取代 | `handoff/ta-creatures.md` |
| 掛機正字、觸控冷卻預測、衝刺位移預測、桌機技能列 | 客戶端 #1 | M2 | `game/`、`input/`、`ui/*.ts` | 完成 | `handoff/client-net.md` |
| 角色服裝、頭髮、配件（bpy 程式建模 + 布料模擬，D-050） | 技術美術 #4（角色服裝） | M1 | `scripts/char-pipeline/garments/`、`scripts/char-pipeline/hair/`、`public/assets/characters/`（新檔） | 完成（服裝 8k、頭髮 2k 面） | `handoff/char-garments.md` |
| 石材細修：鋪面降亮、碑座 / 鼎座倒角花崗岩、高台碎石 | 技術美術 #1 | M1 | `courtyard.ts`、`terrace.ts`、`scenery.ts` | 完成（draws 不變） | `handoff/ta-world.md` |

## 第三輪：二次元角色（D-057，2026-12-03 起）

| 任務 | 負責 | 里程碑 | 檔案 | 狀態 | 交接 |
|---|---|---|---|---|---|
| 角色卡通渲染：色階陰影、輪廓線、邊緣光、臉部陰影、頭髮高光，融入寫實場景 | 技術美術 #5（卡通渲染） | M1 | `render/toon-*.ts`（新）、`render/character-model.ts`、`render/character-skinned-assets.ts`、`render/character-lod.ts`、`render/debug/lookdev.*` | 完成（第二輪：SDF 臉部陰影、角色不吃 AO、馬尾彈簧骨鏈、邊緣光固定像素寬、low 畫質修正） | `handoff/ta-toon.md` |
| 二次元男主角模型：臉、髮型、身形、漢服改畫風（先交頭像與半身小樣） | 角色美術 #6 | M1 | `scripts/char-pipeline/**`、`public/assets/characters/lead-anime.glb`（新）、`docs/tech/char-pipeline.md`、`docs/assets.md` | 第一階段完成（19.8k 面、0.66 MB），已設為預設角色（D-058）；第二輪完成（袍片跟左右腿、開衩閉合、馬尾骨鏈、SDF 臉部陰影圖） | `handoff/char-anime.md` |
| 怪物卡通化（暗影小妖、石魈）：與主角一致的卡通渲染、保留妖邪感與發光要害 | 技術美術 #7 | M1 | `render/enemies.ts`、`render/enemy-*.ts`、`render/toon-creature*.ts`（新）、`render/character-material.ts`（怪物部分）、`render/lab/enemies-lab.*` | 完成（描邊預算 D-059；比 PBR 便宜） | `handoff/ta-creatures-toon.md` |
| 戰鬥中整個畫面發白（疑為雷系特效經 bloom 爆白）：找原因並修正，加防護 | 技術美術 #3（特效） | M1 | `render/vfx*.ts`、`render/lab/vfx-lab.*`、`render/character-rig.ts`（雷印）、`docs/tech/vfx.md` | **暫停**（監製指示暫停）：根因已找到並已修（雷印彈簧低幀率發散 → 分步積分＋夾值＋測試，cc041a7）；未完成：實驗台 check=1 亮度守門改為讀回 render target、修正前後同一時刻對照截圖、其他用原始幀 dt 的彈簧清查 | `handoff/ta-vfx.md` |
