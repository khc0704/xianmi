# 交接：線上模式接線（客戶端 #1，M2）

> 接手者先讀本檔，再讀 `docs/tech/netcode.md` §11–§16（後端的接線指南）、`docs/tech/client-loop.md`。

## 目標

`?server=ws://host:7300/ws` 時改用伺服器權威的 `NetSession`；沒有這個參數時單機模式完全不變。

## 負責檔案

- `apps/client/src/game/online.ts`（新）：`createNetSessionFromUrl()`（讀 `?server=`、`?name=`，傳 `constrain = keepOnWalkable(PLATEAU_WALKABLE, …, COMBAT.walkableEdgeMargin)`）。
- `apps/client/src/game/game.ts`：`GameDeps.net?`、`tickOnline` / `tickLocal`、`updateOnline`、`adoptPlayer`、`selfView`、名牌。
- `apps/client/src/game/entities.ts`：`spawn` 事件解除 retired + `resetHistory`；本地 id 改變時丟掉舊的本地項目（不釋放共用的玩家外觀）。
- `apps/client/src/game/dev-hook.ts`：`entities()` / `state` 改讀目前呈現的 views（線上讀 `frame.views`），新增 `online`。
- `apps/client/src/ui/combat-hud.ts`：`EnemyBarInfo.name? / hostile?`，名牌 `.xm-ebar-name`、`.is-hostile` / `.is-friendly`。
- `apps/client/src/ui/strings.ts`：`wandererName`（預設名「散修」/ Wanderer）。
- `apps/client/src/main.ts`（總監檔，最小改動）：`const net = createNetSessionFromUrl(); net?.connect();`，`new Game({ …, net })`。

**不可編輯**：`src/net/**`（後端）、`packages/shared/src/combat/**`、`render/**`、`ui/*.css`。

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

## 下一步

1. UI 視覺設計師：`.xm-ebar-name`、`.is-hostile` / `.is-friendly` 目前沒有樣式（預設黑色字）。
2. 連線狀態提示（連線中 / 重連 / 4002 被踢）：`net.client.on('status')` → toast；尚未做。
3. 「按下就播」出手動畫（netcode §16 第 4 點）尚未做；目前等伺服器確認（約一個 RTT）。
4. 開發掛勾的 `fake()` 仍用本地世界找目標，線上只適合 `inject()`。

## 注意事項

- 無頭 Chromium 同時跑兩個 WebGL 頁面時每頁約 2 fps：第二頁太晚送 `hello` 會被伺服器以 4005「no hello」踢掉（會自動重連）。
  測試時一頁連上後再開第二頁、用 `?quality=low` 與小視窗。
- 在這種低幀率下連點滑鼠，部分攻擊沒有回傳 `skillStart`（每幀一次送出最多 5 個輸入）；間隔 0.9 s 按就正常。
  推測是伺服器修剪輸入積壓時丟掉了帶按鍵的輸入，或攻擊中的按鍵被緩衝規則吃掉，尚未確認；實機 30–60 fps 不會有積壓。
- 驗證腳本在 scratchpad（`net-check.mjs`、`net-attack.mjs`），不在 repo。
- 不可執行任何改變 git 狀態的指令。
