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

- 協議：`messages.ts`（C2S / S2C 型別、上限、關閉碼、輸入量化、遠端 view 量化）、`validate.ts`
  （嚴格驗證）、`codec.ts`（`Codec` 介面 + JSON codec，熱路徑打包成 tuple）。59+ 個測試。
- 伺服器：`config.ts`、`log.ts`、`ids.ts`（ULID）、`metrics.ts`、`rate-limit.ts`、`input-queue.ts`、
  `aoi.ts`、`zone-room.ts`、`world.ts`（分線）、`ticker.ts`、`gateway.ts`、`server.ts`、`main.ts`。
- 伺服器測試：輸入佇列、AOI 網格、ZoneRoom（可重現、反加速、AOI 進出）、真實 socket 整合測試
  （兩個客戶端互相看到移動、續連、各種濫用斷線）。`pnpm test` 全綠（122）。

## 進行中

- 依新團隊規則刪減程式碼註解，概念移到 `docs/tech/netcode.md`、`docs/tech/server.md`。
- 客戶端網路層 `apps/client/src/net/`：transport、clock-sync、prediction、interpolation、
  net-client、net-session，以及模擬延遲的測試。

## 下一步

1. 完成客戶端網路層與測試（校正在延遲下收斂、內插、時鐘同步、重連）。
2. `scripts/load-test.mjs`：N 個機器人，回報 tick p50/p99 與每客戶端頻寬；跑 200 與 500。
3. 寫 `docs/tech/netcode.md`（含 `game/game.ts` 整合草稿）與 `docs/tech/server.md`。
4. `pnpm typecheck`、`pnpm test`、手動跑伺服器 + 壓測，回報總監。

## 注意事項

- 只依賴 `@xianmi/shared` 的 `createMovementState`、`stepMovement`、`sanitizeMovementInput`、
  `isWithinMovementBounds`、`MOVEMENT`、`MOVEMENT_DT`、`maxPlanarSpeed` 與型別 `MovementState`、
  `MovementInput`。`movement.ts` / `index.ts` 由別人擁有，不可改。
- `MovementState` 若新增欄位或模式，`protocol/messages.ts` 的編譯期檢查會失敗：把欄位加進
  `MOVEMENT_STATE_FIELDS` / `MOVEMENT_MODES`，快照才會繼續帶完整狀態。
- 客戶端預測必須用 `wireMovementInput(input)`（量化 + sanitize），與伺服器 `simulatedInput(msg)` 完全一致。
- 伺服器測試用 `ws` 套件；客戶端網路層只用瀏覽器 `WebSocket` 介面（可注入），不依賴 `ws`。
- 不要動 `apps/client/src/{render,game,input,ui,platform}`、`main.ts`；不要跑會改 git 狀態的指令。
