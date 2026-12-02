# 交接：劍 × 雷戰鬥模擬、怪物 AI（戰鬥 #1，M1）

> 接手者先讀本檔，再讀 `docs/combat.md`（規格）與 `docs/tech/combat-sim.md`（流程、事件順序、數值表、
> AI、可走範圍、表現層須知）。

## 目標

在 `packages/shared/src/combat/` 內，依 `types.ts` 合約與 `world.ts` 的 API 名稱/簽名，實作可重現的
30 Hz 戰鬥模擬（劍 × 雷技能組、雷印/雷爆、受擊反應、破防、小墨妖與石魈 AI），讓客戶端表現層與之後的
伺服器原封不動使用。

## 負責檔案

- `packages/shared/src/combat/**`（`types.ts` 只可新增 optional 欄位；`world.ts` 匯出的函式名稱/簽名不可改）
- `docs/tech/combat-sim.md`、`docs/handoff/combat-sim.md`

## 已完成（M1 模擬交付）

- 模擬：`rng.ts`、`geometry.ts`、`skills.ts`、`stats.ts`、`actor.ts`、`input.ts`、`actions.ts`、`hits.ts`、
  `ai.ts`、`walkable.ts`、`world.ts`、`index.ts`。各檔職責見技術說明 §1。
- 合約新增（`types.ts`）：`CombatWorldOptions.walkable?`（總監指定）；`GroundShape` 補上座標慣例說明。
- 匯出新增：`sanitizeCombatInput`、`getActiveHitShapes`、`SKILLS`、`getSkill`、`skillPhaseAt`、`COMBAT`、
  `ENTITY_STATS`、`WEIGHT_RANK`、幾何函式（`groundShapeHitsCircle` 等）。
- 測試 59 個全過：`geometry.test.ts`、`combat.test.ts`、`determinism.test.ts`、`walkable.test.ts`、`perf.test.ts`。
- 效能：1 玩家 + 150 怪物，平均約 0.3 ms/tick。
- `pnpm test`（全專案）通過；`pnpm --filter @xianmi/shared typecheck` 通過。

## 進行中

- 無。等總監審查。

## 下一步（建議）

1. 依試玩回饋調數值（`skills.ts`、`stats.ts`），並同步更新技術說明的表格。
2. M2：伺服器端每房間跑一個 world；客戶端預測與伺服器的 RNG 會分歧（暴擊/浮動只以伺服器為準）。
3. 怪物上千時，AI 分離與命中檢測改用空間格網。
4. PvP：目前只打不同 `team`；需要 PvP 時改成依陣營/房間規則判斷敵我。

## 注意事項

- 不可改 `movement.ts`；自由移動一律走 `stepMovement`，施放/閃避時改套技能位移。
- 不可用 `Date` / `Math.random`；所有亂數走 `world.rng`。新增 RNG 抽取會改變之後所有結果（可重現性測試
  仍會過，但存下來的重播會失效）。
- 高原邊緣函式由技術美術 #1 移到 `packages/shared/src/zones/plateau.ts`；戰鬥模擬**不可** import 它，
  由呼叫端透過 `CombatWorldOptions.walkable` 傳入。
- `inputs` map 有該實體的 key 就以該輸入為準（即使是垃圾），怪物也一樣（測試用來關掉 AI）。
- `shared` 的 tsconfig 沒有 DOM / Node 型別：測試裡要用 `performance`、`console` 請從 `globalThis` 取
  （見 `perf.test.ts`）。
- `apps/client/**`、`apps/server/**` 由其他人負責，不要碰。根目錄 `pnpm typecheck` 目前因客戶端進行中檔案
  （`src/audio/mixer.ts`、`src/render/terrain.ts`）失敗，與戰鬥無關。
