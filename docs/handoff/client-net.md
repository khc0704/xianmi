# 交接：線上模式接線、挂機按鈕、按下就播、位移預測、連線提示、桌機技能列（客戶端 #1，M2）

> 接手者先讀本檔，再讀 `docs/tech/netcode.md` §11–§18（後端的接線指南）、`docs/tech/client-loop.md`「線上模式」。

## 目標

1. `?server=ws://host:7300/ws` 時改用伺服器權威的 `NetSession`；沒有這個參數時單機模式完全不變。（完成）
2. 第二輪：挂機開關（T / 觸控按鈕、HUD「挂機中」）、線上「按下就播」、連線狀態提示、HUD 字體預載。（完成，已上樣式）
3. 第三輪：D-049 用字「掛機」、冷卻掃描從預測出手開始、位移（衝刺）預測、touch-check 飛行放開改以模擬 tick 計時、
   桌機技能列接線（D-054）。（完成，見下方）

## 負責檔案

- `apps/client/src/game/online.ts`：`createNetSessionFromUrl()`（`?server=`、`?name=`、`?codec=json`）、`linkState()`。
- `apps/client/src/game/autoplay.ts`（新）：`LocalAutoplay`、`isManualControl`（單機挂機）。
- `apps/client/src/game/optimistic.ts`（新）：`OptimisticActions`（按下就播、預測冷卻 `cooldowns()`、`PredictedSkill` 結果）。
- `apps/client/src/game/predicted-motion.ts`（新，第三輪）：`PredictedMotion`（位移預測與自己的修正偏移）。
- `apps/client/src/game/game.ts`：`tickOnline` / `tickLocal` / `tickHold`、`updateLink`、`fallBackToLocal`、`toggleAutoplay`、`syncAutoplay`。
- `apps/client/src/game/entities.ts`、`dev-hook.ts`。
- `apps/client/src/input/{device,keyboard,gamepad,input,touch}.ts`：`autoplayPresses`、`InputFrame.toggleAutoplay`、`InputSource.setAutoplay`、觸控 `.xm-auto-btn`；
  `input.ts` 在非觸控裝置建立桌機技能列並轉送冷卻 / 戰鬥 / 御劍狀態（`ui/skill-bar.ts` 的樣式與 DOM 歸設計師）。
- `scripts/touch-check.mjs`：只改了兩個等待（`waitForTicks`）與開頁逾時。
- `apps/client/src/ui/combat-hud.ts`：名牌、`.xm-auto-badge`、`.xm-net-status`；`ui/strings.ts`；`ui/fonts.ts`（新）。
- `apps/client/src/main.ts`（總監檔，最小改動）：`const net = createNetSessionFromUrl(); net?.connect();`，`new Game({ …, net })`。

**不可編輯**：`src/net/**`（後端）、`packages/shared/src/combat/**`、`render/**`、`ui/*.css`、`input/touch.css`。

## 給 UI 設計師的 DOM（都沒有樣式，class 名稱固定）

- 觸控挂機鍵：`.xm-actions > .xm-auto-btn`（`role=button`、`aria-pressed`；開啟時 `.is-on`；按下時 `.is-pressed`），
  內容 `<span class="xm-seal">` 逐字 `<span>`（「挂機」），結構同 `.xm-flight`。位置請放在御劍印旁（目前沒樣式，會落在 `.xm-actions` 原點）。
- 挂機徽章：`.xm-chud > .xm-auto-badge`（`role=status`，開啟時 `.is-on`，關閉時 `hidden` 屬性）
  內含 `.xm-auto-badge-label.xm-title`（挂機中 / Auto-battle）與 `.xm-auto-badge-hint`（接管提示，桌機 / 觸控不同字）。
- 連線提示：`.xm-chud > .xm-net-status.is-connecting|is-reconnecting|is-online|is-offline`（`role=status`，隱藏用 `hidden` 屬性；
  `is-online` 只顯示 1.6 s）。若 CSS 設 `display`，請寫成 `:not([hidden])` 以免蓋掉 `hidden`。
- 挂機結束用既有的 `.xm-toast`。

## 已完成（2026-12-03 00:05 UTC）

- 有 `?server=` 才建立 `NetSession` 並 `connect()`；單機路徑（`tickLocal`）與原本完全相同。
- 每個模擬 tick：`net.online` 時走 `tickOnline`（送輸入 + 取 `NetFrame`），否則（尚未連上）走本地路徑；
  有 `net` 時本地刷怪器停用（伺服器刷怪），所以連線前只有自己一個人。
- `frame.self.id` 改變（welcome 後是 `pl_<ULID>`）→ `adoptPlayer`：換 `playerId`、音效 `self`、鏡頭 `snap()`。
- 呈現 tick：線上用 `frame.tick + 偏移`，保證從本地切到線上（或重連後 `frame.tick` 重來）時呈現時間單調遞增；`renderTime` 由它算。
- 線上不跑本地重生；自己死亡顯示「力竭」橫幅 4.6 s，伺服器 5 s 後重生（`spawn` 事件 → 歷史重設、鏡頭 snap）。
- HUD 讀 `frame.self`（HP、雷勁 = `self.cooldowns.skill2`、飛行/戰鬥鍵狀態）。
- 交戰判定（鏡頭拉近）線上用 `RemoteView.hostile` 且活著、10 m 內。
- 名牌：其他玩家永遠顯示名字（`RemoteView.name`），受傷 / 有雷印時才顯示血條；`is-hostile` / `is-friendly` 依 `RemoteView.hostile`。
- 驗證（`pnpm dev:server` + 凍結版 Vite 5202，兩個無頭頁面 Alpha / Beta，`?quality=low`）11 項全過：
  兩頁都拿到伺服器 id、互相看得到、A 本地預測移動、B 看到 A 移動、B 顯示 A 的名牌、看得到伺服器的怪、線上不跑本地刷怪、
  A 的攻擊回傳 `skillStart`、B 收到共享世界的事件、無頁面錯誤。截圖 `screenshots/ce-net-alpha.png`、`ce-net-beta.png`。
- 單機回歸（00:10 UTC，環境重啟後重跑）：桌機輸入檢查 8/8 過（左鍵攻擊、滑鼠地面瞄準、Q/E/Space、M 靜音切換兩次、無頁面錯誤）；
  戰鬥截圖 `screenshots/ce-m1-desktop-zh-Hant.png`：本地刷怪（spawn 7）、命中 18、死亡 5、破架、雷爆，無錯誤。
  `apps/client/src` 測試 15 檔 120 項全過；型別檢查乾淨。

## 已完成（第二輪，2026-12-03 02:20 UTC）

- 挂機：T（keydown，非 repeat）、手把 Back、觸控 `.xm-auto-btn`。線上呼叫 `net.setAutoplay()`、狀態讀 `frame.autoplay`；
  單機跑本地 `LocalAutoplay`（錨點 = 當下位置、拴繩 20 m、移動 / 按鍵 / 御劍即接管、死亡關閉）。HUD 徽章、關閉時提示「挂機結束」。
- 按下就播：`OptimisticActions`（規則見 client-loop.md「按下就播」）；零延遲對照真模擬的測試完全一致。
- 連線提示與退路：`linkState()`（connecting / reconnecting / online / offline）；連上過再斷線 → 凍結；斷 6 s 或永久關閉 → 單機退路（刷怪、本地重生）。
- 字體預載：`preloadHudFonts()` 只預載 `Xianmi HUD Kai` 700 + Noto Serif TC 700/900（依設計師要求拿掉 LXGW 全字型）。
- `?codec=json` 除錯旗標（預設二進位 v3）。
- 驗證（`pnpm dev:server` v3 + 凍結 Vite 5202，見下方「驗證紀錄」）。

## 驗證紀錄（02:35 UTC，協議 v3 伺服器重啟後、設計師樣式已上）

`scratchpad/auto-check.mjs all`：26 項 25 過。
- 線上 11 項中 10 過：
  - 點擊後本地立刻播揮劍（`optimistic` predicted 1 / confirmed 1 / rejected 0）。
  - T 開伺服器挂機、徽章「挂機中」、T 不算攻擊。
  - 挂機自己走動 8.6 m；附近沒有怪，所以沒有出招。
  - 按 W 接管：徽章消失，提示「挂機結束」。
  - 「已連線」提示正常，無頁面錯誤。
  - 唯一沒過的是「第一次取樣應為連線中」：無頭頁面啟動超過 6 s，第一次取樣時已進單機退路，之後自動切回線上。這是測試時機問題，不是功能錯誤。
- 單機 5 項、觸控 6 項、退路 4 項全過。
- 截圖：`screenshots/ce-auto-online.png`、`ce-auto-offline.png`、`ce-auto-mobile.png`（設計師的挂機印與徽章）、`ce-net-offline-fallback.png`。
- `pnpm build` 02:20 通過；`pnpm typecheck` 全綠、`pnpm test` 38 檔 441 項全過（02:45 重跑）。
- `arena.test.ts` 出生點測試改成分項檢查：在陸地上、離邊緣 > 8 m、離水 > 2 m、離擺設 > 1.5 m。
  原本寫成 `isLand(0, 0, 8)`，技術美術把鼎放在出生點旁 2.2 m（出生點構圖任務）後就不成立了。
- `scripts/touch-check.mjs` 跑兩次都是 36 項 35 過，沒過的是「放開搖桿後 1.2 s 內飛行速度歸零」。
  另用 `scratchpad/fly-release.mjs` 單獨重現：放開後約 0.6 s 歸零。原因是機器負載高、約 2 fps，`maxFrameDt = 0.25` 讓模擬時間只有實際時間的一半，
  跟本任務無關（移動和搖桿都沒改）。

## 已完成（第三輪，2026-12-03 04:18 UTC）

- **D-049 用字**：`strings.ts` 三個字串改「掛機 / 掛機中 / 掛機結束」；`node scripts/build-hud-font.mjs` 重切子集字（161 字、32 656 B），
  `--check` 通過。文件裡的「挂」沒動（總監統一處理）。
- **預測冷卻**：`OptimisticActions.cooldowns(selfTick)` 給每個槽位本地預測的剩餘秒數；`Game.controlCooldowns` 取
  `max(伺服器, 預測)` 餵給觸控鈕、桌機技能列與雷勁條。收回時 `slotReady` 還原 → 掃描一起消失。`reset()` 會把未決預測標成收回。
- **位移預測**：`PredictedMotion`（規則見 client-loop.md「位移預測」）。每個預測出手跑一段本地 `Replay`，畫面跟著本地軌跡；
  確認或收回時把差距交給 80 ms 半衰期的修正偏移，不跳。`online.ts` 匯出 `walkableConstrain`，網路預測與本地軌跡用同一個限制。
- **touch-check**：「放開搖桿後停下」改成等 36 個模擬 tick（`waitForTicks`），不再用 1.2 s 實際時間。
  飛行放開到速度歸零只要 11 tick；在約 1 fps 的負載下 1.2 s 只夠 5 tick 左右，才會偶爾失敗。
  同樣原因的「合成觸控指標往左移」（按住 0.9 s → 按住 27 tick）一併改掉；開頁等第 5 幀的逾時 30 s → 90 s（負載下第 4 段直式頁面開不起來）。
- **桌機技能列（D-054）**：`createInput` 在非觸控時 `createSkillBar(container)`，轉送 `setCooldowns` / `setCombatEnabled` /
  `setFlightActive` / `dispose`。血條靠 `combat-hud.css` 的 `:has(> .xm-skillbar)` 自動抬高。
- 開發掛勾 `presentedSelf` 多了 `x`、`z`（畫面上自己的位置）。

## 驗證紀錄（第三輪）

- 單元測試：`optimistic.test.ts` 13 項（新增：零延遲對照真模擬時每 tick 冷卻剩餘完全相同；收回時冷卻歸零；確認標記）；
  `predicted-motion.test.ts`（新）7 項：`FakeServer` + `NetSession` 在 0 / 120 ms RTT 下每個快照 tick 畫面位置與權威位置差 < 1 cm、
  每幀位移 ≤ 1 m（衝刺速度，確認時不跳）、120 ms 時第 5 tick 已衝出 3 m（網路預測那時還不到 0.5 m）；伺服器在衝刺後推回 0.8 m 時
  每幀修正 < 0.3 m 並收斂；交還 / 收回 / 瞬移歸零的單元測試。
- `pnpm test` 39 檔 453 項全過；`pnpm typecheck` 全綠；`pnpm build` 通過（03:55 UTC，技能列接線之後重跑）。
- 實機（凍結 Vite 5202 + `scratchpad/ce1/lag-proxy.mjs` 每向 +60 ms = 120 ms RTT；機器負載高，頁面約 0.7–1 fps）：
  - 衝刺（桌機 Q）：共用伺服器 7300 與無刷怪伺服器 7310 各跑一次 `scratchpad/ce1/round3-check.mjs dash`，6 項全過。
    本地位置第一個取樣就 2.0 m、下一個 5.6 m，原本的網路畫面同時還是 0；確認後兩者相差 0.000 m；predicted 1 / confirmed 1 / rejected 0。
  - 觸控冷卻（`round3-check.mjs touch`）：掃描與預測在同一幀出現、早於伺服器確認、從滿格（`--cd` 1.000）開始；觸控掛機鍵顯示「掛機」。
  - 觸控冷卻截圖要用 `scale: 'css'`：這種負載下全解析度截圖要 9–10 s，冷卻早就跑完了。
- 桌機技能列（`scratchpad/ce1/skillbar-check.mjs`，1280×720）：單機 9 項、線上（120 ms RTT）10 項全過。
  技能列在血條下方（血條 bottom 610 px、技能列 top 640 px，血條由 CSS 自動抬高）、桌機沒有觸控層；Q 掃描從滿格開始並逐幀下降；
  線上時掃描與預測出手同一幀出現，比伺服器回聲早 3 幀；E 顯示 10 秒；F 御劍後御劍格 `.is-airborne`、戰鬥格變暗，再按 F 落地後恢復。
- `scripts/touch-check.mjs`（04:18 UTC）：36 / 36 全過（「放開搖桿後停下」、「合成觸控指標往左移」都改等 tick 後通過；
  改前同一輪曾 35 / 36，失敗的就是後者 Δx −0.58）。
- 截圖：`screenshots/ce-desktop-skillbar.png`（桌機技能列，Q / E 冷卻中）、`ce-desktop-skillbar-flight.png`（御劍中）、
  `ce-desktop-skillbar-online.png`（線上桌機）、`ce-dash-online.png`（無刷怪伺服器，衝刺中）、`ce-dash-online-crowd.png`（共用伺服器，石魈旁衝刺）、
  `ce-touch-cooldown.png`（線上觸控，天雷引冷卻 4 s、掛機鍵）。

## 下一步

1. 開發掛勾的 `fake()` 仍用本地世界找目標，線上只適合 `inject()`。
2. 可考慮把位移預測下放到 `net/`（例如 `Prediction` 接受「暫定技能」並在快照回來時自然對帳），可省掉 game 層自己的修正偏移；
   要等後端排程，介面改動需總監決定。
3. 合成 `skillStart` 的 x / z 仍取 `NetFrame.self`（含 `renderOffset`），與畫面位置可能差幾公分；特效目前看不出來。

## 注意事項

- 無頭 Chromium 同時跑兩個 WebGL 頁面時每頁約 2 fps：第二頁太晚送 `hello` 會被伺服器以 4005「no hello」踢掉（會自動重連）。
  測試時一頁連上後再開第二頁、用 `?quality=low` 與小視窗。
- 在這種低幀率下連點滑鼠，部分攻擊沒有回傳 `skillStart`（每幀一次送出最多 5 個輸入）；間隔 0.9 s 按就正常。
  推測是伺服器修剪輸入積壓時丟掉了帶按鍵的輸入，或攻擊中的按鍵被緩衝規則吃掉，尚未確認；實機 30–60 fps 不會有積壓。
- 驗證腳本在 scratchpad（`net-check.mjs`、`net-attack.mjs`、`auto-check.mjs`），不在 repo。
- 無頭 Chromium 啟動時主執行緒卡很久，第一次連線常被 4005 踢掉，所以一開始顯示「重新連線中…」；第一幀後 6 s 內沒連上就會進單機退路
  （之後連上會自動切回線上）。
- 確認期限用 `frame.tick`（每個模擬 tick +1）計，低幀率時 `FixedStepClock` 每幀最多補到 `maxFrameDt`，模擬時間會比實際時間慢，
  所以期限另外以 RTT 放寬（`max(15 tick, 2×RTT+300 ms)`）。
- `strings.ts` 每次改字都要跑 `node scripts/build-hud-font.mjs`（輸出在設計師的 `ui/fonts/`），再跑 `--check`。
- 畫面上的自己不再用 `NetFrame.self.movement`，而是 `PredictedMotion` 的輸出（`net.predicted` + 自己的偏移）；
  改 `NetSession` 的偏移規則（半衰期 80 ms、瞬移 4 m）時要同步改 `predicted-motion.ts`。
- 共用伺服器（7300）出生點附近常有整波墨妖與石魈，實機檢查的角色會被打倒或擊退，干擾冷卻 / 位置判斷；
  乾淨的檢查另開 `PORT=7310 SPAWNERS=false npx tsx src/main.ts`（在 `apps/server`）。
- 背景指令預設 30 分鐘會被停掉；長時間開的 Vite / 代理要給最長逾時，否則會在檢查途中斷線。
- 不可執行任何改變 git 狀態的指令。
