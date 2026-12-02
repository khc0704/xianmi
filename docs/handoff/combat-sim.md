# 交接：劍 × 雷戰鬥模擬、怪物 AI（戰鬥 #1，M1、M3 PvP 地基、M2 挂機）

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
- 測試 59 個全過（M1 當時）：`geometry.test.ts`、`combat.test.ts`、`determinism.test.ts`、`walkable.test.ts`、`perf.test.ts`。
- 效能：1 玩家 + 150 怪物，平均約 0.3 ms/tick。
- `pnpm test`（全專案）通過；`pnpm --filter @xianmi/shared typecheck` 通過。

## 已完成（M3 PvP 地基，總監 2026-12-02 指派）

範圍只在 `packages/shared/src/combat/`；`apps/server`、protocol 屬後端 #1，不要碰。

- 延遲補償：`history.ts`（每個實體 12 tick 的 typed-array 環狀歷史）；`CombatInput.viewTick?`；
  `hits.ts` 的 `rewindTickFor` / `poseForHitTest`：目標的位置、高度、無敵幀用回溯 tick，其他用當下。
- PvP：`hostility.ts`（`isHostile`、`PvpMode`）；`CombatWorldOptions.pvp?`；`spawnPlayer` 的 `faction?`
  與 view 的 `faction?`；`world.ts` 匯出 `areHostile`；`COMBAT.pvpDamageScale` 0.5；麻痺遞減
  （`pvpStunDiminishWindowTicks` 300、`pvpStunImmuneAfterRepeats` 3）。
- `types.ts` 說明註解移到技術說明 §2「介面合約」，只留一行提示。
- 測試：`golden.test.ts`（改動前錄下的 PvE 雜湊，證明沒給 viewTick / pvp 時逐位元不變）、
  `lagcomp.test.ts`（6）、`pvp.test.ts`（10）、`perf.test.ts` 加兩個案例。戰鬥共 78 個測試全過；
  全專案 `pnpm test` 287 個全過；`pnpm --filter @xianmi/shared typecheck` 乾淨。
- 細節（定義、取捨、數值、效能表）見技術說明 §11、§12、§13、§14。

## 已完成（M2 挂機自動戰鬥，總監 2026-12-02 指派）

- `autoplay.ts`（控制器 `createAutoplay`）、`autoplay-kit.ts`（技能組資料 `SWORD_THUNDER_AUTOPLAY`）、
  `autoplay-predict.ts`（位移表、命中預測、逃生軌跡）；`index.ts` 匯出。設計見技術說明 §15。
- 測試 `autoplay.test.ts` 14 個；`perf.test.ts` 加自動戰鬥案例（100 怪物：穩定約 27 µs/次）。
- 狀態：完成，待總監驗收（含下方追加兩項）。

## 已完成：總監追加（M1 整合時客戶端回報的兩項）

- 身體分離：`separation.ts`（`separateBodies`），在 `stepCombat` 的動作更新之後、命中之前。怪物對玩家
  吃滿深度（玩家不動），怪物對怪物各一半，玩家對玩家跳過（PvP 不受影響）；每 tick 推力上限
  `COMBAT.bodyPushMaxPerTick` 0.2 m，再夾回可走範圍。`separation.test.ts` 6 個。150 怪物約 35–42 µs/tick。
- 自動鎖定放寬：`actions.ts` 的 `autoAimTarget`：面向 ±60° 內 9 m，或任意方向 6 m
  （`COMBAT.autoAimAnyDirectionRange`）；錐外分數 +2 m（`autoAimOffConePenalty`）。`combat.test.ts` 4 個新案例。
- Golden 刻意重錄為 `{ length: 1092508, fnv1a: 1977482314 }`（原因：身體分離 + 自動鎖定放寬），
  請總監記進 `docs/decisions.md`。
- 依重量分離（總監追加第二輪，D-030..D-033 之後）：`EntityStats.weight`（玩家 1、小墨妖 0.5、石魈
  `Infinity` = 不可推動），`separation.ts` 改成一個配對迴圈（玩家在前、怪物在後，玩家對玩家跳過），重疊深度
  依重量倒數分配；玩家也會被推（每 tick ≤ 0.2 m、夾回可走範圍）。石魈擋住玩家，玩家推不動它。
  `separation.test.ts` 改成 9 個；`combat.test.ts` 驚雷步 6 m 改在空場量（石魈列現在會擋住衝刺）。
  Golden **再次刻意重錄**為 `{ length: 1096166, fnv1a: 2727714605 }`。石魈長戰回到 45–47 s，所以
  `autoplay.test.ts` 長戰改為 5 場（重砸落地合計 28 次，門檻 15）。分離 31–40 µs/tick（1 + 150）。
- 自動戰鬥配合：普攻打得到但終點會出拴繩時退回站位範圍（以前原地等，分離後石魈被推出去會卡很久）。
  長戰 20000 HP 石魈：分離後 97–105 s → 修正後 67–76 s，仍 0 次被打中。
- 戰鬥測試共 105 個全過。技術說明 §5、§8、§13、§14、§15 已更新。

## 下一步

1. 後端接上伺服器權威戰鬥時：快照 tick 要對應戰鬥 tick（見注意事項），並把客戶端的 `viewTick`
   依該連線 RTT 收緊後再傳入。
2. 客戶端：每個輸入都帶 `viewTick`（畫面上其他實體所在的快照 tick）；用 `areHostile` 決定名牌顏色 /
   鎖定目標。
3. 依試玩回饋調數值（`skills.ts`、`stats.ts`，含 PvP 倍率與遞減），並同步更新技術說明的表格。
4. 怪物上千時，AI 分離與命中檢測改用空間格網。

## 注意事項

- 不可改 `movement.ts`；自由移動一律走 `stepMovement`，施放/閃避時改套技能位移。
- 不可用 `Date` / `Math.random`；所有亂數走 `world.rng`。新增 RNG 抽取會改變之後所有結果（可重現性測試
  仍會過，但存下來的重播會失效）。
- 高原邊緣函式由技術美術 #1 移到 `packages/shared/src/zones/plateau.ts`；戰鬥模擬**不可** import 它，
  由呼叫端透過 `CombatWorldOptions.walkable` 傳入。
- `inputs` map 有該實體的 key 就以該輸入為準（即使是垃圾），怪物也一樣（測試用來關掉 AI）。
- `shared` 的 tsconfig 沒有 DOM / Node 型別：測試裡要用 `performance`、`console` 請從 `globalThis` 取
  （見 `perf.test.ts`）。
- `apps/client/**`、`apps/server/**` 由其他人負責，不要碰。
- **Golden hash**（`golden.test.ts`）：刻意改變 PvE 行為（調數值、加 RNG 抽取、改順序）時這個測試一定會
  失敗，要重錄 `GOLDEN_PVE_TRACE`，並在交接與 `docs/decisions.md` 寫明原因。非刻意的失敗就是回歸。
- **`viewTick` 的對應**：`viewTick` = 戰鬥 step 事件上的 `tick`（該次 step 開始時的 `world.tick`）。
  後端快照若用另一套 tick 計數，要先換算。每 tick 獨立：伺服器沿用上一筆輸入時要連同 `viewTick` 一起沿用。
- 歷史在清理階段寫入；`resolveHits` 讀的是「之前 tick」的紀錄，本 tick 的狀態直接用 actor 當下值。
  改流程順序時要保持這點，不然 golden / lagcomp 測試會壞。
- 麻痺遞減只在 `applyCrowdControl` 回傳 true（真的生效或延長）時計次。
- 自動戰鬥只能讀 `AutoplayWorld`（tick、entities、options）＋公開資料；不可讀 `actors` / `rng`（有 Proxy 測試）。
  改技能資料（前搖、無敵幀、位移）會直接改變閃避時機，`autoplay.test.ts` 的腳本重砸/橫掃案例會抓到。
- 自動戰鬥的效能數字要跑 900 tick 看穩定狀態；300 tick 的平均大多是 JIT 暖機。
- 身體分離改變了 PvE 結果（golden 已重錄兩次）。玩家會被小墨妖推 1/3、被石魈推滿深度；客戶端預測看不到
  這部分，會收到修正（每 tick ≤ 0.2 m）。重量為 `Infinity` 的兩個身體重疊時都不動；重量不可為 0。
- 2026-12-02 跑全專案測試時，`apps/client/src/net/net-session.test.ts` 有 13 個失敗（`packCombat`，
  `packages/shared/src/protocol/codec.ts:87` 的 TypeError），屬後端 #1 進行中的 protocol 工作，不是戰鬥。
