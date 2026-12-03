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
- 所有玩家可見文字走 `ui/strings.ts`（zh-Hant + en，`?lang=` 覆寫，否則依瀏覽器語言）。

## 音效整合

- 合約 `apps/client/src/audio/sfx.ts`（客戶端 #2 負責）：`createSfx()` → `unlock()`、`onEvents(events, ctx)`、`setMuted()`、`muted`。
- 第一個使用者手勢（pointerdown / touchend / keydown，捕獲階段）呼叫 `unlock()`；每 tick 呼叫 `onEvents`，
  `ctx = { listener: { x, z, yaw }, positionOf, self: playerId }`：`listener` 是玩家視覺位置、`yaw` 是鏡頭 yaw（目前固定 0），
  `positionOf` 給視覺（卡肉延遲後）位置，`self` 讓音效分辨「玩家自己」的受擊與閃避。
- `start()` 時呼叫 `startAmbience?.()`（解鎖前呼叫會被記住，解鎖後淡入）；`dispose()` 時 `stopAmbience?.()`。
- M 鍵切換靜音並存到 `localStorage['xianmi.muted']`。

## 開發掛勾 `window.__xianmi`（僅 dev）

- 讀：`state`、`ticks`、`frames`、`lastInput`、`cameraPosition`、`playerId`、`wave`、`aliveEnemies`、`pressed`（送進模擬的按鍵次數）、`eventCounts`、`muted`、`cameraZoom`、`cameraLookAt`、`online`、`entities()`（線上讀伺服器的 views）、`screenOf(id)`、`project(x, y, z)`（世界座標 → 螢幕像素）。
- 寫：`shake()`、`press(slot, n)`、`fake(kind, target?)`、`inject(events)`（假事件只走表現層，不改模擬狀態；`kill` 例外，會真的移除實體）。
