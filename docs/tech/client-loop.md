# 客戶端迴圈與戰鬥表現（`apps/client/src/game/`、`ui/`、`platform/`）

> 負責：客戶端 #1。卡肉細節見 `hit-feel.md`，輸入見 `input.md`。

## 固定步長與渲染時鐘

- `FixedStepClock`：真實幀時間進、整數個 30 Hz tick 出。單幀最多算 0.25 s、最多 5 個 tick；追不上時丟掉積壓（變慢動作，不會死亡螺旋）。
- 快照標記：`stepCombat` 之後世界代表時間 `world.tick × DT`，每個實體的 view 以這個 tick 存入 `EntityHistory`。
- 渲染時鐘 `T = (world.tick − 1 + alpha) × DT`：在最後兩個快照之間內插（固定一個 tick 的內插延遲）。
  每個實體再以自己的視覺時鐘（`T − lag`）取樣。
- 分頁隱藏時暫停；回來時重設累積器，不補跑。

## 每 tick 順序（`Game.tick`）

1. 玩家復活倒數（到時以同一個 id `spawnPlayer`，清空內插歷史，鏡頭 `snap()`）。
2. 組 `CombatInput`：移動（螢幕 → 世界）、瞄準（相對玩家模擬位置）、`CombatButtonLatch.consume()`、御劍鎖存。
3. `stepCombat` → 事件（開發模式附加 `__xianmi` 注入的假事件）。
4. `EntityPresenter.afterTick`（存快照、建立外觀、開始死亡）→ `HitFeel.onTick` → `vfx.onEvents` → `sfx.onEvents` → 傷害數字 → 競技場波次與死亡判定。

## 每幀順序（`Game.present`）

`input.poll` → tick 迴圈 → `hitfeel.advance(T)` → `presenter.render` → 鏡頭跟隨玩家的視覺位置 → `scenery.update(dt, camera.focus)`
→ `vfx.update(dt × hitfeel.timeScale)` → `gfx.render()` → DOM 覆蓋層（投影要用 render 後更新的相機矩陣）→ 觸控按鈕狀態 → 除錯 HUD
（`renderer.info` 每個動畫幀開頭重設，所以在 render 之後讀）。

- `camera.focus` 是相機實際跟隨的點（平滑後的玩家位置 + 前瞻，投影到地面），霧氣與花瓣以它為中心。

## 實體表現（`entities.ts`）

- 第一次出現在快照中就建立外觀：本地玩家沿用 `main.ts` 建好的角色，其他修士用 `createCultivator()`，怪物用 `createEnemyVisual(kind)`。
  game/ 不自己建立任何網格（場景沒有燈光，`MeshStandardMaterial` 會全黑）。
- 每幀把取樣結果餵成 `CombatAnimState`（`action`、`skillId`、`skillPhase`、`actionTime`、`hitFlash`、`thunderMarks`、`hp01`），
  `update(dt)` 的 dt 是該實體的視覺 dt（凍結時為 0）。
- 死亡：保留 `DEATH_LINGER` 1.4 s（模擬在 `corpseTicks` 1 s 後移除屍體），期間 `action = 'dead'`、`actionTime` 為死亡經過秒數；之後 dispose。
  沒有死亡事件就從世界消失的實體淡出 0.4 s。已退役的 id 不會被重建，集合每 tick 依世界內容修剪。

## 測試競技場（`arena.ts`，僅 M1 客戶端；M2 由伺服器負責生怪）

- 每波：小墨妖 5 + 波數（上限 8），7 隻以上分兩群；一隻石魈從與第一群不同的方向（相差 ≥ 60°）出現。
- 所有怪物距玩家 12–20 m，彼此間隔 ≥ 1.2 m，且只生在 `isLand` 為真的位置（離高原邊緣 > 2 m、不在溪流或湖中）。
  群中心找不到合格位置時改在整個環帶上找；仍找不到就少生（空波不顯示橫幅，2.5 s 後重試），絕不生在平台外。
- 開場 1.2 s 第一波；清空後 2.5 s 下一波。使用自己的 mulberry32（模擬有獨立的種子 RNG）。`?seed=` 可指定世界種子。
- 世界以 `walkable: PLATEAU_WALKABLE` 建立：地面實體由模擬保持在高原邊緣內（伺服器將執行同一份程式碼）。
  玩家出生/復活點 `PLAYER_SPAWN`（原點）。

## 模擬整合注意（docs/tech/combat-sim.md）

- view 就地更新，但 `movement` 每 tick 是新物件；`EntityHistory` 每 tick 複製 view（含 `movement`、`cooldowns`），內插不受影響。
- `inputs` 只放玩家：任何出現在 map 中的 id 都會被該輸入驅動並關閉 AI。
- 觸發雷爆的命中 `weight` 為 `'burst'`（最大卡肉），額外傷害只在 `thunderBurst.damage`（數字以「雷爆」樣式另外顯示）。
- 死亡怪物 30 tick 後被移除且沒有事件：表現層在死亡事件時就開始退場，移除只是確認。

## 鏡頭（`camera.ts`）

構圖、前瞻、戰鬥拉近、滾輪縮放的數值與理由見 `docs/tech/camera.md`。

- 固定 yaw；臨界阻尼彈簧精確步進（任何 dt 都穩定）。看向胸口高度，跟隨 85% 的飛行高度（其餘呈現「在高處」）。
- `focus`：地面上的跟隨點；`lookAt`：含高度的實際看向點。
- `game.ts` 每幀給提示：速度、飛行比例、瞄準前瞻（`aimLookAhead`）、是否交戰（10 m 內有活著的敵人）；視窗改變時呼叫 `setViewport(w, h)`；滾輪 → `zoomBy`。

## 線上模式（`?server=ws://host:7300/ws`，選用 `?name=`）

- `game/online.ts` 依網址建立 `NetSession`（`constrain` = 可走區域 `keepOnWalkable`）；沒有 `?server=` 時 `Game` 拿不到 `net`，完全是單機。
- `tick()`：`net.online` 時送輸入給 `net.tick()`，用回傳的 `NetFrame`（`views`、`events`、`self`）餵同一條表現管線
  （presenter → 卡肉 → 特效 → 音效 → 傷害數字）；還沒連上時走本地 `stepCombat`。有 `net` 時本地刷怪器停用、線上不跑本地重生。
- 玩家 id 換成伺服器的 `pl_<ULID>` 時換 `playerId`、音效 `self`、鏡頭 snap；`EntityPresenter` 丟掉舊的本地項目。
- 呈現 tick 在線上是 `frame.tick` 加一個偏移，確保切換或重連時呈現時間單調遞增。
- 同 id 重生：`spawn` 事件會把該 id 從 retired 移除並清空內插歷史（線上玩家死後以同 id 重生）。
- HUD 讀 `frame.self`；其他玩家顯示名牌（`RemoteView.name`），敵對與否用 `RemoteView.hostile`。
- `?codec=json` 改用 JSON 編碼（除錯用）；預設是二進位（協議 v3）。

### 連線狀態與離線退路（`linkState`，`game/online.ts`）

| 狀態 | 何時 | 遊戲怎麼跑 | 提示 `.xm-net-status` |
|---|---|---|---|
| `connecting` | 從沒連上過，正在連 | 本地世界（只有自己，不刷怪） | 連線中… |
| `reconnecting` | 第一次就連不上正在重試，或連上過後斷線 | 連上過：**凍結**最後一幀（不送輸入、不跑本地世界）；沒連上過：本地世界 | 重新連線中… |
| `online` | `net.online` | 伺服器權威 | 已連線（顯示 1.6 s 後隱藏） |
| `offline` | 斷線（含從沒連上）滿 6 s（`OFFLINE_FALLBACK_SECONDS`，以實際時間計）或被伺服器永久關閉（`closed`） | 退回單機：啟用本地刷怪器；若曾連上，在最後的位置以本地 id 重生 | 無法連線，改為單機 |

`NetClient` 在 `offline` 時仍在背景重連；一旦連上就切回 `online`（本地世界保留、凍結）。

### 挂機（T 鍵 / 手把 Back / 觸控 `.xm-auto-btn`）

- 線上：`net.setAutoplay(!frame.autoplay)`，狀態一律以 `frame.autoplay`（伺服器 `you.auto`）為準；伺服器規則見 netcode.md §18。
- 單機（含離線退路）：在本地跑同一份共用 `createAutoplay`（`game/autoplay.ts` 的 `LocalAutoplay`），錨點 = 開啟時的位置、
  拴繩 20 m（`LOCAL_AUTOPLAY_LEASH`，與伺服器青雲台設定相同）。規則與伺服器一致：任何移動 / 按鍵 / 御劍切換即手動接管而關閉，
  死亡關閉，死亡中無法開啟。單機挂機沒有收益問題（數值不會上傳），所以不限制。
- 連上過但正在重連（凍結）時按 T 不做事。
- 觸控按鈕在 pointerdown / pointerup / click 都 `stopPropagation`，所以不會被滑鼠層當成左鍵攻擊、也不會碰到搖桿。
- HUD：`.xm-auto-badge`（`.is-on`、`hidden`）內含 `.xm-auto-badge-label`（挂機中）與 `.xm-auto-badge-hint`（桌機「按 T 或移動即可接管」、
  觸控「移動或出招即可接管」）；關閉時提示「挂機結束」。

### 按下就播（`game/optimistic.ts`）

線上的技能開始要等伺服器確認（約一個 RTT）。`OptimisticActions` 在本地重現模擬的出手規則，判斷「伺服器收到這個按鍵時能不能出手」：

- 可出手：自己的權威 view（`combatFieldsAt` 推到預測 tick）是 idle / move，或目前動作已過 `cancelFromTick`；在地面；
  冷卻（伺服器 view 與本地預測的冷卻取較嚴者）已好；沒有硬直 / 暈 / 倒地 / 死亡。
- 技能選擇與模擬相同：普攻連段（`comboNext`，`durationTicks + comboWindowTicks` 內）、技能表 `kit`、5 tick 輸入緩衝（同一 tick
  多鍵時後者優先）、施放方向（瞄準 → 自動瞄準最近敵對 → 原朝向；閃避用移動方向）。
- 能出手 → 當下就把自己的 view 換成該技能（動作、階段、動作時間、朝向）並送出合成的 `skillStart` 給特效與音效（揮劍、衝刺、天雷蓄力）。
  傷害、命中、傷害數字、卡肉全部只吃伺服器事件。
- 伺服器的 `skillStart` 回聲（同技能、依序配對）只從特效 / 音效移除，事件統計照算；確認後繼續用本地時間軸播完這一招，避免動畫倒退。
- 未確認期限：`max(15 tick, 2 × RTT + 300 ms)`；逾期或伺服器 view 顯示被打斷 → 收回（動畫回到伺服器狀態、還原本地冷卻與連段）。
  期限後 30 tick 內才到的回聲仍會被吞掉，不會重播特效。
- 出手後到 `moveCancelFromTick` 前送給伺服器的移動輸入歸零（帶按鍵的那一 tick 除外）：伺服器在施法中本來就忽略移動，這樣本地預測
  不會在揮劍時滑步、確認後被拉回。
- 挂機中不預測（自己的角色是內插的權威狀態）。
- 冷卻顯示（觸控技能鈕、桌機技能列、雷勁條）取 `max(伺服器冷卻, 本地預測冷卻)`：按下那一幀就從滿格開始掃，
  不等回聲；收回時本地冷卻還原，掃描也跟著消失（`OptimisticActions.cooldowns(selfTick)`，`Game.controlCooldowns`）。
- 驗證：`optimistic.test.ts` 在零延遲下拿真正的 `stepCombat` 對照，連段、緩衝、冷卻、閃避、連打的出手 tick、技能與每 tick 冷卻剩餘完全一致。

### 位移預測（`game/predicted-motion.ts`）

`NetSession` 的預測只在伺服器快照帶回技能後才重放 root motion，所以驚雷步衝刺、閃避、普攻小踏步的身體會晚一個 RTT 才動，
接著被平滑偏移拉過去。`PredictedMotion` 讓身體跟動畫同時動：

- 每個預測出手（`OptimisticResult.started`）都在本地開一段 `Replay`（`net/prediction.ts`，與 `NetSession` 同一份 root motion /
  可走區域規則），用合成的 `CombatView { action, skillId, as = 出手 tick }`，從按鍵前的預測狀態、朝向 = 施放方向開始，
  每 tick 餵與送出相同的（線上量化過的）移動輸入。施法中又預測了下一招就接在同一條本地軌跡上。
- 這段期間畫面上的自己 = 本地軌跡 + 修正偏移；`NetSession` 的預測照跑（不知道這招）。
- 回聲確認（最後一招確認）或任何一招被收回時交還：把「本地軌跡 − 網路預測」加進修正偏移，所以確認時不跳；伺服器結果不同
  （牆、擺設、被擠開）或被收回時，以 80 ms 半衰期滑到權威位置。
- 平常（沒有本地軌跡）用 `net.predicted` + 自己的修正偏移：快照校正（`tick` 前後的預測差）加進偏移，超過 4 m 視為瞬移直接歸零。
  規則與 `NetSession.renderOffset` 相同，但由這裡統一管理，避免兩個偏移互相抵消。`NetFrame.self.movement`（含 `renderOffset`）只剩 HUD、退路位置等非畫面用途。
- 挂機中直接用 `frame.self.movement`（伺服器內插），`follow()` 記住它，關閉挂機時從那裡平滑接回。
- 驗證：`predicted-motion.test.ts` 用 `net/test-harness.ts` 的 `FakeServer`（真模擬）+ `NetSession`，在 0 ms 與 120 ms RTT 下
  比對每個快照 tick 畫面位置與權威位置（誤差 < 1 cm）、每幀位移不超過衝刺速度（確認時無跳動）；伺服器在衝刺後把人推回 0.8 m 時，
  每幀修正 < 0.3 m、最後收斂。

### HUD 字體預載（`ui/fonts.ts`）

啟動時 `document.fonts.load()` 預載 `Xianmi HUD Kai` 700（設計師依 `strings.ts` 切的子集字）與 Noto Serif TC latin 700 / 900，
文字是 `strings.ts` 全部字元加數字，第一個橫幅不會先閃後備字體。不預載 LXGW WenKai TC 全字型（約 1.1 MB 分段）。
`strings.ts` 新增字之後要重跑 `scripts/build-hud-font.mjs`（設計師負責）。

## 畫質分級（`platform/quality.ts`）

- 訊號：主要指標是否粗（觸控）、螢幕短邊、核心數、`deviceMemory`、DPR。未知訊號（Safari 隱藏記憶體）視為普通，不視為弱。
- 觸控裝置最高 `medium`（手機目標 30 fps、行動 GPU 會降頻）；手機上核心數沒參考價值（低階 Android 也是八核），以記憶體 ≤ 4 GB 判定低階。
- 像素比受分級預設與每級像素預算（百萬像素）限制，最低 0.75。`?quality=`、`?touch=1|0` 可覆寫。

## HUD 與介面

- 除錯面板（右上，` 鍵切換）：FPS、後端、畫質、模式、tick、位置、實體/怪物/波數/事件數、玩家動作、draw calls。
- 直式提示：手機直拿時頂端小條，數秒後淡出，從不擋輸入。
- 戰鬥 HUD（`combat-hud.ts`，樣式見 `ui.md`）：左上「氣血」分段紅條（受傷殘影停 0.4 s 後以 0.6/s 消退）與「雷勁」閃電線（天雷引充能）；
  怪物頭上血條只在受傷、有雷印或破防值減少時顯示（池化 24 個），石魈血條較寬、下方有破防條，三顆雷印菱形；
  中央橫幅（波次「墨妖來襲」、倒地「力竭」）與底部小提示（靜音）。
- 桌機技能列（`ui/skill-bar.ts`，設計師負責樣式）：非觸控裝置由 `createInput` 建立在 `#app` 下，`setCooldowns` / `setCombatEnabled` /
  `setFlightActive` 與觸控鈕一起轉送；`combat-hud.css` 的 `:has(> .xm-skillbar)` 讓血條自動抬到技能列上方。
- 所有玩家可見文字走 `ui/strings.ts`（zh-Hant + en，`?lang=` 覆寫，否則依瀏覽器語言）。

## 音效整合

- 合約 `apps/client/src/audio/sfx.ts`（客戶端 #2 負責）：`createSfx()` → `unlock()`、`onEvents(events, ctx)`、`setMuted()`、`muted`。
- 第一個使用者手勢（pointerdown / touchend / keydown，捕獲階段）呼叫 `unlock()`；每 tick 呼叫 `onEvents`，
  `ctx = { listener: { x, z, yaw }, positionOf, self: playerId }`：`listener` 是玩家視覺位置、`yaw` 是鏡頭 yaw（目前固定 0），
  `positionOf` 給視覺（卡肉延遲後）位置，`self` 讓音效分辨「玩家自己」的受擊與閃避。
- `start()` 時呼叫 `startAmbience?.()`（解鎖前呼叫會被記住，解鎖後淡入）；`dispose()` 時 `stopAmbience?.()`。
- M 鍵切換靜音並存到 `localStorage['xianmi.muted']`。

## 開發掛勾 `window.__xianmi`（僅 dev）

- 讀：`state`、`ticks`、`frames`、`lastInput`、`cameraPosition`、`playerId`、`wave`、`aliveEnemies`、`pressed`（送進模擬的按鍵次數）、`eventCounts`、`muted`、`cameraZoom`、`cameraLookAt`、`online`、`link`、`autoplay`、`optimistic`（predicted / confirmed / rejected 計數）、`presentedSelf`（畫面上自己的動作與 x / z）、`entities()`（線上讀伺服器的 views）、`screenOf(id)`、`project(x, y, z)`（世界座標 → 螢幕像素）。
- 寫：`shake()`、`press(slot, n)`、`toggleAutoplay()`、`fake(kind, target?)`、`inject(events)`（假事件只走表現層，不改模擬狀態；`kill` 例外，會真的移除實體）。
