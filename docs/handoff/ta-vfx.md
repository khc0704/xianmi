# 交接：戰鬥特效（技術美術 #3，M1）

> 最後更新：美術轉向（D-020）後重做著色中。接手者先讀本檔，再讀 `docs/tech/vfx.md`。

## 目標

實作 `apps/client/src/render/vfx.ts` 的 `createVfx(scene, quality): Vfx`：消費 `CombatEvent`，以**發光、可 bloom** 的 POE / Lost Ark 特效語言（白熱核心、元素色外光、火花、光屑、餘燼）表現：命中光爆＋火花＋衝擊環、驚雷步、天雷引、雷印、雷爆、麻痺、破防、朱紅地面預警、妖邪死亡化煙淨化、閃避殘影、出生邪氣漩渦。全部池化、遵守 `quality.particleBudget`、TSL 材質（WebGPU / WebGL2 同一份程式）。

**水墨方向已取消（D-020）。** 劍光拖尾不歸本任務（技術美術 #2，角色內）。

## 已完成

- 系統骨架（與畫風無關，轉向後保留）：
  - `vfx-pool.ts`：固定容量環形實例池，單一 interleaved buffer，只上傳本幀寫過的範圍；`createClock`（受卡肉縮放的特效時鐘 uniform）、`createCameraBasis`（billboard 用相機右/上向量）。
  - `vfx-system.ts`：事件分派、延遲觸發（依技能資料的 active tick）、跟隨實體（暈眩、雷印）、驚雷步軌跡取樣、施法被打斷時取消預警與延遲特效。
  - `vfx-telegraph.ts`：精確形狀 SDF（圓 / 扇形 / 矩形），外緣正好在 d = 0。
- 舊水墨著色（`vfx-sprites.ts`、`vfx-strokes.ts`、`vfx-ground.ts`、`vfx-recipes.ts`）正在改寫為發光風格。

## 進行中

- 改寫著色為 premultiplied「覆蓋＋加法」混合（一個 draw call 同時有暗色物質與發光）。
- 實驗台 `lab/vfx.html`：自帶太陽＋天空＋明亮草地，不依賴舊水墨場景。

## 下一步

1. 完成著色改寫與實驗台，逐一截圖調整。
2. `docs/tech/vfx.md`（概念、調參、bloom 依賴）。
3. typecheck、build、draw call 統計。

## 注意事項（坑）

- `facing` 慣例：方向向量 = (sin facing, cos facing)，facing 0 = +Z（`packages/shared/src/combat/geometry.ts`）。
- 場景粒子（落花）佔 `particleBudget` 約 30 %，特效最多用 70 %。
- r187 的 WebGPURenderer 在有輸出色彩空間轉換或色調映射時，先畫進 HalfFloat 目標再輸出，所以加法 HDR 會正確累加；`NoToneMapping` 時超過 1 的值會被截斷成白色。
- 施法被打斷沒有專屬事件：以 `hit.knockback > 0`、`stun`、`poiseBreak`、`death`（目標＝施法者）推斷（`packages/shared/src/combat/hits.ts` 的 `applyCrowdControl` 會清掉 telegraph）。

## 擁有的檔案

- `apps/client/src/render/vfx.ts`、`apps/client/src/render/vfx-*.ts`
- `apps/client/lab/vfx.html`、`apps/client/src/render/lab/vfx-lab.ts`
- `docs/tech/vfx.md`、`docs/handoff/ta-vfx.md`
