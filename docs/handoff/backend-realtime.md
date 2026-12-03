# 交接：權威伺服器、協議、客戶端網路層、壓力測試（後端 #1）

> 接手者先讀本檔，再讀 `docs/tech/netcode.md`（協議 v2、tick 對應、事件、延遲補償、預測、接線步驟）與
> `docs/tech/server.md`（伺服器結構、刷怪、設定、指標、壓測）。

## 目標

M2 第二部分：伺服器權威戰鬥。每個 `ZoneRoom` 跑共用戰鬥模擬（`stepCombat`）作為唯一權威；伺服器端刷怪；
協議帶戰鬥輸入、戰鬥 view、戰鬥事件；客戶端網路層預測自己的移動、內插遠端玩家與怪物、提供逐 tick 事件串流。

## 負責檔案

- `apps/server/**`
- `packages/shared/src/protocol/**`（以 `@xianmi/shared/protocol` 匯出）
- `apps/client/src/net/**`（客戶端網路層，尚未接進遊戲）
- `scripts/load-test.mjs`
- `docs/tech/netcode.md`、`docs/tech/server.md`、`docs/handoff/backend-realtime.md`

## 已完成

- 協議 v2：`messages.ts`（輸入 `ax/az/b/vt`、`CombatView`、`SelfView`、`NetEvent`、覆蓋檢查、瞄準以最大分量正規化後量化）、
  `replication.ts`（sim view / 事件 ↔ 線上格式）、`validate.ts`、`codec.ts`（tuple、片段快取）。
- 伺服器：`zone-room.ts`（CombatWorld、Replica/Player、重生、detach/attach、viewTick 夾限、輸入速率違規、飛行拴繩、
  事件路由）、`spawner.ts`、`zones.ts`、`event-log.ts`、`input-queue.ts`（DecodedInput）、`gateway.ts`（續連改 attach、
  ws ping RTT/抖動、welcome 帶 pvp）、`config.ts`（新變數見 server.md §3）、`world.ts`、`metrics.ts`、`server.ts`。
- 客戶端網路層：`prediction.ts`（`Replay`：自由移動 / 技能 root motion / 移動取消 / 硬直擊退）、`interpolation.ts`
  （`RemoteView extends CombatEntityView`、戰鬥欄位、重生切斷、`hostile`）、`events.ts`（`EventQueue`、`primaryActor`）、
  `net-session.ts`（`tick(ClientInput): NetFrame`）、`net-client.ts`（`sendInput(seq, ClientInput)`）、
  `test-harness.ts`（FakeServer 跑真的戰鬥模擬）。
- 測試：shared protocol 71、server 66（zone-room 32、spawner 4、input-queue 9、aoi 4、server 整合 17 含「兩個 ws 客戶端、一個打怪、
  兩個都收到 hit」）、client net 40。全專案 `pnpm test` 389 通過；`pnpm -r --no-bail typecheck` 全綠。
- 壓測：`scripts/load-test.mjs` 機器人會追怪、普攻、放技能、閃避；`--zone=qingyun|open`。結果見 server.md §6
  （模擬 p50 約 0.6 ms；青雲台 200 人 47 KB/s/人，建議分線容量 60–100）。
- viewTick：宣稱未來 tick 記違規；落後只計數 `input.viewtick_behind`（伺服器停頓曾讓所有機器人各吃一次違規）。
- 伺服器挂機（D-011 / D-023，最小版，netcode.md §18）：C2S `{ t: 'auto', on }`；`ZoneRoom.setAutoplay`（錨點 = 目前位置、
  拴繩 = `ZoneDefinition.autoplayLeash`，每 3 秒最多 6 次切換）；挂機中用 `createAutoplay(...).decide(world, id)` 取代客戶端輸入；
  手動移動 / 按鍵 / 御劍切換、死亡、`on: false` 會關掉；斷線保留期間繼續跑；`you.auto`。客戶端 `NetSession.setAutoplay(on)`、
  `frame.autoplay`，挂機中自己的角色改為內插權威狀態。FakeServer 也支援 `auto`。
- 文件：netcode.md（全面改寫成 v2，含 game.ts / main.ts 接線步驟）、server.md。

## 進行中

- 無。挂機按鈕由客戶端工程師在 `game/` 接（呼叫 `net.setAutoplay(on)`、HUD 讀 `frame.autoplay`）。

## 下一步

1. 客戶端工程師依 netcode.md §16 接線；`EntityPresenter` 要處理遠端玩家同 id 重生（目前會被 `retired` 永久忽略）。
2. 戰鬥組匯出 `keepOnWalkable` 後，`NetSession` 傳 `constrain`（貼邊時不再校正）。
3. 擁擠地圖頻寬：二進位 codec、低頻 AOI、青雲台分線容量調低（建議 60–100）。
4. 技能開始的預測（需要模擬提供單實體步進）。
5. 挂機後續：離線挂機收益（寬限期後）、撤退時的處置（目前模擬沒有回血，撤退會一直風箏）、挂機玩家的壓測
   （`decide` 約 27 µs/次，200 人全挂機估計每 tick +5 ms，尚未實測）、`keepOnWalkable` 已匯出，可以接 `constrain`。

## 注意事項

- tick 對應：房間 tick T 的 step，模擬 `now = T − tickOffset`；事件 tick 與快照 tick 都是 T。`vt` 用房間 tick。
- `combatViewOf` 的 `as`（動作開始 tick）讓施法中的 view 不必每 tick 重送；客戶端一律用 `combatFieldsAt(view, tick)` 還原。
- root motion 預測用 `sin/cos(facing)` 重建方向，與伺服器差 < 1e-9 m（不是位元一致）；自由移動位元一致。
- 斷線玩家不給輸入（模擬讓他站著），仍可被打、會死、會重生；寬限期到才 `leave`。
- FakeServer 的 `perturbations` 直接改 `world.actors` 的 movement（只限測試用）。
- 壓測時容器常有其他成員的 headless Chromium / vitest 在跑，tick p99 會大幅浮動；看 `simMs` / `netMs` 分開判斷。
- 不要動 `packages/shared/src/combat/**`、`apps/client/src/{render,game,input,ui,audio}`、`main.ts`；
  不要跑會改 git 狀態的指令。
