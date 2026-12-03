# 交接：線上模式接線、挂機按鈕、按下就播、連線提示（客戶端 #1，M2）

> 接手者先讀本檔，再讀 `docs/tech/netcode.md` §11–§18（後端的接線指南）、`docs/tech/client-loop.md`「線上模式」。

## 目標

1. `?server=ws://host:7300/ws` 時改用伺服器權威的 `NetSession`；沒有這個參數時單機模式完全不變。（完成）
2. 第二輪：挂機開關（T / 觸控按鈕、HUD「挂機中」）、線上「按下就播」、連線狀態提示、HUD 字體預載。（完成，待設計師上樣式）

## 負責檔案

- `apps/client/src/game/online.ts`：`createNetSessionFromUrl()`（`?server=`、`?name=`、`?codec=json`）、`linkState()`。
- `apps/client/src/game/autoplay.ts`（新）：`LocalAutoplay`、`isManualControl`（單機挂機）。
- `apps/client/src/game/optimistic.ts`（新）：`OptimisticActions`（按下就播）。
- `apps/client/src/game/game.ts`：`tickOnline` / `tickLocal` / `tickHold`、`updateLink`、`fallBackToLocal`、`toggleAutoplay`、`syncAutoplay`。
- `apps/client/src/game/entities.ts`、`dev-hook.ts`。
- `apps/client/src/input/{device,keyboard,gamepad,input,touch}.ts`：`autoplayPresses`、`InputFrame.toggleAutoplay`、`InputSource.setAutoplay`、觸控 `.xm-auto-btn`。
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

## 下一步

1. UI 視覺設計師：`.xm-auto-btn`、`.xm-auto-badge*`、`.xm-net-status.*` 的樣式（目前無樣式）；新字已在子集字內。
2. 線上冷卻顯示仍等伺服器（本地預測的冷卻沒有餵給技能鈕），可改成取 `max(伺服器, 預測)`。
3. 技能的位移（驚雷步衝刺）仍在伺服器確認後才開始（預測沒有 root motion 的「開始」，見 netcode §17）；動畫先播、身體晚一個 RTT 才衝。
4. 開發掛勾的 `fake()` 仍用本地世界找目標，線上只適合 `inject()`。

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
- 玩家可見字串「挂機」沿用專案文件的寫法；正體標準字是「掛機」，要改只需改 `strings.ts` 並重切子集字。
- 不可執行任何改變 git 狀態的指令。
