# 即時伺服器（`apps/server`）

> 負責：後端 #1。協議與同步機制見 [netcode.md](netcode.md)。拓撲原則見 `architecture.md` §5。

## 1. 結構

目前在單一行程內，但依架構文件的拆分方式組織；之後拆成多行程時，房間程式不需要改。

```
main.ts      讀設定、建 logger、startServer、SIGINT/SIGTERM 優雅關閉
server.ts    組裝：World + FixedTicker + HTTP（/healthz、/metrics）+ Gateway
gateway.ts   閘道：WebSocket 升級、握手、限流、違規計分、續連 session、心跳、背壓 → ZoneRoom
world.ts     本行程承載的分線（分線 = ZoneRoom）；滿了開新線，空的額外線 60 秒後關閉
zone-room.ts 一條分線：輸入佇列、30 Hz 模擬、AOI、enter/leave/snap；不碰 socket、計時器或系統時間
input-queue.ts  每位玩家的輸入佇列（每 tick 一則、缺輸入衰減重複、漂移修正）
aoi.ts       均勻網格 SpatialGrid + selectNearest（quickselect）
ticker.ts    固定步長排程：tick k 在 epoch + k × 33.3 ms；落後時追趕最多 5 tick，再多就丟棄並平移 epoch
config.ts    環境變數設定（見 §3），逐項驗證
log.ts       結構化日誌（每行一個 JSON）
metrics.ts   計數器 + 取樣視窗（p50 / p90 / p99 / max）+ CPU
ids.ts       全域唯一 id：`<prefix>_<ULID>`；續連 token 128 bit
```

`ZoneRoom` 只透過 `ClientSink { send(msg), congested() }` 對外說話，所以可以不開 socket 直接單元測試，也能逐 tick 重現。

### 一個 tick

1. 每位玩家取一則輸入（或缺輸入時的衰減重複），`stepMovement` 前進一步；`isWithinMovementBounds` 不通過就還原並記錯
  （正常不會發生）；夾在世界邊界內；更新網格；量化 view，有變才換新物件並記下變化的 tick。
2. 這個 tick 輪到的玩家（相位 = handle mod 每快照 tick 數）：重算 AOI → `leave` → `enter` → `snap`。
   送出前若該連線的送出緩衝 > 256 KB，跳過本次快照（下次會補上所有變化）；連續 5 秒塞住 → 4008 斷線。

## 2. 閘道與防作弊

| 層 | 行為 |
|---|---|
| HTTP 升級 | 路徑只收 `/` 與 `/ws`；`ALLOWED_ORIGINS` 有設時檢查 Origin（403）；全域連線上限與每 IP 上限（503） |
| 訊框 | 單則 > 512 B 由 `ws` 以 1009 關閉；不支援 permessage-deflate |
| 速率 | Token bucket（45 則/秒、突發 90）；超出的訊息直接丟（節流），丟棄分數以 45/秒衰減，> 90 → 4004 |
| 驗證 | codec 解碼 → `validateC2S`；失敗記一次違規（每 10 秒衰減 1），> 10 → 4003 |
| 狀態機 | 第一則必須是 `hello`，否則 4003；重複 `hello` 記違規；`hello` 5 秒內沒到 → 4005 |
| 版本 | `v ≠ PROTOCOL_VERSION` → `error` + 4001（不算惡意） |
| 存活 | 30 秒沒收到任何訊息 → 4007；每 15 秒傳輸層 ping，沒回 pong → terminate |
| 續連 | 斷線後角色狀態保留 30 秒；token 每次進入都換新；同 token 的舊連線仍在 → 4002 踢掉舊的 |

被踢時先送 `error` 再關閉，並**同步**清理（從分線移除、保存續連狀態），所以續連可以立刻用同一個 id 重新加入。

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
| `HELLO_TIMEOUT_MS` / `IDLE_TIMEOUT_MS` / `HEARTBEAT_MS` | 5000 / 30000 / 15000 | |
| `SEND_HIGH_WATER_BYTES` / `SLOW_CONSUMER_MS` | 262144 / 5000 | |
| `RESUME_GRACE_MS` | 30000 | |
| `ZONE_ID` | qingyun | |
| `LINE_CAPACITY` / `MAX_LINES` | 400 / 8 | 分線 |
| `SNAPSHOT_RATE` | 15 | 必須整除 30 |
| `AOI_ENTER_RADIUS` / `AOI_LEAVE_RADIUS` / `AOI_MAX_ENTITIES` | 60 / 70 / 96 | |
| `INPUT_QUEUE_MAX` | 8 | |
| `STARVE_DECAY` / `STARVE_MAX_REPEAT_TICKS` | 0.7 / 4 | |
| `WORLD_HALF_EXTENT` | 2000 | |
| `SPAWN_X` / `SPAWN_Z` / `SPAWN_RADIUS` | 0 / 0 / 8 | |

設定值不合法時，行程以 exit code 2 結束並印出原因。

## 4. 觀測

- `GET /healthz` → `{ ok, players }`。
- `GET /metrics`（loopback）→ 玩家數、分線、tick 時間與延遲的 p50/p90/p99/max、CPU、記憶體、所有計數器。
  `?reset=1` 從現在開始新的量測視窗（壓測暖機後用）。
- 主要計數器：`net.in.*` / `net.out.*`（含各訊息類型的位元組）、`snap.sent`、`snap.entities`、`snap.skipped_congested`、
  `aoi.enter/leave`、`input.overflow/stale`、`conn.strike`、`conn.kick.<code>`、`conn.refused.<reason>`、`tick.overrun_skipped`、
  `sim.bounds_violation`、`player.join/resume/leave`。
- 日誌事件：`server.listening`、`line.open/close`、`player.join/leave`、`conn.kick`、`conn.strike`（第 1 次與每 10 次）、
  `tick.overrun`、`stats`、`sim.bounds_violation`。

## 5. 執行

```bash
pnpm dev:server                                   # tsx watch，port 7300
PORT=7400 LOG_LEVEL=debug pnpm --filter @xianmi/server start
node scripts/load-test.mjs --bots=500 --spread=300 --duration=20   # 自動啟動伺服器子行程
node scripts/load-test.mjs --url=ws://127.0.0.1:7300/ws --bots=200 # 對已在跑的伺服器
```

壓測參數：`--bots`、`--duration`（秒）、`--warmup`（秒）、`--spread`（出生半徑 m）、`--ramp`（每秒新增連線）、`--json`。
機器人每 tick 送隨機方向（1–3 秒換一次、15% 停下、偶爾御劍），每 2 秒 ping。自動啟動時伺服器設成單一分線
（`LINE_CAPACITY ≥ bots`），量的是單線極限。

## 6. 壓測結果（2026-12-02，雲端開發容器 4 vCPU，Node 22，伺服器與機器人同機走 loopback）

| 情境 | tick p50 | tick p99 | tick max | 伺服器 CPU（單核） | 下行 / 客戶端 | 上行 / 客戶端 | 每快照變化實體 |
|---|---|---|---|---|---|---|---|
| 200 人，散布 300 m | 1.9–2.0 ms | 3.4–6.5 ms | 4.6–7.1 ms | 11% | 6.1–6.3 KB/s | 1.7 KB/s | 6–7 |
| 500 人，散布 300 m | 6.0–6.3 ms | 10.0–12.6 ms | 11.9–15.2 ms | 27–30% | 11.9–12.3 KB/s | 1.7 KB/s | 16–17 |
| 500 人，擠在 30 m 內（最壞） | 15.2 ms | 23.7 ms | 31.4 ms | 59% | 47.3 KB/s | 1.7 KB/s | 78.9（上限 96） |

範圍是多次執行的結果；容器同時有其他成員的行程在跑，p99 會浮動。
tick 預算 33.3 ms。三個情境都沒有斷線、沒有輸入溢出、沒有快照因塞車被跳過、沒有 tick 超時。

解讀：

- 單一 Node 行程、單一分線撐得住 500 名活躍玩家，一般分布只用三成 tick 預算；一台機器可以跑多個分線行程，
  符合「區服數百到數千人」的規劃。
- CPU 剖析：一般分布時約 50% 花在 `writev`（每則 WebSocket 訊框一次系統呼叫；loopback 會把接收端的工作也算進來，
  實際網卡上較低），約 20% 在 JSON 編碼（已加 view 片段快取）。擁擠時 AOI 重算佔約 30%。
- 擁擠場景的瓶頸是頻寬與 AOI：47 KB/s/人對手機網路偏高。建議：熱門地圖把 `LINE_CAPACITY` 設在 250–300，讓分線分流；
  之後換二進位 codec（每實體約 12 B，對比 JSON 約 35 B）；AOI 改低頻重算；必要時換 uWebSockets.js（D-016 已預留）。

## 7. 拆分路線

- 閘道與分線拆成不同行程：`Gateway.enter` 改成向分線目錄（Redis）要分線位址，`ClientSink` 換成跨行程通道。
- 副本 / PvP 房間：同一個 `ZoneRoom` 介面，按需建立、結束回收。
- 續連 session 移到 Redis，讓重連可以落在另一個閘道。
