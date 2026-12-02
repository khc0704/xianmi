# 交接：合成音效（客戶端 #2，M1）

> 接手者先讀本檔，再讀 `docs/tech/audio.md`（概念與調參）。

## 目標

在 `apps/client/src/audio/` 以 WebAudio 純合成（不用音檔）實作 `createSfx(): Sfx`：揮劍、命中（依 weight 分層）、
雷鳴、突進、閃避、完美閃避、麻痺、預警鼓、破防、死亡；立體聲定位與距離衰減；聲部上限、同類最短間隔/合併、
隨機音高/音量、主壓縮/限幅。延伸目標：`startAmbience()`。

**美術方向已改（D-020）**：寫實光影、明亮、正氣的東方修仙。音色方向：打擊厚重清脆、雷聲銳利帶電、
英雄感而非陰森；妖邪死亡＝「暗沉吐息 → 淨化的鈴音」；環境音＝風、鳥鳴、遠方古琴。

## 負責檔案

- `apps/client/src/audio/**`（`sfx.ts` 保留合約匯出）
- `apps/client/lab/audio.html`、`apps/client/src/audio/lab/{audio-lab,scenarios}.ts`（開發用試聽頁）
- `docs/tech/audio.md`、`docs/handoff/client-audio.md`
- 驗證腳本 `scripts/audio-check.mjs`

**不可編輯**：`game/`（客戶端 #1 已在 `game.ts` 呼叫 `createSfx`）與其他所有檔案。

## 檔案

| 檔案 | 內容 |
|---|---|
| `sfx.ts` | 合約（`Sfx`、`SfxContext`）＋ `createSfx`：AudioContext 生命週期、解鎖、靜音/背景暫停、環境音排程 |
| `engine.ts` | 事件 → 音效請求（位置、優先度、延遲、可中斷），任意 `BaseAudioContext` 可用 |
| `voices.ts` | 聲部池：同 tick 合併、同 key 最短間隔、上限與搶占、中斷取消、`RULES` 調參表 |
| `sounds.ts` | 每個音效的合成配方（`(Synth, params) => 秒數`） |
| `dsp.ts` | 噪音/爆裂緩衝、包絡、`noise()`/`tone()` 圖層、`pts()` 曲線 |
| `mixer.ts` | 主匯流排：殘響送出、glue 壓縮 → 主音量 → 限幅 → 軟削波 |
| `spatial.ts` | 左右聲像、距離衰減、空氣吸收低通 |
| `ambience.ts` | 風聲 + 古琴 Karplus–Strong（鳥鳴進行中） |
| `lab/*` + `apps/client/lab/audio.html` | 試聽頁（走真正的 `createSfx`）＋ `window.__audioLab` 離線渲染掛鉤 |

## 已完成

- 全部音效配方、事件分派、聲部池、主匯流排、空間化、環境音（風 + 古琴）。
- 試聽頁、`scripts/audio-check.mjs`（OfflineAudioContext 數值驗證）第一輪可跑。
- `apps/client` typecheck：音效檔案無錯（`render/` 的錯誤屬技術美術）。

## 進行中

- 依新美術方向調音：死亡改 `purify`（吐息 → 淨化鈴音）、雷加電弧、環境音加鳥鳴、去掉陰森的風哨。
- 聲部池加「同一瞬間的響度預算」（優先度 ducking），降低大招瞬間的總和峰值。
- 依驗證數據調整各音效峰值與頻譜。

## 下一步

1. `voices.ts` 響度預算（`RULES[kind].level` + `SoundRequest.level`）。
2. 鳥鳴、跑 `node scripts/audio-check.mjs`，全部 PASS。
3. 寫 `docs/tech/audio.md`；`pnpm build`。
4. 請客戶端 #1 在 `SfxContext` 傳 `self: playerId`（與 `listener.yaw`，若鏡頭會轉），並在適當時機呼叫 `startAmbience?.()`。

## 注意事項

- 不能實際聽，只能以 OfflineAudioContext 數值驗證（峰值、長度、頻譜）。
- 開發伺服器：`cd apps/client && npx vite --port 5205 --strictPort --bypass-lock`（背景）；容器重啟會停掉它。
- 驗證：`node scripts/audio-check.mjs http://localhost:5205`。
- prettier 會把巢狀陣列拆成多行，曲線請用 `pts(t0, v0, t1, v1, …)`。
