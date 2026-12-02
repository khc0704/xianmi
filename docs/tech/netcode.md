# 網路同步（netcode）

> 負責：後端 #1。程式：`packages/shared/src/protocol/`（協議）、`apps/server/src/`（權威伺服器，結構見
> [server.md](server.md)）、`apps/client/src/net/`（客戶端網路層）。架構原則見 `architecture.md` §6、§7。

## 1. 原則

- **伺服器權威**：位置只由伺服器上的共用 `stepMovement` 算出。客戶端只送「意圖」（輸入、ping），不送位置、速度或結果。
- **同一份模擬**：客戶端預測與伺服器權威跑同一個 `stepMovement`，而且吃**完全相同**的輸入值（見 §4），所以沒有外力時預測是位元級一致的。
- **協議與編碼分離**：遊戲程式只看 `messages.ts` 的語意型別；線上格式由 `Codec` 決定（現在是 JSON，之後換二進位不動遊戲程式，D-017）。
- **ID 全域唯一**（D-006）：實體 id 是 `pl_<ULID>` 字串。`h`（handle）只是**單一分線內**的小整數，用來壓縮封包。

## 2. 訊息

所有訊息都有標籤欄位 `t`。

### 客戶端 → 伺服器（C2S）

| `t` | 欄位 | 說明 |
|---|---|---|
| `hello` | `v` 協議版本、`name` 顯示名稱（1–16 code points，不可有控制 / 格式字元或首尾空白）、`resume?` 續連 token（32 hex） | 連線後第一則，且只能一則 |
| `input` | `seq` 嚴格遞增整數 [0, 2³¹−1]、`mx` `mz` 整數 [−127, 127]、`fl` 布林（本 tick 切換御劍） | 每個模擬 tick 一則 |
| `ping` | `id` 整數、`ct` 客戶端時間（ms） | 時鐘同步 |

### 伺服器 → 客戶端（S2C）

| `t` | 欄位 | 說明 |
|---|---|---|
| `welcome` | `id` `h` `zone` `line` `tickRate` `snapshotRate` `tick` `time`（伺服器時鐘 ms）`state`（完整 `MovementState`）`resume` `aoiEnter` `aoiLeave` | 握手完成 |
| `snap` | `tick`、`ack`（最後一個**已套用**的輸入 seq，−1 = 尚無）、`you`（自己的完整、精確 `MovementState`）、`ents`（AOI 內**自上次快照後有變化**的遠端實體 view） | 快照 |
| `enter` | `tick`、`ents[]`：`id` `kind` `name` `view` | 實體進入視野 |
| `leave` | `tick`、`hs[]` | 實體離開視野（或離開分線） |
| `pong` | `id`、`ct`（原樣回傳）、`st`（伺服器時鐘 ms） | |
| `error` | `code`（關閉碼）、`msg` | 緊接著關閉連線 |

遠端 view（`EntityView`）：`h x z altitude facing mode vx vz`，量化精度：位置 / 高度 1 cm、朝向 0.01 rad、速度 0.1 m/s。
自己的 `you` 永遠是**完整、未量化**的狀態，校正才能從它精確重算。

`MovementState` 若新增欄位或模式，`messages.ts` 的編譯期檢查（`_AllStateFieldsCovered` / `_AllModesCovered`）會失敗，
提醒把它加進 `MOVEMENT_STATE_FIELDS` / `MOVEMENT_MODES`。

### 順序保證

- 同一個 tick 內送給同一位玩家的順序固定為 `leave` → `enter` → `snap`。
- `snap.ents` 只會提到目前在視野內的 handle；沒出現在 `snap.ents` 的已知實體＝**沒有變化**（WebSocket 可靠且有序）。
- handle 釋放後要隔 300 tick（10 秒）才會重用，而且一定先 `leave` 再 `enter`。

### 關閉碼

| 碼 | 名稱 | 客戶端自動重連？ |
|---|---|---|
| 4000 | Shutdown | 是 |
| 4001 | VersionMismatch | **否**（需重新載入客戶端） |
| 4002 | Replaced（同一角色在別處續連） | **否** |
| 4003 | PolicyViolation（違規訊息太多 / 沒先 hello） | **否** |
| 4004 | RateLimited | 是（退避） |
| 4005 | HandshakeTimeout | 是 |
| 4006 | ServerFull | 是（退避） |
| 4007 | IdleTimeout | 是 |
| 4008 | SlowConsumer | 是 |
| 1009 | 訊框過大（`ws` 內建） | 是 |

## 3. Codec

- 介面：`Codec { name, frame: 'text' | 'binary', encode(msg), decode(data): unknown }`。`decode` 只做結構解析；**一定**要再經過
  `validateC2S` / `validateS2C`。
- JSON codec：一般 JSON，但熱路徑打包成 tuple：`snap.you` → `[x, z, altitude, facing, modeIndex, vx, vz, vy, modeTime]`；
  `snap.ents[i]` 與 `enter.ents[i].view` → `[h, x, z, altitude, facing, modeIndex, vx, vz]`。數字用 JSON 最短可還原表示，`you` 位元精確。
- 每個 `EntityView` 的 JSON 片段以物件為 key 快取（`WeakMap`），同一 tick 被多位觀察者看到時只編碼一次。因此 `EntityView`
  是 `readonly`，伺服器在 view 改變時建立**新物件**，絕不原地修改。
- 換二進位 codec：實作同一介面，`frame: 'binary'`，並遵守相同量化規則（輸入軸本來就是 i8、handle 是 u16）。

## 4. 輸入

- 客戶端每個模擬 tick（30 Hz）送一則 `input`。軸量化成 [−127, 127] 的整數。
- 伺服器模擬的輸入是 `simulatedInput(msg)` = 解碼 + `sanitizeMovementInput`。客戶端預測用 `wireMovementInput(raw)`，兩者
  數學上相同。**注意**：送出時一定送原始輸入，讓 `encodeMovementInput` 只量化一次。把已 sanitize 的輸入再量化一次，
  伺服器拿到的整數會不同（實測每次轉向後都會產生 1–4 cm 的校正）。
- 伺服器每位玩家有一個小佇列（上限 8）：**每 tick 只消耗一則**。這是反加速的核心：送得再快也只會塞滿佇列。
  - 缺輸入（封包晚到）：重複上一則的移動 × 0.7ᵏ，最多 4 tick，之後停下；御劍切換永不重複。
  - 溢出：丟最舊的一則。
  - 漂移：若 60 tick 內佇列從沒降到 2 以下（客戶端時鐘偏快），丟掉多餘的、只留 1 則緩衝，避免延遲越積越大。
  - 被丟掉的輸入若含御劍切換，以 XOR 併入下一則（兩次切換互相抵消，跟客戶端看到的一樣）。
  - `seq` 必須嚴格遞增，否則記違規（有序串流上只有偽造客戶端會重複）。

## 5. 速率

| 項目 | 值 |
|---|---|
| 模擬 tick | 30 Hz（`MOVEMENT.tickRate`，伺服器與客戶端相同） |
| 快照 | 每位玩家 15 Hz（`SNAPSHOT_RATE`，須整除 30）；依 handle 錯開相位，讓每個 tick 的快照工作量平均 |
| 伺服器時鐘 | tick k ⇔ 伺服器時間 k × 33.3 ms；跟不上時丟棄積壓並平移 epoch，對應關係不變 |
| Ping | 握手後立刻 5 次（間隔 200 ms），之後每 2 秒 |

## 6. AOI（視野）

- 均勻網格，格子大小 = 離開半徑，查詢最多 3×3 格。
- 進入半徑 60 m、離開半徑 70 m（遲滯，邊界來回走不會閃爍）。鏡頭可視範圍約 ±30 m，60 m 有餘裕。
- 每位玩家最多 96 個實體；超過時用 quickselect 取最近的 96 個。
- AOI 在每次送快照時重算。

## 7. 客戶端預測與校正（`Prediction`）

1. 每 tick：`state = stepMovement(state, wireMovementInput(raw))`，把 `(seq, 輸入)` 存進待確認佇列，送出 `input`。
2. 收到 `snap`：丟掉 `seq ≤ ack` 的輸入，從 `snap.you` 重新套用剩下的輸入，得到新的預測狀態。
3. 新舊預測的差就是**校正**。`NetSession` 在下一次 `tick()` 吸收它：`previous` 換成校正後的基準，差值加進 `renderOffset`
   （純視覺），讓畫面連續，之後以 80 ms 半衰期衰減到 0。差距超過 4 m 視為瞬移，不平滑。

實測（`net-session.test.ts`，模擬網路）：RTT 固定 120 ms 時 0 次校正，結束時與伺服器狀態位元相同；RTT 80–200 ms 抖動時
有小校正（< 1.5 m），停止輸入後收斂到位元相同；伺服器端外力 2 m 會在下一個快照校正，視覺偏移平滑消失。

## 8. 遠端實體內插（`RemoteEntities`）

- 每個實體存一串樣本 `(tick, view)`。快照沒提到的已知實體加一筆「維持」樣本（或延長上一筆），所以靜止後再起步不會被
  內插成緩慢滑動。
- 繪製時間 `renderTick = (伺服器時鐘 − RTT/2 − delay) / 33.3`，也就是「最新到達資料」往回 `delay`。
  `delay = max(100 ms, 快照間隔 + 2 × 抖動)`，上限 250 ms。
- 超過最新樣本時，用速度外插最多 3 tick（100 ms），之後停住。
- 朝向走最短弧；`mode` 取前一個樣本。
- `leave` 在繪製時間到達離開 tick 時才移除。

實測：30 ms 單程延遲與 60 ± 25 ms 抖動下，遠端位置與伺服器真實軌跡誤差 < 5 cm。

## 9. 時鐘同步（`ClockSync`）

- 每次 pong：`rtt = 收到 − 送出`，`offset = st + rtt/2 − 收到`。
- 保留最近 16 筆，取 **RTT 最小**的那筆的 offset（RTT 越小，誤差上界 ±rtt/2 越小）。
- 若新樣本與目前最佳樣本的誤差區間不重疊（|Δoffset| > (rtt₁ + rtt₂)/2），代表伺服器時鐘真的跳了，清掉舊樣本。
- 套用的 offset 以 1% 速率追向目標（時間不會倒流）；差距 > 250 ms 直接跳。
- RTT 與抖動用 RFC 6298 式的 EWMA（1/8、1/4）。

## 10. 連線生命週期

1. 連線 → `hello` → `welcome`（含續連 token）。
2. 斷線（非 §2 表中「否」的關閉碼）→ 以 500 ms × 2ⁿ（上限 10 s，±30% 抖動）退避重連，`hello` 帶 `resume`。
3. 伺服器在 30 秒內認得 token：同一個 id、同一個位置回到原分線。token 每次進入都會換新（只能用一次）。
   若舊連線還沒被偵測到斷線，舊連線會被 4002 踢掉，由新連線接手。

## 11. 防作弊與限流（摘要，細節見 server.md）

- 只有三種 C2S 訊息；欄位集合必須完全相符（多一個 `x` 也拒絕），數值必須有限、整數、在範圍內。
- 每 tick 只套用一則輸入；速度、高度上限由共用模擬保證，伺服器每 tick 再以 `isWithinMovementBounds` 檢查。
- 世界邊界：伺服器把位置夾在 ±2000 m 內（客戶端會被校正）。
- Token bucket 每連線 45 則/秒、突發 90；被丟掉的訊息累積分數 > 90 → 4004。格式錯誤、非法值、亂序 seq → 記違規，
  10 次（每 10 秒衰減 1）→ 4003。訊框 > 512 B → 1009。

## 12. 接進遊戲（給總監）

`apps/client/src/net/` 尚未接進遊戲。對外只需要 `NetSession`（`import { NetSession } from '../net'`）：

| API | 何時呼叫 | 說明 |
|---|---|---|
| `new NetSession({ url, name })`、`connect()` / `close()` | 啟動 / 結束 | 自動重連、續連 |
| `tick(input: MovementInput): MovementState \| undefined` | 每個模擬 tick 一次 | 送輸入 + 預測；`undefined` = 尚未連上，遊戲照舊跑本地模擬 |
| `previous` | `tick()` 之後 | 這個 tick 的起點（已含校正），與 `tick()` 的回傳值做 `interpolate(previous, curr, alpha)` |
| `update(frameDt)`、`renderOffset` | 每幀 | 校正的視覺偏移與衰減；繪製位置 = 內插結果 + `renderOffset` |
| `remoteViews(now?)` | 每幀 | 已內插的遠端實體：`id name kind x z altitude facing mode vx vz` |
| `client.on('welcome' \| 'status' \| …)` | | `welcome` 時 `camera.snap()`；`status`、`client.clock.rttMs`、`corrections` 可顯示在 HUD |

建議做法（M2 垂直切片：只同步移動，戰鬥仍是單機，之後由伺服器跑 `stepCombat`）：

```ts
// main.ts — 有 ?server= 才連線，預設仍是單機
const serverUrl = new URLSearchParams(location.search).get('server');
const net = serverUrl ? new NetSession({ url: serverUrl, name: '散修' }) : undefined;
net?.connect();
net?.client.on('welcome', () => camera.snap());
const game = new Game({ container, gfx, scene, scenery, camera, player, input, hud, quality, net });

// game.ts — GameDeps 新增 `net?: NetSession`
// tick()：照舊組出移動輸入，先問網路層
const move = { moveX: this.moveX, moveZ: this.moveZ, toggleFlight: this.flightLatch.consume() };
const predicted = this.deps.net?.tick(move);
if (predicted) {
  this.netPrev = this.deps.net!.previous!;
  this.netCurr = predicted; // 本地玩家的移動以預測為準，不再由本地 stepCombat 推進
} else {
  /* 原本的 stepCombat 路徑，用同一個 move */
}

// present()：
const net = this.deps.net;
if (net?.online && this.netCurr) {
  net.update(frameDt);
  const r = interpolate(this.netPrev, this.netCurr, this.clock.alpha); // game/sim-clock.ts
  const o = net.renderOffset;
  this.cameraTarget.set(r.x + o.x, r.altitude + o.altitude, r.z + o.z);
  player.root.position.copy(this.cameraTarget);
  player.root.rotation.y = r.facing;
  const seen = new Set<string>();
  for (const v of net.remoteViews()) {
    seen.add(v.id);
    let vis = this.remotes.get(v.id);
    if (!vis) {
      vis = createCultivator();
      scene.add(vis.root);
      this.remotes.set(v.id, vis);
    }
    vis.root.position.set(v.x, v.altitude, v.z);
    vis.root.rotation.y = v.facing;
    vis.update(frameDt, {
      speed01: Math.min(1, Math.hypot(v.vx, v.vz) / maxPlanarSpeed(v.altitude)),
      flying: v.mode !== 'ground',
    });
  }
  for (const [id, vis] of this.remotes) {
    if (!seen.has(id)) {
      scene.remove(vis.root);
      vis.dispose();
      this.remotes.delete(id);
    }
  }
}
```

本機測試：`pnpm dev:server`（port 7300）+ `pnpm dev`，開 `http://localhost:5173/?server=ws://localhost:7300/ws`；
開兩個分頁就能互相看到。手機在同一個區網用 `ws://<電腦 IP>:7300/ws`。

要讓戰鬥狀態下的移動也被校正，戰鬥模擬需要一個讓外部覆寫玩家 `MovementState` 的入口（例如
`setEntityMovement(world, id, state)`），這屬於戰鬥組的合約，需總監協調。

## 13. 已知限制與下一步

- 戰鬥尚未上網：協議之後要加技能輸入（`input` 新增 optional 欄位）與戰鬥事件訊息；伺服器跑 `stepCombat`。
- PvP 延遲補償（M3）需要輸入附帶客戶端的繪製 tick；`renderTick()` 已經算好，屆時放進 `input`。
- 傳輸是 TCP（WebSocket），封包遺失會造成短暫卡頓；WebTransport 資料報時代需要「以 ack 為基準的差量」取代目前的
  「上一個快照之後的變化」。
- AOI 可改成較低頻率重算（例如 5 Hz），差量快照仍維持 15 Hz，可省下擁擠場景約 20% CPU。
- 帳號系統上線前，`name` 由客戶端提供、續連 token 只存在記憶體。
