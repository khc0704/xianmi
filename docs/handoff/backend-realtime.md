# 交接：權威伺服器、協議、客戶端網路層、壓力測試（後端 #1，M2）

> 接手者先讀本檔，再讀 `docs/tech/netcode.md`（協議、預測/校正、內插、AOI、限流）與
> `docs/tech/server.md`（伺服器結構、設定、指標）。

## 目標

M2 第一個網路垂直切片：單一區域地圖多人同屏、伺服器權威移動（共用 `stepMovement`）、客戶端預測 +
校正、遠端實體內插、AOI、反作弊基線、整合測試，以及 200 / 500 機器人的壓力測試數據。

## 負責檔案

- `apps/server/**`
- `packages/shared/src/protocol/**`（以 `@xianmi/shared/protocol` 匯出）
- `apps/client/src/net/**`（客戶端網路層，尚未接進遊戲）
- `scripts/load-test.mjs`（新檔）
- `docs/tech/netcode.md`、`docs/tech/server.md`、`docs/handoff/backend-realtime.md`

## 已完成

- 協議：`messages.ts`（C2S / S2C 型別、上限、關閉碼、輸入量化、遠端 view 量化、`simulatedInput` /
  `wireMovementInput`）、`validate.ts`（嚴格驗證）、`codec.ts`（`Codec` 介面 + JSON codec，熱路徑打包成 tuple）。
- 伺服器：`config.ts`、`log.ts`、`ids.ts`（ULID）、`metrics.ts`、`rate-limit.ts`、`input-queue.ts`、
  `aoi.ts`、`zone-room.ts`、`world.ts`（分線）、`ticker.ts`、`gateway.ts`、`server.ts`、`main.ts`。
  已依新規則刪除註解。
- 客戶端網路層：`transport.ts`、`clock-sync.ts`、`prediction.ts`、`interpolation.ts`、`net-client.ts`、
  `net-session.ts`（給遊戲迴圈的門面）、`index.ts`、`test-harness.ts`（手動計時器 + 延遲連線 + 假伺服器）。
- `scripts/load-test.mjs`、`docs/tech/netcode.md`（含整合草稿）、`docs/tech/server.md`（含壓測結果）。
- 效能：JSON codec 以 `WeakMap` 快取每個 `EntityView` 的片段（`EntityView` 因此是 `readonly`）；AOI 只在進入與離開半徑之間才查遲滯集合。
- 測試全綠：協議、輸入佇列、AOI、ZoneRoom（可重現、反加速、AOI 進出）、真實 socket 整合、
  客戶端（固定 120 ms RTT 下預測零校正；抖動下收斂到位元相同；外力校正；內插誤差 < 5 cm；時鐘同步；重連續玩）。

## 進行中

- 無。M2 網路基礎已完成，等總監審查並把 `apps/client/src/net/` 接進 `game/game.ts`（步驟見 `docs/tech/netcode.md` §12）。

## 已驗證

- `pnpm test`：24 個檔案、269 個測試全過（本任務 128 個）。
- `pnpm -r --no-bail typecheck`：只剩 `packages/shared/src/combat/world.ts`（戰鬥組進行中）的錯誤，本任務檔案無錯誤。
- `pnpm dev:server` 手動啟動、20 個機器人連線、SIGINT 優雅關閉。
- 壓測：200 人 p50 2 ms / p99 3.4–6.5 ms；500 人 p50 6 ms / p99 10–12.6 ms；500 人擠在一起 p99 23.7 ms。
  完整數據見 `docs/tech/server.md` §6。

## 下一步（建議）

1. 總監整合：`main.ts` 建 `NetSession`（`?server=`），`game.ts` 用 `net.tick()` / `net.previous` / `net.remoteViews()`。
2. 戰鬥上網：`input` 加技能欄位、新增戰鬥事件訊息，伺服器跑 `stepCombat`；需要戰鬥組提供覆寫玩家 `MovementState` 的入口。
3. AOI 改 5 Hz 重算（快照仍 15 Hz）；二進位 codec；熱門地圖 `LINE_CAPACITY` 250–300。
4. M3：`input` 帶客戶端 `renderTick` 做延遲補償。

## 注意事項

- 只依賴 `@xianmi/shared` 的 `createMovementState`、`stepMovement`、`sanitizeMovementInput`、
  `isWithinMovementBounds`、`MOVEMENT`、`MOVEMENT_DT`、`maxPlanarSpeed` 與型別 `MovementState`、
  `MovementInput`。`movement.ts` / `index.ts` 由別人擁有，不可改。
- `MovementState` 若新增欄位或模式，`protocol/messages.ts` 的編譯期檢查會失敗：把欄位加進
  `MOVEMENT_STATE_FIELDS` / `MOVEMENT_MODES`，快照才會繼續帶完整狀態。
- 客戶端預測必須用 `wireMovementInput(input)`（量化 + sanitize），與伺服器 `simulatedInput(msg)` 完全一致；
  但**送出**時要送原始輸入（`sendInput` 只編碼一次）。把已 sanitize 的輸入再量化一次會跟伺服器不一致（已踩過）。
- `packages/shared/src/index.ts` 現在也匯出 `combat`；戰鬥組進行中的檔案可能讓 `tsc` 報錯，與本任務無關。
- 伺服器測試用 `ws` 套件；客戶端網路層只用瀏覽器 `WebSocket` 介面（可注入），不依賴 `ws`。
- 不要動 `apps/client/src/{render,game,input,ui,platform}`、`main.ts`；不要跑會改 git 狀態的指令。
