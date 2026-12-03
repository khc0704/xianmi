# 交接：權威伺服器、協議、客戶端網路層、壓力測試（後端 #1）

> 接手者先讀本檔，再讀 `docs/tech/netcode.md`（協議 v4、二進位格式、tick 對應、事件、延遲補償、預測、更新頻率、接線步驟）與
> `docs/tech/server.md`（伺服器結構、刷怪、設定、指標、壓測）。

## 目標

M2 第二部分：伺服器權威戰鬥。每個 `ZoneRoom` 跑共用戰鬥模擬（`stepCombat`）作為唯一權威；伺服器端刷怪；
協議帶戰鬥輸入、戰鬥 view、戰鬥事件；客戶端網路層預測自己的移動、內插遠端玩家與怪物、提供逐 tick 事件串流。

## 負責檔案

- `apps/server/**`
- `packages/shared/src/protocol/**`（以 `@xianmi/shared/protocol` 匯出；含 `binary.ts` 二進位 codec）
- `apps/client/src/net/**`（客戶端網路層；`game/online.ts` 由客戶端工程師接線）
- `scripts/load-test.mjs`、`scripts/mp-smoke.mjs`、`scripts/lib/bots.mjs`（兩者共用的機器人 / 起伺服器工具）
- `apps/server/scripts/bench-dense.ts`、`apps/client/src/net/probe.ts`（網路探針）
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
- 壓測：`scripts/load-test.mjs` 機器人會追怪、普攻、放技能、閃避；`--zone=qingyun|open`。結果見 server.md §6
  （模擬 p50 約 0.6 ms；v2 JSON 時青雲台 200 人 47 KB/s/人，建議分線容量 60–100；v3 數字見下）。
- viewTick：宣稱未來 tick 記違規；落後只計數 `input.viewtick_behind`（伺服器停頓曾讓所有機器人各吃一次違規）。
- 伺服器挂機（D-011 / D-023，最小版，netcode.md §18）：C2S `{ t: 'auto', on }`；`ZoneRoom.setAutoplay`（錨點 = 目前位置、
  拴繩 = `ZoneDefinition.autoplayLeash`，每 3 秒最多 6 次切換）；挂機中用 `createAutoplay(...).decide(world, id)` 取代客戶端輸入；
  手動移動 / 按鍵 / 御劍切換、死亡、`on: false` 會關掉；斷線保留期間繼續跑；`you.auto`。客戶端 `NetSession.setAutoplay(on)`、
  `frame.autoplay`，挂機中自己的角色改為內插權威狀態。FakeServer 也支援 `auto`。
- 頻寬（協議 v3，netcode.md §4 / §7 / §12，server.md §6）：
  - `binary.ts`：little-endian 二進位 codec（varint / zigzag、依 `VIEW_PRECISION` 定點量化、列舉與技能以索引編碼、
    view 依 handle 排序並送差值、hello / welcome / error 為 JSON 本體）。解碼嚴格（尾端多餘位元組、長度上限、未知旗標、
    列舉越界、非正規 varint、非法 UTF-8）且絕不丟例外，失敗回 `undefined` → gateway 記「undecodable frame」違規。
    `WIRE_SKILL_IDS` 在測試裡釘住。
  - codec 依連線第一個 frame 的型別選（binary / text），`WIRE_CODECS` 限制可用的種類，計數 `conn.codec.<name>`；
    JSON 保留供除錯。客戶端 `NetClient` 預設 `binaryCodec`，`codec` 選項照舊（API 向下相容）。
  - AOI 依距離分頻：20 m 內每次快照、20–40 m 每 2 次、40 m 外每 3 次（2 m 遲滯；`AOI_NEAR_RADIUS` / `AOI_MID_RADIUS` /
    `AOI_MID_EVERY` / `AOI_FAR_EVERY`）。快照帶 `rt`（頻率變更），`isUpdateDue` 是兩端共用的排程函式；
    戰鬥 view 與事件不降頻。客戶端只在「該更新」的快照補 hold 樣本，並對低頻實體加 `(every−1)·tps` 的渲染延遲
    （每樣本緩動 0.1 tick，新進入的實體直接套用）。
  - 壓測 `--codec=binary|json`、`--rates=on|off`。青雲台 200 人下行 48.1 → 9.8 KB/s/人，開放地圖 7.31 → 2.09 KB/s/人，
    上行 2.0 → 0.42 KB/s；tick p50 降 20–30%，p99 只小幅下降（36.6 → 33.7 ms，同一輪量測）。
- 文件：netcode.md（v4）、server.md（設定、計數器、壓測 / 基準測試 / 冒煙測試用法、§6 v4 與 v3 前後對照，v2 結果保留作對照）。
- 第三輪（tick p99 與多人冒煙測試，server.md §1 / §5 / §6、netcode.md §2 / §4 / §7 / §16）：
  - 協議 v4：`enter` / `leave` 併入 `snap.en` / `snap.lv`，每位觀察者每則快照一個訊框（v3 擁擠時約 1.9 個）；
    二進位類型 18 / 19 停用。客戶端 `NetSession` 在 `onSnapshot` 先套 `lv` 再套 `en`。
  - `replicate` 去配置：觀察者戳記（`Replica.observerStamp` / `observerVis`）取代 `Set` / `Map` 查詢；`Player.visible`
    合併成一個 `Map<Replica, Visibility>`；`SpatialGrid.query` 回傳數量；距離與排序鍵用 `Float64Array`；`Map.forEach`。
    基準測試的配置量約減半、GC 次數 −58%、CPU / tick −38%。
  - AOI 上限遲滯 `AOI_CAP_KEEP_D2 = 0.8`（進出量 −35%）。
  - 二進位 codec 的訊框從 64 KB slab 切出（`FrameSlab`，呼叫端擁有 bytes，不會被覆寫）。
  - `/metrics` 的 `window.gc`；壓測輸出 GC、每則快照訊框數、進出數。
  - `apps/server/scripts/bench-dense.ts`（`pnpm --filter @xianmi/server bench`）。
  - `scripts/mp-smoke.mjs`：遊戲伺服器 + N 個機器人 + 一個 Playwright headless 客戶端，從客戶端的網路探針檢查
    看到機器人（且在動）、怪物生成與死亡，截圖 `screenshots/mp-smoke.png`，失敗 exit 1。壓測的機器人搬到 `scripts/lib/bots.mjs`。
  - 網路探針 `globalThis.__xianmiNetProbe`（`net/probe.ts`）：建立 `NetSession` 前定義就會收到每個 `NetFrame`，不必改 `game/`。
  - 結果（server.md §6，交錯對照 c32b48e）：青雲台 200 人 tick p99 21–27 → **14–17 ms**、p50 8.5–12.6 → 6.2–8.1 ms、
    CPU 36–39% → 26–28%、GC 0.9–1.3%；散布地圖 p99 10–14 → 7–8.5 ms。基準測試 CPU / tick 5.9–6.5 → 3.6–3.9 ms。
    冒煙測試 PASS（3 個機器人都看到且在動、20 隻怪、20 次生成、18 次死亡、截圖為真實場景 σ 38.3）。
- 測試（全專案 453 通過）：shared protocol 85（protocol 72、binary 13，含模糊測試 2 萬隨機 frame + 3 萬突變）、
  server 79（zone-room 41、server 整合 21、input-queue 9、spawner 4、aoi 4）、client net 45（net-session 22、
  interpolation 11、prediction 8、clock-sync 4）。typecheck：server / shared 全綠；client 目前只有 `render/terrain.ts`、
  `render/water.ts` 的錯誤（技術美術進行中，不是本組檔案）。

## 進行中

- 無。挂機按鈕由客戶端工程師在 `game/` 接（呼叫 `net.setAutoplay(on)`、HUD 讀 `frame.autoplay`）。
- 協議升到 v4：開著的舊 dev server（v3）要重開，否則客戶端收到 4001。

## 下一步

1. 客戶端工程師依 netcode.md §16 接線；`EntityPresenter` 要處理遠端玩家同 id 重生（目前會被 `retired` 永久忽略）。
2. 戰鬥組匯出 `keepOnWalkable` 後，`NetSession` 傳 `constrain`（貼邊時不再校正）。
3. 擁擠地圖 tick 成本（v4 後）：剩下最大的是每位客戶端一次 `writev` 的系統呼叫（真實伺服器剖析約佔 tick 的三成），
   要再降得換 uWebSockets.js（D-016）。便宜的下一步：快取 enter 本體（`writeEnter` 每次重新寫 id / 名字字串）；
   位置改送相對上次的差值（再省約 30% 頻寬）；遠處實體的事件目前比它延遲的動作早最多 4 tick（133 ms）送到，可改為隨實體延遲。
   GC：年輕代暫停（最長約 20 ms）仍是 p99 的主要來源之一；加大 `--max-semi-space-size`（32 / 64 MB）實測讓 p99 變差，沒採用。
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
- 二進位格式的列舉與技能表（`WIRE_SKILL_IDS` = `Object.keys(SKILLS).sort()`）是線上格式的一部分：新增技能、
  移動模式、隊伍等列舉值都要升 `PROTOCOL_VERSION`，並更新 `binary.test.ts` 釘住的清單。
- codec 是每條連線各自選的，同一台伺服器可同時服務 binary 與 JSON 客戶端；gateway 的握手前 frame 型別決定一切。
- 用 tsx 跑伺服器時，esbuild 會替具名的 closure 包 `__name`（`Object.defineProperty`），熱路徑裡每 tick 建 closure
  很貴（`updateEvery` 曾因此多吃約 7% CPU）；熱路徑別建具名 closure。
- 冒煙測試：容器裡 headless 客戶端用軟體算繪，主執行緒常被餓死；`hello` 晚於（當時的）5 秒預設到會被 4005 踢掉（客戶端顯示
  離線單機）。正式預設已改成 15 秒（慢手機不會卡在 4005 重連循環）；`mp-smoke.mjs` 再放寬 `HELLO_TIMEOUT_MS` / `IDLE_TIMEOUT_MS` /
  `HEARTBEAT_MS` / `SLOW_CONSUMER_MS`。截圖可能在頁面重新載入中或第一幀之前拍到（全白），所以冒煙測試會等到遊戲真的在出幀、
  解碼 PNG 檢查亮度標準差，空白就重拍，最後仍空白則失敗。**交報告前自己看一眼截圖。**
  Vite 要 `--bypass-lock`（其他人的 dev server 持有鎖）；Vite 的依賴預先打包會讓頁面重新載入一次，`page.evaluate` 要容忍
  「Execution context was destroyed」。容器裡其他成員的 Vite / 遊戲伺服器（例如 `tsx watch src/main.ts`）不是你的，別殺。
- 前後對照：其他成員會改 `packages/shared/src/zones/plateau.ts` 等地圖檔，模擬因此改變；比較新舊程式要用「同一份地圖、
  只換自己的檔案」的基準樹（`git archive c32b48e` 取出 `apps/server/src`、`packages/shared/src/protocol`、`apps/client/src/net`、
  `scripts/load-test.mjs` 蓋到目前工作樹的複本），並交錯執行。
- 剖析：用 esbuild 打包（`--bundle --platform=node --format=esm`）後 `node --cpu-prof`，行號才對得上、也沒有 tsx 的 `__name`；
  配置用 inspector 的 `HeapProfiler.startSampling`（含 minor / major GC 回收的物件）。
- 不要動 `packages/shared/src/combat/**`、`apps/client/src/{render,game,input,ui,audio}`、`main.ts`；
  不要跑會改 git 狀態的指令。
