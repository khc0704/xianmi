# 網路同步（netcode）

> 負責：後端 #1。程式：`packages/shared/src/protocol/`（協議）、`apps/server/src/`（權威伺服器，結構見
> [server.md](server.md)）、`apps/client/src/net/`（客戶端網路層）。架構原則見 `architecture.md` §6、§7；戰鬥模擬見
> [combat-sim.md](combat-sim.md)。

## 1. 原則

- **伺服器權威**：每條分線（`ZoneRoom`）跑一份共用戰鬥模擬 `stepCombat`，它是位置、HP、冷卻、命中、死亡的唯一來源。
  客戶端只送「意圖」（移動軸、瞄準、按鍵、看到的 tick），不送位置、傷害或結果。
- **同一份模擬**：客戶端預測移動時跑同一個 `stepMovement`，吃**完全相同**的輸入值（§5），沒有外力時位元級一致。
- **戰鬥結果不預測**：命中、傷害、擊殺只由伺服器決定，以事件回傳（§8）。客戶端可以在按下時立刻播出手動作（純視覺）。
- **協議與編碼分離**：遊戲程式只看 `messages.ts` 的語意型別；線上格式由 `Codec` 決定（D-017）。
- **ID 全域唯一**（D-006）：玩家 `pl_<ULID>`，怪物 `<房間 id>:<n>`（模擬的 `idPrefix` = 房間 id）。`h`（handle）只是
  單一分線內的 u16，用來壓縮封包；事件裡的參與者一律是 handle，0 = 不明。

## 2. 訊息（協議 v4，`PROTOCOL_VERSION = 4`）

### 客戶端 → 伺服器（C2S）

| `t` | 欄位 | 說明 |
|---|---|---|
| `hello` | `v`、`name`（1–16 code points）、`resume?`（32 hex） | 連線後第一則，且只能一則 |
| `input` | `seq` 嚴格遞增、`mx` `mz` ∈ [−127, 127]、`fl` 御劍切換；`ax` `az` ∈ [−127, 127]（瞄準，**必須成對**，都是 0 時省略）；`b` 按鍵位元 [1, 15]（0 時省略）；`vt` 看到的遠端 tick（整數 ≥ 0，可省略） | 每個模擬 tick 一則 |
| `ping` | `id`、`ct` | 時鐘同步 |
| `auto` | `on`（boolean，沒有其他欄位） | 開 / 關自己角色的伺服器挂機（§18） |

按鍵位元：`attack = 1`、`skill1 = 2`、`skill2 = 4`、`dodge = 8`（`COMBAT_BUTTONS` 的順序）。

### 伺服器 → 客戶端（S2C）

| `t` | 欄位 | 說明 |
|---|---|---|
| `welcome` | `id` `h` `zone` `line` `tickRate` `snapshotRate` `tick` `time` `state`（`MovementState`）`resume` `aoiEnter` `aoiLeave`、`pvp?`（`'duel' \| 'teams'`）、`faction?` | 握手完成 |
| `snap` | `tick`、`ack`、`you`（`SelfView`）、`ents`（有變的移動 view，依 handle 排序）、`cs`（有變的戰鬥 view）、`ev`（戰鬥事件）、`rt?`（更新頻率變更，§7）、`lv?`（離開視野的 handle，遞增排序）、`en?`（進入視野的實體：`id` `kind` `team` `name` `faction?` `view` `combat`） | 快照；`lv` / `en` 空的時候省略 |
| `pong` / `error` | 同 v1 | |

- `EntityView`：`h x z altitude facing mode vx vz`（位置 1 cm、朝向 0.01 rad、速度 0.1 m/s）。
- `CombatView`：`h hp maxHp action skillId? as marks poise? maxPoise? telegraph?`。
  - `as` = 目前動作開始的 tick（房間 tick）。`actionTime`、`skillPhase`、無敵幀、預警剩餘時間都由 `as` 推得
    （`combatFieldsAt(view, tick)`），所以施法中的 view **不會每 tick 變**，只有動作切換、HP、印記、韌性變化時才送。
  - `poise` 量化 0.1；`telegraph = { shape, ticks }`（形狀量化 1 cm / 0.001 rad，`ticks` = 預警總長）。
- `SelfView`（`you`）：`state`（完整、**未量化**的 `MovementState`）、`combat`（`CombatView`）、`cooldowns`
  （四個按鍵的剩餘 tick；客戶端用 `cooldownSecondsAt` 換成秒並在快照之間倒數）。只有自己看得到冷卻。
  `auto?`：挂機開著時為 `true`，關著時省略。
- `NetEvent`：與模擬的 `CombatEvent` 一一對應，參與者換成 handle、時間換成 tick（`stun.ticks`、`telegraph.ticks`），
  位置 1 cm、方向 0.001、擊退 1 cm。`fromNetEvent(e, idOf)` 還原成 `CombatEvent`，遊戲端的 VFX / SFX / 打擊感 / 飄字
  可以原封不動使用。

新增 `ActionState`、`EntityKind`、事件型別等，`messages.ts` 的編譯期檢查（`_All*Covered`）會失敗，提醒補上清單。

v4（D-045 的升版規則）：v3 的獨立 `enter` / `leave` 訊息併入 `snap.en` / `snap.lv`，**每位觀察者每則快照恰好一個訊框**
（一次 `writev`）。v3 在青雲台 200 人時因為 AOI 上限造成的進出抖動，平均每則快照要送約 1.9 個訊框。

### 順序保證

- 客戶端處理一則 `snap` 的順序：`lv` → `en` → `ev` → `ents` / `cs` / `rt`（與 v3 的 `leave` → `enter` → `snap` 相同語意）。
  `snap.ents` / `snap.cs` 只提到目前視野內的 handle；同一則快照的 `en` 已帶完整 view，所以剛進入的實體不會同時出現在 `ents`。
- 事件的 handle 在送出當下有效；同一則 `snap` 裡可能出現同時在 `lv` 的 handle（例如怪物死亡事件與屍體移除同 tick），
  客戶端要等到繪製時間到達該快照的 tick 才丟掉對應。
- handle 釋放後隔 300 tick 才重用。

### 關閉碼

同 v1：4000 Shutdown、4001 VersionMismatch（不重連）、4002 Replaced（不重連）、4003 PolicyViolation（不重連）、
4004 RateLimited、4005 HandshakeTimeout、4006 ServerFull、4007 IdleTimeout、4008 SlowConsumer、1009 訊框過大。

## 3. Tick 對應

- 模擬自己的 tick 從 0 開始；房間 tick 從開線時的世界 tick 開始。`tickOffset = 房間起始 tick + 1`。
- 房間 tick T 的那一步：模擬 `now = T − tickOffset`，事件的 `tick` 是 `now`，轉成線上格式時加回 offset ⇒ **事件 tick = T**。
- 快照 tick T 回報的是「第 T 步之後的狀態」，也就是事件 tick T 的狀態（模擬的 history 也記在 `now` 下）。
- 兩個 step 之間生成的實體（`spawnPlayer` / `spawnEnemy`），`spawn` 事件帶下一步的 tick。
- `viewTick`（線上 `vt`）用房間 tick；伺服器減去 offset 交給模擬（§9）。

## 4. Codec

兩種 codec 實作同一個 `Codec` 介面，語意完全相同（同一組 round-trip 測試）。客戶端預設二進位；JSON 留給除錯。
伺服器依**第一則訊框的類型**決定這條連線的 codec（文字 = JSON、二進位 = binary），`WIRE_CODECS` 限制可接受的種類
（預設兩種都收）。之後訊框類型不符記違規。

### 二進位（`binary.ts`，預設）

- 第一個 byte 是訊息類型：C2S `1 hello`、`2 input`、`3 ping`、`4 auto`；S2C `16 welcome`、`17 snap`、`20 pong`、
  `21 error`。`18`、`19`（v3 的 `enter` / `leave`）已停用，解碼器視為未知類型拒絕。`hello` / `welcome` / `error` 很少送，內容是 UTF-8 JSON（上限 4 KB）。
- 整數用 LEB128 varint（最多 8 bytes、≤ 2⁵³、拒絕非最短編碼），有號數用 zigzag；固定寬度欄位 little-endian。
- 量化值以整數送：位置 / 高度 1 cm、朝向 0.01 rad、速度 0.1 m/s、韌性 0.1、方向與形狀角度 0.001、距離 1 cm
  （`VIEW_PRECISION`，與 `quantizeView` 相同，所以解碼結果與 JSON 完全相等）。HP、傷害等「stat」：非負整數送 `2n`，
  其他值送 `1` + f64。
- `you.state` 送 f64（預測要位元一致）。
- 列舉（模式、動作、種類、陣營、元素、份量、形狀、事件類型、技能）送 u8 索引。技能表是 `SKILLS` 的 id 排序後的
  `WIRE_SKILL_IDS`；**任何列舉或技能表變動都要升 `PROTOCOL_VERSION`**（`binary.test.ts` 釘住了目前的技能表）。
- 版面：
  - view：`zz(handle − 前一個 handle)` + `zz(x) zz(z) zz(alt) zz(facing) u8 mode zz(vx) zz(vz)`；移動中的實體約 11–14 B。
  - 戰鬥 view：`uv h, stat hp, stat maxHp, u8 action, u8 flags, [u8 skill], zz as, uv marks, [poise], [maxPoise], [shape, uv ticks]`。
  - 事件：`u8 type, zz(snapTick − tick)` + 依類型的欄位（`writeEventTail`）。
  - `snap`：`uv tick, zz ack, you, uv n, views…, uv n, 戰鬥 view…, uv n, 事件…, uv n, (zz Δh, u8 every)…,
    uv n, (zz Δh)…（lv）, uv n, enter…（en）`。
  - enter：`str id, u8 kind, u8 team, str name, uv h, view 本體, 戰鬥 view 本體, u8 有無陣營, [str faction]`。
  - `input`：`u8 flags(fl|aim|b|vt), uv seq, i8 mx, i8 mz, [i8 ax, i8 az], [u8 b], [uv vt]`：10–14 B（JSON 約 90 B）。
- 片段快取與 JSON 相同：view、戰鬥 view、事件尾段各編碼一次，所有觀察者共用 bytes。
- 訊框 slab：`encode` 回傳的訊框從 64 KB 的 `ArrayBuffer` 切出（> 8 KB 的訊框另外配置），呼叫端擁有那段 bytes，之後的編碼
  **不會覆寫**（`ws` 在背壓時會持有訊框直到寫出）。代價是只要 slab 裡還有一個訊框被持有，整塊 64 KB 就不會回收。
  這讓每個訊框不再各自配置一個 `ArrayBuffer`（伺服器每秒約 3000 個），減少年輕代 GC。
- 解碼嚴格：讀超過尾端、多餘的尾端 bytes、未知類型、列舉越界、未知旗標位元、計數超過上限或超過剩餘 bytes、
  無效 UTF-8（過長、代理字元、截斷）一律回傳 `undefined`（閘道記違規），絕不丟例外；之後照樣經過 `validateC2S` /
  `validateS2C` 檢查值域。`binary.test.ts` 以 2 萬個隨機訊框與 3 萬個突變的合法訊框做模糊測試。

### JSON（`codec.ts`，除錯用）

- 熱路徑打包成 tuple；trailing `null` 省略：
  - view：`[h, x, z, altitude, facing, modeIndex, vx, vz]`
  - 戰鬥 view：`[h, hp, maxHp, actionIndex, skillId | 0, as, marks, poise, maxPoise, [shape, ticks]]`（7–10 項）
  - 形狀：`[0, x, z, r]`、`[1, x, z, facing, r, angle]`、`[2, x, z, facing, length, width]`
  - `you`：`[[x, z, altitude, facing, modeIndex, vx, vz, vy, modeTime], 戰鬥 view, [attack, skill1, skill2, dodge], auto?]`
    （`auto` 開著時為 1，關著時省略整項）
  - `en` 項目：`[id, kindIndex, teamIndex, name, view, 戰鬥 view, faction?]`
  - 事件：`[typeIndex, snapTick − tick, ...欄位]`（欄位順序見 `codec.ts` 的 `EVENT_FIELDS`）
  - `rt`：`[[h, every], …]`、`lv`：`[h, …]`、`en`：`[enter 項目, …]`，空的時候省略
- 片段快取（`WeakMap`）：每個 view / 戰鬥 view 物件只編碼一次；事件的尾段也只編碼一次，`dt` 依快照計算。所以這些物件都是
  `readonly`，伺服器變化時建立新物件。
- `decode` 只做結構解析，**一定**要再經過 `validateC2S` / `validateS2C`（嚴格欄位集合、範圍、已知技能 id、事件 tick
  ≤ 快照 tick）。

## 5. 輸入

- 客戶端每 tick 送一則；伺服器每 tick **只套用一則**（反加速的核心）。
- 移動：軸量化成 i8；伺服器把 `decodeInput(msg).move` 交給模擬（模擬的 `readIntent` 與 `stepMovement` 各 sanitize 一次），
  客戶端預測用 `wireMovementInput(raw)`（同樣兩次），位元一致。**一定送原始輸入**，只量化一次。
- 瞄準：`encodeInput` 先把向量除以最大分量（模擬也這樣正規化）再量化，精度約 0.5°；非有限值視為 0；伺服器端由模擬正規化。
- 按鍵：**邊緣觸發**，按下的那個 tick 送一次。模擬自己有 5 tick 緩衝與冷卻，所以狂送按鍵最多讓緩衝一直滿著，不會更快。
- 佇列（上限 8）：
  - 缺輸入：重複上一則的移動 × 0.7ᵏ（最多 4 tick），**不重複按鍵、瞄準、御劍切換**；`viewTick` 照抄上一則。
  - 溢出 / 漂移修正丟掉的輸入：御劍切換以 XOR、按鍵以 OR 併入下一則；若下一則沒有瞄準，帶上被丟那則的瞄準。
  - `seq` 必須嚴格遞增，否則記違規。
- 速率監測：3 秒內收到超過 `3 × 30 × 1.25 + 20` 則輸入記一次違規（閘道的 token bucket 另外擋洪水）。

## 6. 戰鬥 view 的複製

- 伺服器每 tick 從模擬讀出所有實體（`getEntities`），對每個實體做量化 view 與 `combatViewOf(h, view, T)`，和上一份不同才換
  新物件並記下變化 tick。快照只送「上次快照之後變過的」。
- 客戶端用 `combatFieldsAt(view, renderTick)` 還原 `CombatEntityView` 的欄位：`actionTime = (tick − as) / 30`、
  `skillPhase`（技能表）、`invulnerable`（技能的無敵幀）、`telegraph.remaining`（≤ 0 時移除）。
- 怪物由伺服器生成時（刷怪），房間同步建立 replica；模擬移除屍體（死後 30 tick）時，房間釋放 handle、通知刷怪器，
  觀察者在下一則快照的 `lv` 收到。

## 7. AOI 與依距離的更新頻率

- 均勻網格，格子大小 = 離開半徑；進入 60 m、離開 70 m（遲滯）；每位玩家最多 96 個實體（取最近的）。
- 玩家與怪物都在同一個網格裡。AOI 在每次送快照時重算。
- **上限的遲滯**：候選超過上限時，已在視野內的實體以距離平方 × 0.8（`AOI_CAP_KEEP_D2`，約距離 × 0.89）參與「取最近」，
  新來的要明顯更近才擠得掉它。沒有這個時，擁擠處的實體在第 96 名附近來回進出，每次進入都要送完整的 enter（約 40 B）；
  青雲台 200 人的進出量從每則快照 1.2 次降到 0.8 次。更新頻率分級仍用真實距離。
- **更新頻率**（只影響移動 view；戰鬥 view 與事件永遠立即送）：對每位觀察者，每個可見實體依距離分級：
  - ≤ 20 m：每則快照（`every = 1`，15 Hz）；20–40 m：每 2 則（7.5 Hz）；> 40 m：每 3 則（5 Hz）。
  - 往遠的一級移動要多走 2 m 才降級（遲滯）。`AOI_NEAR_RADIUS` / `AOI_MID_RADIUS` / `AOI_MID_EVERY` / `AOI_FAR_EVERY`
    可調，兩個 `EVERY` 設 1 即關閉。
  - 等級改變時，該則快照的 `rt` 帶 `{ h, every }`（新進入的實體預設 1，同一則快照就會宣告）。
  - 輪到與否由共用函式 `isUpdateDue(snapTick, ticksPerSnapshot, h, every)` 決定：`(floor(snapTick / ticksPerSnapshot) + h) % every === 0`。
    每位觀察者的快照 tick 相差固定的 `ticksPerSnapshot`，所以每 `every` 則快照恰好輪到一次；以 handle 錯開，避免同一則快照擠滿。
  - 伺服器記錄每個 (觀察者, 實體) 最後送出 view 的 tick；輪到且之後有變才送。
- **客戶端的意義**：快照沒提到某實體時，若這則快照輪到它 → 「沒變」（插入停住的樣本）；沒輪到 → 「這次沒送」
  （不插樣本，內插直接跨過）。`zone-room.test.ts` 驗證客戶端保留的每個樣本都等於該 tick 的真實狀態。

## 8. 戰鬥事件

- 每一步的事件轉成 `NetEvent` 後，連同參與者與位置存進 `EventLog`（保留 30 tick），在每位玩家的快照時取出
  `tick > 上次送出事件的 tick` 的部分，**批次放進 `snap.ev`**（15 Hz，每則快照帶兩個 tick 的事件）。
- 路由規則（任一成立就送）：事件的參與者是觀察者本人；參與者在觀察者「這次或上次」的可見集合裡；事件位置在進入半徑內。
  「上次」讓剛離開視野的實體的死亡事件仍送得到。
- 每位觀察者每個事件只會收到一次。事件不受更新頻率影響（遠處實體的事件比它的動作最多早 4 tick 放出，見 §12）。塞車跳過快照超過 30 tick 的客戶端會漏掉中間的事件（狀態仍由 view 補齊）。
- 客戶端釋放時機（`NetSession`）：
  - 主角是自己的事件（自己的命中、自己的施法、自己的生成 / 死亡 …；`primaryActor`）**收到就放出**，打擊回饋不等內插延遲。
  - 其他事件放進 `EventQueue`，等繪製時間 `renderTick ≥ 事件 tick` 才放出，和內插的遠端動作對齊。
  - 同一幀放出的事件依 tick 排序。

## 9. 延遲補償（viewTick）

- 客戶端在每則輸入帶 `vt = floor(renderTick)`（遠端實體畫面上的 tick）。伺服器在套用時：
  1. 允許回溯量 `allowance = min(12, ceil((RTT + interp + 容忍) / 33.3) + 3)`。
     - RTT：閘道每 2 秒送一個帶 8 bytes 時間戳的 WebSocket ping，只接受與最後一次送出內容相同的 pong，EWMA（1/4）平滑，並同時
       估計抖動。量到之前用 1000 ms（即模擬上限 12 tick）。
     - interp：與客戶端相同的公式 `min(250, max(100, 快照間隔 + 2 × 抖動))`（`LAGCOMP_INTERP_MS` / `LAGCOMP_INTERP_MAX_MS`）。
     - 容忍 `LAGCOMP_TOLERANCE_MS` = 50 ms；+3 tick 是輸入佇列、`floor` 與快照相位。
  2. `vt` 早於 `T − allowance` 就夾到 `T − allowance`（計數 `lagcomp.clamped`），晚於 T 就夾到 T，再減 offset 交給模擬；
     模擬自己再夾一次 [now − 12, now]。
- 違規：收到時 `vt` 比目前 tick 新 3 tick 以上（誠實客戶端不可能看到未來）記一次違規（每連線每秒最多一次）。
- 比預期落後量多 15 tick 以上只計數（`input.viewtick_behind`）並寫 debug log，不算違規：伺服器卡頓或手機網路瞬斷時，
  誠實客戶端的輸入會成批晚到，`vt` 看起來落後很多；而落後的宣稱已被夾限，作弊拿不到額外回溯。
  （壓測實例：一次 1.9 s 的伺服器停頓讓 200 個機器人各記一次違規，改成計數後消失。）
- 缺輸入重複時沿用上一則的 `vt`。

例：RTT 20 ms、抖動小 → 回溯上限 9 tick（300 ms）而非 12；RTT 200 ms 以上才給滿 400 ms。

## 10. 速率

| 項目 | 值 |
|---|---|
| 模擬 tick | 30 Hz |
| 快照 | 每位玩家 15 Hz，依 handle 錯開相位；其中遠處實體的移動 view 7.5 / 5 Hz（§7） |
| 事件 | 隨快照批次送出（每則快照兩個 tick） |
| 客戶端 ping | 握手後 5 次（200 ms），之後每 2 秒；伺服器 RTT 探測每 2 秒 |

## 11. 客戶端預測（`Prediction`）

- 每 tick：依「最新權威戰鬥 view」決定這一步怎麼走（`Replay.step`），存下 `(seq, 輸入)`，送出輸入。
  - 自由狀態（idle / move）：`stepMovement`，與伺服器位元一致。
  - 技能中（`skillId` 有值）：`st = tick − as`，照技能表的 root motion 沿 `facing` 前進（上限 `maxRootMotionSpeed`）；
    `st ≥ durationTicks` 或「有轉向且 `st ≥ moveCancelFromTick`」時結束，之後回到自由移動（同一次重播內記住已結束）。
    方向由 `sin/cos(facing)` 重建，與伺服器差 < 1e-9 m。
  - 硬直 / 暈 / 倒地 / 死亡：原地，只套用自己被打時事件帶來的擊退（6 tick，權重 (6−k)/21，與模擬相同）。
  - 每步之後可套 `constrain(from, to)`（例如可走區域，見 §15）。
- 收到快照：丟掉 `seq ≤ ack` 的輸入，從 `you.state` 以第 T+1、T+2… tick 重播剩下的輸入；差距 > 1e-6 m 才算一次校正。
- 校正的視覺偏移（`renderOffset`）每 tick 以 80 ms 半衰期衰減，**直接加在 `frame.self.movement` 上**；> 4 m 視為瞬移不平滑。
- **不預測**：技能開始（要等伺服器確認，約一個 RTT）、被打硬直開始、敵人造成的位移。這些在下一個快照校正。

實測（`net-session.test.ts`，模擬網路，伺服器端是真正的戰鬥模擬）：RTT 120 ms 固定時 0 次校正並位元一致；抖動 80–200 ms
校正 < 1.5 m；站著放技能 / 閃避每次最多一次校正，停止後收斂到位元一致。

## 12. 遠端內插（`RemoteEntities`）

- 每個實體一串移動樣本與一串戰鬥 view 樣本。快照沒提到、且這則快照輪到它（§7 `isUpdateDue`）的已知實體加「維持」樣本，
  靜止後再起步不會被內插成滑動；沒輪到的不加，內插跨過那一段。
- 降頻的實體要晚一點畫，才永遠夾在兩個樣本之間：每個實體額外延遲 `(every − 1) × ticksPerSnapshot` tick
  （每 2 則 → 2 tick、每 3 則 → 4 tick）。延遲改變時以每次取樣 0.1 tick 的速度漸變（時間略快 / 略慢，不會跳）；
  剛進入視野就宣告的頻率直接套用。代價：遠處實體的事件（在全域繪製時間放出）最多比它的動作早 4 tick（133 ms）。
- 輸出 `RemoteView extends CombatEntityView`（加上 `handle`、`name`、`hostile`），可直接餵給 `EntityPresenter`。
  - 移動：兩個樣本之間線性內插；`modeTime` 由模式切換的 tick 推得；`vy` 不複製（0）。
  - 戰鬥：取 `tick ≤ renderTick` 的最新戰鬥 view，再 `combatFieldsAt(view, renderTick)`。
- 重生（同一個 handle 收到 `spawn` 事件）會切斷內插，不會從屍體位置滑到重生點。
- `hostile`：`areHostile(world, 自己, 對方)`，`world` 是依 `welcome.pvp` 建的空殼（只用到 `options.pvp`）。PvE 分線：只有怪物是敵對。
- 繪製時間：每呼叫一次 `tick()` 前進 1，再以 10%（每 tick 最多 ±0.25）追向
  `(伺服器時鐘 − RTT/2 − delay) / 33.3`；差 5 tick 以上直接跳。`delay = clamp(快照間隔 + 2 × 抖動, 100, 250) ms`。

## 13. 時鐘同步（`ClockSync`）

同 v1：pong 取 RTT 最小樣本的 offset，1% 速率追向目標，> 250 ms 直接跳；RTT / 抖動 EWMA。

## 14. 連線生命週期

1. 連線 → `hello` → `welcome`。
2. 斷線：閘道呼叫 `room.detach(id)`，**角色留在世界裡**（不動、會被打，防止斷線逃生或斷線回血），保留 `RESUME_GRACE_MS`。
3. 續連（`hello.resume`）：`room.attach(id, conn)`，同一個角色、同一個 HP 與位置；可見集合重置，所以下一則快照的 `en`
   帶回完整視野。
   token 每次換新；舊連線若還在，以 4002 踢掉。
4. 寬限期到了沒回來：`room.leave(id)`，觀察者在快照的 `lv` 收到。`RESUME_GRACE_MS = 0` 時斷線即離開。
5. 死亡：`RESPAWN_SECONDS`（預設 5 秒）後在出生區的安全點（附近 10 m 沒有活著的怪物，最多試 16 次）重生，HP 全滿，
   廣播 `spawn` 事件。

## 15. 防作弊（摘要，細節見 server.md）

- C2S 只有四種訊息，欄位集合完全相符；`b` ∈ [0, 15]、`ax`/`az` 必須成對、`vt` 為非負整數。
- 每 tick 只套用一則輸入；按鍵受模擬緩衝與冷卻限制；瞄準由模擬正規化；移動上限由模擬保證，閒置 / 移動中的玩家每 tick 再以
  `isWithinMovementBounds` 檢查。
- `viewTick` 依每連線 RTT 夾限；宣稱未來 tick 記違規，落後的只計數（§9）。
- 沒有任何輸入（或只有移動）的玩家打不到任何東西（測試 `a client without valid inputs cannot damage anything`）。
- 地面：模擬的可走區域（青雲台 `PLATEAU_WALKABLE`）擋住邊緣。空中：可走區域不管飛行，伺服器以「拴繩」補上——
  離出生點超過 `WORLD_RADIUS` 時把移動輸入改成朝內（客戶端會被校正）。

## 16. 接進遊戲（給總監 / 客戶端工程師）

對外只需要 `NetSession`（`import { NetSession } from '../net'`）：

| API | 何時 | 說明 |
|---|---|---|
| `new NetSession({ url, name, constrain?, codec? })`、`connect()` / `close()` | 啟動 / 結束 | 自動重連、續連；`codec` 預設 `binaryCodec`，除錯可傳 `jsonCodec` |
| `tick(input: ClientInput): NetFrame \| undefined` | 每個模擬 tick 一次 | 送輸入 + 預測 + 取樣遠端 + 放出事件；`undefined` = 尚未連上 |
| `NetFrame` | | `tick`（本地遞增）、`selfTick`、`renderTick`、`self`、`autoplay`、`remotes`、`views`（self + remotes）、`events`（`CombatEvent[]`） |
| `setAutoplay(on)`、`autoplay` | 挂機按鈕 | 送 `auto`；狀態以伺服器的 `you.auto` 為準（§18） |
| `client.on('welcome' \| 'status' \| …)`、`client.clock.rttMs`、`corrections` | | HUD / 除錯 |

接線步驟（`game.ts` / `main.ts`，不改戰鬥模組）：

```ts
// main.ts：有 ?server= 才連線，預設仍是單機
const serverUrl = new URLSearchParams(location.search).get('server');
const net = serverUrl ? new NetSession({ url: serverUrl, name: '散修' }) : undefined;
net?.connect();
net?.client.on('welcome', () => camera.snap());
const game = new Game({ ...deps, net });

// game.ts：GameDeps 加 `net?: NetSession`
private tick(): number {
  const net = this.deps.net;
  const frame = net?.tick({
    move: { moveX: this.moveX, moveZ: this.moveZ, toggleFlight: this.flightLatch.consume() },
    aimX: aim.x,                      // aimFor(net 的 self view)
    aimZ: aim.z,
    pressed: this.buttons.consume(),  // CombatButtonLatch：邊緣觸發，正好是協議要的
  });
  if (!frame) return this.localTick(); // 原本的 stepCombat 路徑

  this.playerId = frame.self.id;      // welcome 後是 pl_<ULID>
  this.presenter.afterTick(frame.views, frame.tick, frame.events);
  this.hitfeel.onTick(frame.events, frame.tick * MOVEMENT_DT, this.playerId);
  this.vfx.onEvents(frame.events, this.vfxContext);
  this.sfx.onEvents(frame.events, this.sfxContext);
  this.spawnCombatText(frame.events);
  // 線上模式：不跑本地刷怪器（伺服器刷怪）、不跑本地重生（伺服器 5 秒後重生）；
  // HUD 的 HP / 冷卻讀 frame.self；名牌顏色讀 RemoteView.hostile、名字讀 RemoteView.name。
  return frame.events.length;
}
// present()：renderTime 改用 (frame.tick - 1 + alpha) * MOVEMENT_DT；其餘不變。
```

需要客戶端工程師處理的地方：

1. **`EntityPresenter` 會把死掉的非本地實體列入 `retired`，之後同 id 的 view 都忽略**。線上的其他玩家死亡後會用同一個 id
   重生，必須改成：收到該 id 的 `spawn` 事件時把它從 `retired` 移除並 `resetHistory`（本地玩家已有 `resetHistory` 路徑）。
2. 線上模式的 `afterTick` tick 是 `frame.tick`（每次 `tick()` +1，連續），遠端實體的位置已經是內插後的值。
3. 可走區域：`NetSession` 傳 `constrain: (a, b) => keepOnWalkable(PLATEAU_WALKABLE, a, b, COMBAT.walkableEdgeMargin)`
   （`game/online.ts` 已接），貼邊時就不會被校正。
4. 出手動畫要「按下就播」可以在本地依 `pressed` 先播；伺服器確認的施法會在下一個快照帶回（`self.action/skillId`）。

本機測試：`pnpm dev:server`（port 7300）+ `pnpm dev`，開 `http://localhost:5173/?server=ws://localhost:7300/ws`。
多人冒煙測試（伺服器 + 機器人 + 一個真的 headless 客戶端）：`node scripts/mp-smoke.mjs`（server.md §5）。

**網路探針（測試用）**：頁面在建立 `NetSession` **之前**定義 `globalThis.__xianmiNetProbe = { frame(f) {…} }`
（常數 `NET_PROBE_GLOBAL`、型別 `NetProbe`，從 `net/index.ts` 匯出），`NetSession.tick` 每產生一個 `NetFrame` 就呼叫一次
`probe.frame(frame)`。沒定義時完全不影響（建構時讀一次，之後只是一個 `undefined` 檢查）。`mp-smoke.mjs` 用 Playwright 的
`addInitScript` 裝上它，從客戶端自己的網路層檢查看到的遠端實體與事件，不需要改 `game/`。
除錯想看明文封包：在建立 `NetSession` 的地方（`game/online.ts`）讀 `?codec=json`，傳 `codec: jsonCodec`
（`@xianmi/shared/protocol`）；伺服器預設兩種都收。協議升到 v3 後，舊的 dev server 要重開（否則 4001）。

## 17. 已知限制與下一步

- 技能開始不預測（約一個 RTT 才看到自己的施法位移）；若要預測，需要模擬提供「只算自己」的單實體步進。
- 飛行不受可走區域限制，只有伺服器的拴繩。
- 事件保留 30 tick；長時間塞車的客戶端會漏事件（狀態不會錯）。
- 傳輸是 TCP（WebSocket）；WebTransport 資料報時代要改成以 ack 為基準的差量。
- 頻寬（server.md §6）：二進位 + 依距離降頻後，青雲台 200 人約 10 KB/s/人（原 48）、散布地圖約 2 KB/s（原 7.3）。
  再往下：位置對上一則的差量（需每位觀察者的基準，會失去片段快取）。
- 擁擠時的 tick 成本：v4 已經每則快照一次 `writev`；剩下的大頭是每位客戶端一次的系統呼叫本身（server.md §6），
  要再降只能換傳輸層（uWebSockets.js，D-016）或把多個觀察者的送出批次化。
- 遠處實體的事件比它的內插動作最多早 4 tick（§12）。

## 18. 伺服器挂機（D-011 / D-023）

- 客戶端送 `{ t: 'auto', on }`。伺服器開啟時以角色**目前位置**為錨點、拴繩半徑取地圖設定（`ZoneDefinition.autoplayLeash`：
  青雲台 20 m、開放地圖 30 m），建立 `createAutoplay(...)`。客戶端不能指定錨點或半徑。
- 開著時，房間每 tick 用 `autoplay.decide(world, playerId)` 產生這位玩家的 `CombatInput`，取代客戶端輸入（仍套用飛行拴繩）。
  客戶端輸入照常從佇列取出（ack 照常前進），只用來判斷是否手動接管。
- 自動關閉：
  - 手動接管：取出的輸入有移動、任何按鍵或御劍切換。只有瞄準變化不算。
  - 死亡：同一個 step 的 `death` 事件。
  - 客戶端送 `on: false`。
  - 死亡中送 `on: true` 會被忽略（結果 `dead`）。
- 斷線保留期間挂機**繼續跑**（角色本來就留在世界裡）；續連後 `you.auto` 仍是 `true`。寬限期到就 `leave`，離線挂機收益是之後的事。
- 速率：每 3 秒最多 6 次切換，超過的不處理並記一次違規（`autoplay toggle rate`）。格式錯誤（缺 `on`、非 boolean、多欄位）
  由 `validateC2S` 擋下並記違規。
- 計數：`autoplay.on`、`autoplay.off_request` / `off_manual` / `off_death`、`autoplay.rate_limited`。
- 客戶端（`NetSession`）：`you.auto` 為真時，自己的角色改成和遠端一樣**內插權威狀態**（`renderTick` 取樣），不顯示預測；
  自己的事件也改在 render 時間放出，與動作對齊。預測照樣在背景跑，所以手動接管時從畫面位置平滑接回預測（校正偏移以 80 ms
  半衰期消失）。`frame.autoplay` 給 HUD 顯示。
