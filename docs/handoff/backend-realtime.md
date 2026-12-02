# 交接：權威伺服器、協議、客戶端網路層、壓力測試（後端 #1）

> 接手者先讀本檔，再讀 `docs/tech/netcode.md`（協議、預測/校正、內插、AOI、事件、限流）與
> `docs/tech/server.md`（伺服器結構、刷怪、設定、指標、壓測）。

## 目標

M2 第二部分：伺服器權威戰鬥。每個 `ZoneRoom` 跑共用戰鬥模擬（`stepCombat`）作為唯一權威；伺服器端刷怪；
協議帶戰鬥輸入、戰鬥 view、戰鬥事件；客戶端網路層預測自己的移動、內插遠端玩家與怪物、提供逐 tick 事件串流。

## 負責檔案

- `apps/server/**`
- `packages/shared/src/protocol/**`（以 `@xianmi/shared/protocol` 匯出）
- `apps/client/src/net/**`（客戶端網路層，尚未接進遊戲）
- `scripts/load-test.mjs`
- `docs/tech/netcode.md`、`docs/tech/server.md`、`docs/handoff/backend-realtime.md`

## 已完成

- M2 第一部分（前任）：移動權威、預測/校正、內插、AOI、限流、續連、壓測。
- 協議 v2：`messages.ts`（輸入加 `ax/az/b/vt`、`CombatView`、`SelfView`、`NetEvent`、覆蓋檢查）、
  `replication.ts`（sim view / 事件 ↔ 線上格式、量化）、`validate.ts`、`codec.ts`（tuple 打包、片段快取）。
- 伺服器戰鬥權威（檢查點，測試全綠）：`zone-room.ts` 改為持有 `CombatWorld`（seed、idPrefix=房間 id、
  walkable、pvp）；`Replica`/`Player`；死亡後 `respawnSeconds` 於安全點重生；斷線 `detach`（角色留在世界，
  寬限期到才 `leave`）、續連 `attach`；`spawner.ts` + `zones.ts`（青雲台 7 個刷怪區）；`event-log.ts`
  （事件依 AOI 路由、每位觀察者只送一次）；viewTick 依連線 RTT/jitter 夾限並記 strike；輸入速率 strike；
  飛行 leash（`WORLD_RADIUS`）；gateway 以 ws ping 量 RTT；`/metrics` 加 sim/net/rtt 分位數。
- 測試：`zone-room.test.ts`（32）、`spawner.test.ts`（4）、`input-queue.test.ts`、`server.test.ts`
  （含兩個 ws 客戶端打怪、雙方收到 hit 事件）。

## 進行中

- 客戶端網路層（`apps/client/src/net/**`）：戰鬥感知預測、遠端戰鬥 view 內插、事件串流。

## 下一步

1. 客戶端網路層與測試。
2. 壓測（bot 打怪放技能），文件（netcode.md、server.md）。

## 注意事項

- tick 對應：房間 tick T = 戰鬥 step 的 tick（事件上的 `tick`）+ `tickOffset`；快照 tick T 回報的是
  「tick T 的狀態」。`viewTick`（線上 `vt`）就是客戶端畫面上遠端實體的快照 tick，伺服器減去 offset 後交給模擬。
- 伺服器把 `decodeInput`（未 sanitize 的移動）交給模擬；客戶端預測用 `wireMovementInput`。兩邊都剛好
  sanitize 兩次（模擬 `readIntent` 一次、`stepMovement` 一次），位元一致。
- 不要動 `packages/shared/src/combat/**`、`apps/client/src/{render,game,input,ui,audio}`、`main.ts`；
  不要跑會改 git 狀態的指令。
