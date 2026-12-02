# 交接：劍 × 雷戰鬥模擬、怪物 AI（戰鬥 #1，M1）

> 接手者先讀本檔，再讀 `docs/combat.md`（規格）與 `docs/tech/combat-sim.md`（技術說明、數值表）。

## 目標

在 `packages/shared/src/combat/` 內，依 `types.ts` 合約與 `world.ts` 的 API 名稱/簽名，實作可重現的
30 Hz 戰鬥模擬（劍 × 雷技能組、雷印/雷爆、受擊反應、破防、小墨妖與石魈 AI），讓客戶端表現層與之後的
伺服器原封不動使用。

## 負責檔案

- `packages/shared/src/combat/**`（`types.ts` 只可新增 optional 欄位；`world.ts` 匯出的函式名稱/簽名不可改）
- `docs/tech/combat-sim.md`、`docs/handoff/combat-sim.md`

## 已完成

- `rng.ts`：mulberry32 種子化 RNG，狀態存在 world。
- `geometry.ts`：扇形 / 圓 / 矩形（含掃掠）對碰撞圓的命中檢測；`GroundShape` 互轉。
- `skills.ts`：九個技能的資料（玩家五個、小墨妖一個、石魈兩個、閃避）。
- `stats.ts`：`COMBAT` 常數與各種族數值、技能組、AI 參數。
- `actor.ts`：內部實體紀錄與 `Intent`。
- `ai.ts`：小墨妖 / 石魈 AI，產生與玩家相同的 `Intent`。
- `world.ts`：完整 tick 流程（意圖 → 動作/位移 → 命中 → 清理/同步 view）。
- `pnpm --filter @xianmi/shared typecheck` 通過。

## 進行中

- 依新團隊規則刪減程式碼註解，概念與數值移到 `docs/tech/combat-sim.md`。
- 撰寫 vitest 測試（`packages/shared/src/combat/*.test.ts`）。

## 下一步

1. 測試：連招 + 緩衝、取消窗口、冷卻、單一判定實例只命中一次、三種形狀、擊退、無敵幀 → evade、
   雷印疊加/消退/雷爆/麻痺、破防、死亡/移除、自動瞄準、飛行禁攻、可重現性（600 tick）、NaN 輸入、效能。
2. 效能量測：1 玩家 + 150 怪物、300 tick 的平均 ms/tick。
3. 回報總監。

## 注意事項

- 不可改 `movement.ts`；自由移動一律走 `stepMovement`，施放/閃避時改套技能位移。
- 不可用 `Date` / `Math.random`；所有亂數走 `world.rng`。
- `apps/client/**`、`apps/server/**` 由其他人同時在改，不要碰。
- 根目錄 `pnpm typecheck` 可能因其他人的進行中檔案報錯，只需確認 shared 套件通過。
