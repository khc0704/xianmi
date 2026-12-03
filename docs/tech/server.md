# 即時伺服器（`apps/server`）

> 負責：後端 #1。協議與同步機制見 [netcode.md](netcode.md)。拓撲原則見 `architecture.md` §5。

## 1. 結構

目前在單一行程內，但依架構文件的拆分方式組織；之後拆成多行程時，房間程式不需要改。

```
main.ts         讀設定、建 logger、startServer、SIGINT/SIGTERM 優雅關閉
server.ts       組裝：World + FixedTicker + HTTP（/healthz、/metrics）+ Gateway
gateway.ts      閘道：WebSocket 升級、握手、限流、違規計分、續連 session（detach / attach）、心跳、RTT 探測、背壓
world.ts        本行程承載的分線；滿了開新線，空的額外線 60 秒後關閉；依 zones.ts 與設定組出 ZoneRoom 選項
zone-room.ts    一條分線：持有 CombatWorld，輸入 → stepCombat → replica → 事件路由 → AOI → snap（含進出視野）
spawner.ts      刷怪器：每個區域若干「怪群槽」，清空後計時重生；只刷在陸地上、離玩家夠遠、總數有上限
zones.ts        地圖定義：可走區域、isLand、刷怪區（青雲台 7 區）；未知地圖 = 無限平面、沒有刷怪
event-log.ts    每 tick 的 NetEvent（含參與者 replica 與位置），保留 30 tick，供各觀察者按 AOI 取用
input-queue.ts  每位玩家的輸入佇列（每 tick 一則、缺輸入衰減重複、漂移修正、丟棄時合併按鍵）
aoi.ts          均勻網格 SpatialGrid（query 寫進呼叫端的陣列並回傳數量）+ selectNearest（quickselect，距離放 Float64Array）
ticker.ts       固定步長排程
config.ts       環境變數設定（見 §3），逐項驗證
log.ts / metrics.ts / ids.ts
scripts/bench-dense.ts  不開 socket 的青雲台 200 人基準測試（§5）
```

`ZoneRoom` 只透過 `ClientSink { send(msg), congested() }` 對外說話，可不開 socket 單元測試、逐 tick 重現。
同樣的 seed、加入順序與輸入 → 位元相同的輸出訊框（測試涵蓋戰鬥與刷怪）。

### 房間持有的東西

- `CombatWorld`：`seed`（`COMBAT_SEED` + 線號，未設定時隨機）、`idPrefix` = 房間 id、`walkable`（地圖）、`pvp`（`PVP_MODE`）。
- `Replica`（玩家與怪物共用）：handle、kind、team、名字、陣營、最新模擬 view、量化 view 與戰鬥 view（變化 tick）。
- `Player extends Replica`：輸入佇列、sink（`undefined` = 斷線保留中）、可見集合（`Map<Replica, { every, sentTick, seenTick }>`：
  更新頻率、最後送出 view 的 tick、最後一次在 AOI 內的 tick）、上次快照 / 事件 tick、重生時間、RTT / 抖動、輸入速率視窗。

### 一個 tick（房間 tick T）

1. 到時間的死亡玩家重生（`spawnPlayer` 同 id，安全點）。
2. 刷怪器（每秒檢查一次）：空的怪群槽計時到了就在區域內找中心點（陸地、離玩家 ≥ 清空距離 + 散布半徑），放 3–5 隻墨靈，
   機率加一隻石像（區域上限 1）；超過全域上限或找不到位置就下次再試。
3. 每位**連線中**的玩家取一則輸入 → `CombatInput`（拴繩、`viewTick` 夾限並減 offset）。斷線保留中的玩家不給輸入（模擬讓他原地不動）。
   挂機中的玩家（連線中或斷線保留中）改用 `autoplay.decide(world, id)`；取出的客戶端輸入若有移動 / 按鍵 / 御劍切換就關掉挂機、改用該輸入
   （netcode.md §18）。`stepCombat` 之後，死亡事件關掉該玩家的挂機。
4. `stepCombat`。
5. 同步 replica：更新網格、量化 view / 戰鬥 view（有變才換新物件）；模擬已移除的怪物 → 釋放 handle、通知刷怪器；
   玩家死亡 → 排定重生；閒置 / 移動中的玩家做 `isWithinMovementBounds` 檢查。
6. 事件轉 `NetEvent` 存進 `EventLog`；怪物死亡通知刷怪器（重生計時從最後一隻死亡開始）。
7. 輪到的玩家（相位 = handle mod 每快照 tick 數）：`replicate` 產生**一個** `snap` 訊框（`you`、變化的 view / 戰鬥 view、
   路由後的事件、`rt`、`lv` 離開、`en` 進入；協議 v4），每位觀察者每則快照一次 `writev`。
   移動 view 依距離降頻：每個 (觀察者, 實體) 記住頻率與最後送出的 tick，輪到（`isUpdateDue`）且有變才送；頻率改變時在
   `snap.rt` 宣告（netcode.md §7）。`ents` 依 handle 排序（二進位 codec 以差值編碼 handle）。
   送出緩衝 > 256 KB 跳過本次（下次補上所有變化）；連續 5 秒塞住 → 4008。

   `replicate` 是擁擠時的熱路徑（青雲台 200 人：每秒 3000 次，每次約 100 個候選），所以寫成不配置暫存物件：
   - **觀察者戳記**：開始時把這位觀察者可見集合裡的每個實體標上 `observerStamp`（房間遞增的數字）並掛上它的
     `Visibility`；之後「這個實體在不在可見集合」「它的頻率 / 最後送出 tick」都是讀實體欄位，不查 `Map` / `Set`。
     事件路由（「這次或上次可見」）也用同一個戳記。
   - 網格查詢寫進房間共用的候選陣列並回傳數量；距離放 `Float64Array`（`number[]` 會為每個非整數配置 HeapNumber）；
     超過上限時 `selectNearest` 原地取最近的 96 個，已可見的實體距離平方 × 0.8（上限遲滯，netcode.md §7）。
   - 變化的 view 以 `handle × 65536 + 序號` 放進 `Float64Array` 排序後取回（不用比較函式）。
   - 離開：可見集合比這次的候選多時才掃一遍，刪掉 `seenTick ≠ 本 tick` 的。
   - 迭代 `Map` 用 `forEach`（`for…of` 的 entry 陣列與 iterator 都會配置）。

## 2. 閘道與防作弊

| 層 | 行為 |
|---|---|
| HTTP 升級 | 路徑只收 `/` 與 `/ws`；`ALLOWED_ORIGINS` 有設時檢查 Origin（403）；全域連線上限與每 IP 上限（503） |
| 訊框 | 單則 > 512 B 由 `ws` 以 1009 關閉；不支援 permessage-deflate |
| 速率 | Token bucket（45 則/秒、突發 90）；超出的訊息直接丟（節流），丟棄分數以 45/秒衰減，> 90 → 4004 |
| Codec | 第一則訊框的類型決定這條連線的 codec（二進位 / JSON，`conn.codec.*` 計數）；不在 `WIRE_CODECS` 內 → 4003；之後類型不符記違規 |
| 驗證 | codec 解碼（二進位解碼器嚴格，見 netcode.md §4）→ `validateC2S`；失敗記一次違規（每 10 秒衰減 1），> 10 → 4003 |
| 狀態機 | 第一則必須是 `hello`，否則 4003；重複 `hello` 記違規；`hello` 15 秒內沒到 → 4005（`HELLO_TIMEOUT_MS`；低階手機載入時主執行緒可能被佔滿好幾秒，太短會讓它每次重連都被踢） |
| 版本 | `v ≠ PROTOCOL_VERSION` → `error` + 4001（不算惡意） |
| 存活 | 30 秒沒收到任何訊息 → 4007；每 15 秒傳輸層 ping，沒回 pong → terminate |
| 續連 | 斷線後角色**留在世界裡** 30 秒（`detach`）；token 每次進入都換新；同 token 的舊連線仍在 → 4002 踢掉舊的；寬限期到 → `leave` |
| 輸入內容 | 每 tick 一則；按鍵受模擬緩衝 / 冷卻限制；3 秒內輸入數 > 132 → 違規 |
| 挂機切換 | `auto` 每 3 秒最多 6 次，超過不處理並記違規；死亡中不能開；錨點 = 目前位置、拴繩取地圖設定，客戶端不能指定 |
| 延遲補償 | `vt` 依 RTT + 內插延遲 + 容忍夾限；未來 3 tick 以上的 `vt` → 違規（每秒最多一次）；落後超出預期 15 tick 以上只計數 `input.viewtick_behind`（伺服器卡頓或網路瞬斷時誠實客戶端也會如此） |
| RTT | 每 2 秒 WebSocket ping（8 bytes 時間戳），只接受相符的 pong，EWMA 平滑 RTT 與抖動 |

被踢時先送 `error` 再關閉，並**同步**清理（`detach`、保存續連 session），所以續連可以立刻接回同一個角色。

## 3. 設定（環境變數）

| 變數 | 預設 | 說明 |
|---|---|---|
| `PORT` / `HOST` | 7300 / 0.0.0.0 | 0 = 隨機埠（測試用） |
| `SERVER_ID` | s1 | 區服 id，只用於日誌 / 路由 |
| `LOG_LEVEL` | info | debug / info / warn / error / silent |
| `STATS_INTERVAL_MS` | 30000 | 定期 `stats` 日誌；0 關閉 |
| `ALLOWED_ORIGINS` | （空＝不限） | 逗號分隔 |
| `TRUST_PROXY` | false | 只在自家反向代理後面才開，採用 `X-Forwarded-For` |
| `METRICS_PUBLIC` | false | `/metrics` 預設只回應 loopback |
| `MAX_CONNECTIONS` / `MAX_CONNECTIONS_PER_IP` | 5000 / 32 | 每 IP 0 = 不限 |
| `MAX_MESSAGE_BYTES` | 512 | |
| `MSG_RATE` / `MSG_BURST` / `RATE_KICK_THRESHOLD` | 45 / 90 / 90 | `MSG_RATE` 不可低於 tick 率 |
| `STRIKE_LIMIT` / `STRIKE_DECAY_MS` | 10 / 10000 | |
| `HELLO_TIMEOUT_MS` / `IDLE_TIMEOUT_MS` / `HEARTBEAT_MS` | 15000 / 30000 / 15000 | |
| `SEND_HIGH_WATER_BYTES` / `SLOW_CONSUMER_MS` | 262144 / 5000 | |
| `RESUME_GRACE_MS` | 30000 | |
| `ZONE_ID` | qingyun | |
| `LINE_CAPACITY` / `MAX_LINES` | 400 / 8 | 分線 |
| `SNAPSHOT_RATE` | 15 | 必須整除 30 |
| `AOI_ENTER_RADIUS` / `AOI_LEAVE_RADIUS` / `AOI_MAX_ENTITIES` | 60 / 70 / 96 | |
| `AOI_NEAR_RADIUS` / `AOI_MID_RADIUS` | 20 / 40 | 依距離的更新頻率分級（netcode.md §7） |
| `AOI_MID_EVERY` / `AOI_FAR_EVERY` | 2 / 3 | 中 / 遠距離每幾則快照送一次移動 view；都設 1 = 關閉 |
| `WIRE_CODECS` | `binary,json` | 接受的 codec（逗號分隔）；正式環境可只留 `binary` |
| `INPUT_QUEUE_MAX` | 8 | |
| `STARVE_DECAY` / `STARVE_MAX_REPEAT_TICKS` | 0.7 / 4 | |
| `SPAWN_X` / `SPAWN_Z` / `SPAWN_RADIUS` | 0 / 0 / 8 | 玩家出生 / 重生區（安全點：陸地上、10 m 內沒有活著的怪物） |
| `RESPAWN_SECONDS` | 5 | 玩家死亡到重生 |
| `WORLD_RADIUS` | 400 | 飛行拴繩：離出生點超過這個距離時移動輸入改成朝內 |
| `PVP_MODE` | off | off / duel / teams（傳給模擬的 `pvp` 選項，`welcome.pvp` 告知客戶端） |
| `COMBAT_SEED` | （隨機） | 設定後每條線的模擬 seed = 值 + 線號 − 1（重現用） |
| `LAGCOMP_INTERP_MS` / `LAGCOMP_INTERP_MAX_MS` / `LAGCOMP_TOLERANCE_MS` | 100 / 250 / 50 | 延遲補償夾限（netcode.md §9） |
| `RTT_PROBE_MS` | 2000 | 伺服器 RTT 探測間隔 |
| `SPAWNERS` | true | 刷怪器開關 |
| `SPAWN_REGIONS` | （地圖預設） | JSON 陣列，覆寫地圖的刷怪區：`{id,x,z,radius,packs,packSize:[min,max],packSpread,golemChance,maxGolems,respawnSeconds}`，逐欄驗證 |
| `SPAWN_PLAYER_CLEARANCE` | 16 | 刷怪點與玩家的最小距離（m） |
| `MONSTER_CAP` | 120 | 每條線活著的怪物上限 |

設定值不合法時，行程以 exit code 2 結束並印出原因。

## 4. 觀測

- `GET /healthz` → `{ ok, players }`。
- `GET /metrics`（loopback）→ 玩家數、分線（玩家 / 實體 / 活著的怪物 / PvP 模式）、tick 時間與延遲、`simMs`（輸入 + 模擬 +
  replica + 事件）、`netMs`（AOI + 編碼 + 送出）、伺服器量到的 RTT，各自 p50/p90/p99/max；CPU、記憶體、所有計數器。
  `window.gc`：本視窗內的 GC 暫停（`PerformanceObserver('gc')`）`{ count, totalMs, maxMs, sharePercent }`，`sharePercent` =
  GC 暫停總長 / 視窗長度。`?reset=1` 從現在開始新的量測視窗（壓測暖機後用）。
- 主要計數器：`net.in.*` / `net.out.*`（含各訊息類型的位元組；v4 起 S2C 只有 `welcome` / `snap` / `pong` / `error`，
  `net.out.msgs / snap.sent` 約等於每則快照的訊框數，另含少量 `pong`）、`snap.sent`、`snap.entities`、`snap.combat_views`、`snap.events`、
  `snap.skipped_congested`、`aoi.enter/leave`（快照 `en` / `lv` 的項目數）、`input.overflow/stale/rate_strike/viewtick_strike/viewtick_behind`、`lagcomp.clamped`、
  `combat.<事件型別>`、`spawn.enemy`、`spawn.no_handle`、`player.join/resume/leave/death/respawn`、`conn.strike`、`conn.codec.binary/json`、
  `conn.kick.<code>`、`conn.refused.<reason>`、`tick.overrun_skipped`、`sim.bounds_violation`、`sim.leash`、`autoplay.on`、`autoplay.off_request/off_manual/off_death`、
  `autoplay.rate_limited`。
- 日誌事件：`server.listening`、`line.open/close`（含 seed、PvP、刷怪區數）、`player.join/leave`、`conn.kick`、`conn.strike`
  （第 1 次與每 10 次）、`tick.overrun`、`stats`、`sim.bounds_violation`、`sim.player_missing`。

## 5. 執行

```bash
pnpm dev:server                                                  # tsx watch，port 7300
PORT=7400 LOG_LEVEL=debug PVP_MODE=duel pnpm --filter @xianmi/server start
node scripts/load-test.mjs --bots=200                            # 青雲台（擁擠：200 人擠在約 1.1 萬 m² 的台地）
node scripts/load-test.mjs --bots=200 --zone=open --spread=300   # 無限平面，3×3 個刷怪區，出生半徑 300 m
node scripts/load-test.mjs --url=ws://127.0.0.1:7300/ws --bots=200
pnpm --filter @xianmi/server bench                               # 不開 socket 的 replicate 基準測試
node scripts/mp-smoke.mjs                                        # M2 多人冒煙測試（見下）
```

壓測參數：`--bots`、`--duration`、`--warmup`（秒）、`--zone`、`--spread`（`open` 才有效）、`--ramp`、
`--codec=binary|json`（預設 binary）、`--rates=on|off`（off = `AOI_MID_EVERY=AOI_FAR_EVERY=1`）、`--json`。
機器人用共用協議的 codec（腳本以 tsx 的 `tsImport` 載入 `packages/shared/src/protocol`），所以也順便在壓力下驗證解碼。

機器人（`scripts/lib/bots.mjs`，壓測與冒煙測試共用）：追蹤快照 `en` / `ents` / `cs` 裡的怪物位置與死活；60 m 內有活著的怪物就走過去，距離 ≤ 1.8 m 時停下普攻（約 5 次/秒）、
天雷召喚（約 11 秒一次），偶爾閃避；2–6 m 內放雷霆斬（約 6 秒一次）；附近沒有怪物就隨機走動。每則輸入帶瞄準與
`vt = 最新快照 tick − 3`。每 2 秒 ping。自動啟動時伺服器設成單一分線、`SPAWN_PLAYER_CLEARANCE=4`（200 人擠在台地上時
16 m 的預設值會讓所有刷怪點都被擋住）、`MONSTER_CAP=150`。

壓測輸出除了 tick / sim / net 分位數、CPU、頻寬，還有 `gc`（暫停次數、總長、佔牆鐘時間比例、最長一次）、
`frames sent per snapshot`（v4 應為 1.00 + 少量 pong）與 `AOI enters+leaves per snapshot`。

### 基準測試（`apps/server/scripts/bench-dense.ts`）

```bash
pnpm --filter @xianmi/server bench -- --players=200 --ticks=900 --rounds=3 [--warmup=150] [--rates=on|off]
```

同一個行程裡建 `World`（青雲台、出生半徑 45 m、`MONSTER_CAP=150`），200 個假 sink 把每則訊息以二進位 codec 編碼並計數，
機器人邏輯與壓測相同但直接讀模擬裡的怪物位置，不經過 socket 也不 sleep，連續跑 `--ticks` 個 tick。
量的是 `world.step()`（模擬 + replicate + 編碼）本身：每 tick CPU、tick p50 / p99 / max、GC 次數與佔比、每人頻寬、
每則快照的 view 數 / 訊框數 / 進出數。不含 `writev` 與事件迴圈排程，所以比壓測穩定，適合比較 `replicate` 的改動；
真正的 tick 預算要看壓測。

### 多人冒煙測試（`scripts/mp-smoke.mjs`，M2 驗收）

```bash
node scripts/mp-smoke.mjs                       # 預設 3 個機器人；自己起遊戲伺服器與 Vite
node scripts/mp-smoke.mjs --bots=5 --client-url=http://127.0.0.1:5173/   # 用已經在跑的 dev server
```

一個指令完成：

1. 在空的埠起遊戲伺服器（青雲台，兩個小刷怪區在出生點東西兩側各約 14 m、3 秒重生、沒有石像，讓機器人很快接戰）。
2. 連 N 個機器人（`--bots`，預設 3；與壓測同一套邏輯：追怪、普攻、放技能、沒怪就亂走）。
3. 沒給 `--client-url` 就在空的埠起 Vite（`--bypass-lock`，因為容器裡常有其他人的 dev server 持有鎖）。
4. 用預先安裝的 Playwright 開一個真的 headless Chromium：`/?backend=webgl2&server=ws://…&name=smoke`，在頁面載入前以
   `addInitScript` 裝上網路探針（netcode.md §16），從客戶端自己的 `NetFrame` 記錄遠端實體、移動距離、生成 / 死亡事件。
5. 至少暖機 `--warmup` 秒（預設 15；headless WebGL2 約 4 fps），之後每秒檢查一次，全部通過就提早結束；最多 `--timeout` 秒
   （預設 120，從頁面開始載入算起）。
6. 截圖：先等遊戲真的在出幀（文件載入完成、有 `#app canvas`、沒有 Vite 錯誤覆蓋層或啟動錯誤，且 dev hook 的
   `__xianmi.frames`（沒有 dev hook 時用網路探針的幀數）再前進 3 幀），拍下後在另一個空白分頁解碼 PNG，算畫面中央 60%
   （避開 HUD）的亮度標準差；< 20 視為空白，等 2 秒重拍，最多 5 次。存到 `--out`（預設 `screenshots/mp-smoke.png`，
   失敗時存最後一張供檢查）。
7. 關掉所有子行程，印出每項 PASS / FAIL，有任何失敗就 exit 1。

檢查項目：客戶端有產生網路幀；看到全部 N 個機器人是 `cultivator` / `player` 的遠端實體；每個機器人在客戶端畫面上移動了
≥ 2 m；看到怪物；連線期間收到怪物的 `spawn` 事件與 `death` 事件；截圖是算繪出來的場景；沒有未捕捉的頁面錯誤；機器人全程在線。

截圖門檻的校準（中央亮度標準差）：全白 0；舊版幾乎空的場景 14；青雲台出生點 38–50；Vite 錯誤覆蓋層約 41，所以另外以 DOM 排除。
曾經發生過：檢查都通過但截圖是全白（頁面在 Vite 重新載入中，連 `body` 的底色都還沒套上），這個檢查就是為此加的。
`--headed` 開有視窗的瀏覽器（本機除錯用）。

伺服器以放寬的逾時啟動：`HELLO_TIMEOUT_MS=60000`、`IDLE_TIMEOUT_MS=120000`、`HEARTBEAT_MS=60000`、`SLOW_CONSUMER_MS=60000`。
原因：容器裡 headless 客戶端用軟體算繪，主執行緒常被餓死（load average 8–14 時，`hello` 晚於當時的 5 秒預設才送到，伺服器以
4005 踢掉，客戶端顯示「離線單機」；正式預設因此改成 15 秒，冒煙測試再放寬到 60 秒）。這只是測試環境的放寬。冒煙測試也印出客戶端 socket 的收送訊框數與伺服器送來的
`error`，方便看出這類問題。

典型輸出（2026-12-03，容器裡同時有其他成員的 headless Chromium）：

```
client online after 38.4 s
screenshot attempt 1: rendering true, scene luminance mean 165.4 σ 38.3
client sockets: 1187 in / 79 out
PASS  client online (net frames) — 15 frames
PASS  sees all 3 bots as remote players — bot0:seen bot1:seen bot2:seen
PASS  bots move (>= 2 m) — bot0:5.6m bot1:3.0m bot2:4.3m
PASS  sees monsters — 20 distinct
PASS  a monster spawns while connected — 20 spawn events
PASS  a monster dies while connected — 18 death events
PASS  screenshot shows the rendered scene — central luminance σ 38.3 (need >= 20), mean 165.4, attempt 1
PASS  no uncaught page errors — none
PASS  bots stayed connected — bot0:online bot1:online bot2:online
mp-smoke: PASS
```

## 6. 壓測結果

### 協議 v4：每則快照一個訊框 + `replicate` 去配置（2026-12-03，同一台容器 4 vCPU，Node 22）

「之前」= c32b48e（v3）的伺服器、協議、客戶端網路層與壓測腳本；「之後」= v4。兩者用同一份地圖檔（其他成員改了
`plateau.ts`，基準樹已同步），交錯執行，load average 2.2–3.8（其他成員的 headless Chromium 在跑）。

`node scripts/load-test.mjs --zone=qingyun|open`（200 人、二進位、降頻、量 20 秒）：

| 情境 | 版本 | tick p50 | tick p99 | tick max | net p99 | 伺服器 CPU | 下行 / 人 | 訊框 / 快照 | 進出 / 快照 | GC |
|---|---|---|---|---|---|---|---|---|---|---|
| 青雲台 200 人（3 次） | 之前 v3 | 8.5 / 10.2 / 12.6 ms | **26.8 / 21.0 / 26.0 ms** | 56.5 / 29.3 / 33.6 ms | 18.8–24.4 ms | 35.8–38.9% | 9.7–10.2 KB/s | 1.88–1.95\* | 1.10–1.16\* | — |
| 青雲台 200 人（3 次） | **之後 v4** | 8.1 / 6.2 / 8.1 ms | **16.9 / 14.2 / 17.4 ms** | 31.9 / 39.2 / 23.8 ms | 13.4–16.1 ms | 26.0–28.4% | 9.6–9.7 KB/s | 1.03 | 0.67–0.69 | 0.9–1.3%，最長 9–20 ms |
| 散布 300 m 200 人（2 次） | 之前 v3 | 3.7 / 3.3 ms | 10.1 / 13.6 ms | 16.0 / 76.4 ms | 8.3–8.6 ms | 18.3–19.0% | 2.1–2.2 KB/s | — | — | — |
| 散布 300 m 200 人（2 次） | **之後 v4** | 3.1 / 3.3 ms | 8.5 / 7.1 ms | 21.3 / 10.0 ms | 6.0–7.1 ms | 18.5% | 2.2 KB/s | 1.03 | 0.06–0.07 | 0.8–0.9%，最長 7–18 ms |

\* v3 的壓測不印這兩項，數字取自下面的基準測試（同一個 `replicate`）。訊框 / 快照含少量 `pong`（v4 的 1.03）。
所有執行 0 斷線、0 解碼失敗、0 違規、0 輸入溢出、0 tick 跳過。

青雲台 tick p99 **21–27 → 14–17 ms**（目標 < 25 ms），CPU **−27%**；散布地圖本來就不擠，p99 小降、CPU 持平。

`pnpm --filter @xianmi/server bench`（不開 socket，200 人、青雲台、每輪 900 tick、esbuild 打包後執行，交錯 2 × 3 輪）：

| 版本 | CPU / tick | tick p50 | tick p99 | GC 次數 / 900 tick | GC 佔牆鐘 | 訊框 / 快照 | 進出 / 快照 |
|---|---|---|---|---|---|---|---|
| 之前 v3 | 5.9–6.5 ms | 5.4–5.7 ms | 11.0–14.0 ms | 130–135 | 3.8–6.0% | 1.88–1.95 | 1.10–1.16 |
| **之後 v4** | **3.6–3.9 ms** | **3.3–3.7 ms** | 7.4–9.8 ms（一輪 14.4） | **53–58** | 3.1–6.0% | **1.00** | **0.71–0.76** |

- `replicate` + 編碼的 CPU **−38%**。GC 次數 −58%；佔牆鐘的比例差不多，因為牆鐘本身也短了（GC 總時間約減半）。
- 配置量（inspector 取樣，1050 tick）約 2.5 GB → 1.2 GB。拿掉的配置：每次 `new Set(候選)`、`cand.length = 0` 後重新長大、
  `number[]` 距離陣列的 HeapNumber、`Map` 的 entry 陣列與 iterator、比較函式排序。
- 基準測試裡最慢的 36 個 tick 有 25 個與 GC 暫停重疊：剩下的 p99 主要是年輕代 GC。加大年輕代（`--max-semi-space-size`
  32 / 64 MB）讓 p99 變差（暫停次數少但每次更長），沒有採用。
- 真實伺服器在壓測下的 CPU 剖析（v4，百分比都是佔整個行程的取樣）：tick 約 25%；其中送出約 12%（`writev` 系統呼叫 7.3%、
  編碼 4%），`replicate` 本身約 10%。也就是 `writev` 約佔 tick 的三成。下一步：換 uWebSockets.js（D-016）省 `writev`；快取 enter 本體。

### 協議 v3：二進位 codec + 依距離降頻（2026-12-03，雲端開發容器 4 vCPU，Node 22，伺服器與機器人同機走 loopback）

`node scripts/load-test.mjs --bots=200 --zone=qingyun|open --codec=json|binary --rates=on|off`，量 20 秒。
「之前」= JSON、不降頻（與 v2 線上內容相同）；「之後」= 二進位、降頻（預設）。兩輪交錯執行（第一輪 load average 1.6–3.7、
第二輪 6–7.6，其他成員的行程在跑）。這台 VM 的 `writev` 比 12-02 那台貴得多：同一個 JSON 情境 `netMs` p50 從 4.4 ms 變成 15–17 ms
（不含 socket 的同程序基準測試，新舊程式碼每 tick 都約 6 ms），所以 tick 時間只能和同一輪比。

| 情境 | 設定 | 下行 / 人 | 上行 / 人 | 每快照 view | tick p50 / p99（第一輪） | tick p50 / p99（第二輪） | 伺服器 CPU（第二輪） |
|---|---|---|---|---|---|---|---|
| 青雲台 200 人 | 之前：JSON、不降頻 | 47.6–48.1 KB/s | 2.0 KB/s | 82–83 | 18.0 / 35.3 ms | 16.0 / 36.6 ms | 42% |
| 青雲台 200 人 | 二進位、不降頻 | 15.2 KB/s | 0.42 KB/s | 82 | 12.5 / 28.4 ms | 13.1 / 30.7 ms | 34% |
| 青雲台 200 人 | **之後：二進位、降頻** | **9.8–10.1 KB/s** | **0.42 KB/s** | 49–50 | 15.9 / 33.0 ms\* | 12.3 / 33.7 ms | 35% |
| 散布 300 m 200 人 | 之前：JSON、不降頻 | 7.3 KB/s | 2.0 KB/s | 7.1 | 4.7 / 12.6 ms | 3.3 / 12.5 ms | 18% |
| 散布 300 m 200 人 | **之後：二進位、降頻** | **2.1 KB/s** | **0.42 KB/s** | 3.6–3.8 | 3.9 / 9.0 ms | 3.0 / 11.1 ms | 17% |

\* 第一輪的降頻版本在 `updateEvery` 裡有個每次建立的閉包（tsx / esbuild 的 `__name` 包裝讓它很貴，剖析約佔 15% 單核），已移除；第二輪是修正後的數字。

- 頻寬：青雲台下行 **÷4.8**（48 → 10 KB/s），散布地圖 **÷3.5**（7.3 → 2.1 KB/s）；上行 **÷4.8**（2.0 → 0.42 KB/s，輸入 90 B → 14 B）。
  二進位單獨貢獻 ÷3.1；降頻再把每快照 view 從 82 降到 50（÷1.5）。
- tick：p50 降 20–30%（少了 JSON 字串與送出的位元組），p99 只略降。擁擠時 tick 成本主要在每位玩家每則快照的 AOI 與
  `writev` 系統呼叫次數，與位元組數關係不大；下一步是把同一 tick 的 `leave`/`enter`/`snap` 合成一個訊框（v4 已完成，見上）、或換 uWebSockets.js（D-016）。
- 所有執行：0 斷線、0 解碼失敗、0 違規；第二輪的降頻青雲台有一次 155 ms 停頓（輸入溢出 328、tick 跳過 4），同機負載造成。

### 協議 v2（2026-12-02，JSON，作為對照）

`node scripts/load-test.mjs --bots=200 --zone=qingyun|open`，量 20 秒。機器人追 60 m 內最近的怪、普攻、放技能、偶爾閃避；
刷怪開著。容器同時有其他成員的 headless Chromium / vitest（load average 10–12），所以分「機器較空」與「同機高負載」兩列。

| 情境 | 條件 | tick p50 | tick p99 | sim p50 / p99 | net p50 / p99 | 伺服器 CPU（單核） | 下行 / 人 | 上行 / 人 | 每快照 view |
|---|---|---|---|---|---|---|---|---|---|
| 青雲台 200 人（半徑 45 m，7 個刷怪區） | 較空 | 5.2 ms | 15.3 ms | 0.66 / 1.7 ms | 4.4 / 12.0 ms | 27% | 47.8 KB/s | 2.0 KB/s | 82 |
| 同上 | 高負載（4 次） | 9.1–9.9 ms | 41–93 ms | 0.59–0.65 / 4.9–17 ms | 8.4–9.1 / 43–69 ms | 21–26% | 41–48 KB/s | 1.8–2.0 KB/s | 80–83 |
| 開放地圖 200 人散布 300 m（3×3 刷怪區） | 較空\* | 2.5 ms | 11.5 ms | 0.62 / 1.5 ms | 1.8 / 10.8 ms | 15% | 7.3 KB/s | 2.0 KB/s | 7 |
| 同上 | 高負載（3 次） | 3.1–3.4 ms | 22–74 ms | 0.62–0.66 / 4–11 ms | 2.3–2.6 / 21–46 ms | 13–16% | 7.1–7.6 KB/s | 1.9–2.0 KB/s | 8 |

\* 較早一版機器人（追怪半徑 25 m）；模擬與網路成本不受影響。tick 預算 33.3 ms。

戰鬥量（20 秒平均）：青雲台每秒 1–3.4 次命中、0.6–1.5 次擊殺、1.8–5.2 次技能開始、1.3–2 隻重生，場上 0–16 隻怪
（機器人清怪比刷怪快，區域上限撐住）；開放地圖每秒 2.5–5.7 次命中、1.9–3.6 次擊殺、3.2–6.7 次技能開始、3.2–4.1 隻重生，
場上 25–37 隻怪。每則快照平均 1–3 個戰鬥 view、0.3–0.6 則事件，頻寬幾乎都是移動 view。

異常：所有執行都沒有斷線。高負載時有輸入溢出（600–13k）、tick 超時跳過（7–83）、一次 1.9 s 的停頓；
延遲補償夾限每機器人每秒 9–15 次（較空時約 0.15 次），原因是產生器被搶 CPU，輸入成批晚到；夾限只會減少回溯，對被攻擊者有利。
那次 1.9 s 停頓原本讓 200 個機器人各記一次 viewTick 違規，之後改為只計數「落後」宣稱（`input.viewtick_behind`，netcode.md §9）。

解讀：

- 戰鬥模擬很便宜：200 人加最多 37 隻怪，`simMs` p50 約 0.6 ms（不到 2% 預算）。成本在網路與 AOI（`netMs`）。
- 青雲台太擠：約 11,000 m² 內 200 人，AOI 飽和在 82 個實體，每人 47 KB/s，CPU 是散布時的近兩倍。
  （v2 時）建議青雲台 `LINE_CAPACITY` 設 60–100；v3 後 200 人約 10 KB/s，頻寬已不是限制，容量改由 tick 成本決定。
- 高負載下 p99 超出預算、`simMs` p99 也一起跳，代表是 CPU 被搶 / GC，而非伺服器自身工作量；
  正式容量評估需要獨立機器、產生器放另一台。
- 二進位 codec 與降頻已在 v3 完成（見上）。

M1（只有移動，參考）：200 人散布 300 m tick p50 1.9–2.0 / p99 3.4–6.5 ms、6.1–6.3 KB/s；500 人散布 p50 6.0–6.3 / p99 10–12.6 ms、
CPU 27–30%、12 KB/s；500 人擠在 30 m 內 p50 15.2 / p99 23.7 ms、CPU 59%、47 KB/s。CPU 約一半在 `writev`、兩成在 JSON 編碼。

## 7. 拆分路線

- 閘道與分線拆成不同行程：`Gateway.enter` 改成向分線目錄（Redis）要分線位址，`ClientSink` 換成跨行程通道。
- 副本 / PvP 房間：同一個 `ZoneRoom` 介面，按需建立、結束回收。
- 續連 session 移到 Redis，讓重連可以落在另一個閘道。
