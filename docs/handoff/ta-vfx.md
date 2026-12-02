# 交接：戰鬥特效（技術美術 #3，M1）

> 最後更新：開工。

## 目標

實作 `apps/client/src/render/vfx.ts` 的 `createVfx(scene, quality): Vfx`：消費 `CombatEvent`，以水墨筆觸與顏料色（雷＝藤黃、預警＝朱砂）表現命中墨濺、驚雷步、天雷引、雷印、雷爆、麻痺、破防、地面預警、死亡墨煙、閃避殘影、出生墨池。全部池化、遵守 `quality.particleBudget`、TSL 材質（WebGPU / WebGL2 同一份程式）。

## 已完成

- 讀完團隊規則、美術方向、戰鬥設計、契約與技術美術 #1 的輔助檔。

## 進行中

- 特效系統骨架與實驗台頁面。

## 下一步

- 見上。

## 注意事項（坑）

- `facing` 慣例：方向向量 = (sin facing, cos facing)，facing 0 = +Z（`packages/shared/src/combat/geometry.ts`）。
- 場景的落花佔 `particleBudget` 約 30 %，特效最多用 70 %。

## 擁有的檔案

- `apps/client/src/render/vfx.ts`、`apps/client/src/render/vfx-*.ts`
- `apps/client/lab/vfx.html`、`apps/client/src/render/lab/vfx-lab.ts`
- `docs/tech/vfx.md`、`docs/handoff/ta-vfx.md`
