# 交接：合成音效（客戶端 #2，M1）

> 接手者先讀本檔，再讀 `docs/tech/audio.md`（架構、音效清單、調參表、驗證、效能、瀏覽器注意事項）。

## 目標

在 `apps/client/src/audio/` 以 WebAudio 純合成（不用音檔）實作 `createSfx(): Sfx`：揮劍、命中（依 weight 分層）、
雷鳴、突進、閃避、完美閃避、麻痺、預警鼓、破防、死亡；立體聲定位與距離衰減；聲部上限、合併、最短間隔、
隨機音高/音量、主壓縮/限幅。延伸：`startAmbience()`。

**美術方向（D-020）**：寫實光影、明亮、正氣的東方修仙。音色：打擊厚重清脆、雷聲銳利帶電、英雄感而非陰森；
妖邪死亡＝「暗沉吐息 → 淨化鈴音」；環境音＝風、鳥鳴、遠方古琴。

## 負責檔案

| 檔案 | 內容 |
|---|---|
| `apps/client/src/audio/sfx.ts` | 合約（`Sfx`、`SfxContext`）＋ `createSfx`：AudioContext 生命週期、解鎖、靜音/背景暫停、環境音排程、`debug()` |
| `apps/client/src/audio/engine.ts` | 事件 → 音效請求（位置、優先度、延遲、標稱響度、可中斷）；任意 `BaseAudioContext` |
| `apps/client/src/audio/voices.ts` | 聲部池與 `RULES` 調參表：合併、最短間隔、響度預算、上限/搶占、中斷取消 |
| `apps/client/src/audio/sounds.ts` | 全部合成配方 |
| `apps/client/src/audio/dsp.ts` | 噪音/爆裂 buffer、包絡、`noise()`/`tone()` 圖層、`pts()` 曲線 |
| `apps/client/src/audio/mixer.ts` | 主匯流排（殘響、glue、主音量、限幅、軟削波） |
| `apps/client/src/audio/spatial.ts` | 聲像、距離衰減、空氣低通 |
| `apps/client/src/audio/ambience.ts` | 風、鳥鳴、古琴（Karplus–Strong） |
| `apps/client/src/audio/lab/{audio-lab,scenarios}.ts`、`apps/client/lab/audio.html` | 試聽頁＋`window.__audioLab` 離線渲染掛鉤、音效目錄與情境 |
| `scripts/audio-check.mjs` | OfflineAudioContext 數值驗證 |
| `docs/tech/audio.md`、`docs/handoff/client-audio.md` | 文件 |

**不可編輯**：`game/`（客戶端 #1 已在 `game.ts` 呼叫 `createSfx`）與其他所有檔案。

## 已完成

- 全部音效配方（依 D-020 調音）、事件分派、聲部池（合併 / 間隔 / 響度預算 / 上限 / 取消）、主匯流排、空間化、
  環境音（風 + 鳥 + 古琴）。
- 試聽頁 `http://localhost:5205/lab/audio.html`（桌機/手機版面已截圖確認）。
- `node scripts/audio-check.mjs http://localhost:5205`：**全部 PASS**（26 個音效 × 長度/峰值/頻譜、20 項頻譜特徵、
  6 個情境含同 tick 30 次命中與 3 秒群戰、天雷引被打斷、環境音、即時 `createSfx` 冒煙測試）。
- `apps/client` typecheck：音效檔案無錯。音效模組單獨打包（以 lab 為入口）成功；整體 `pnpm build` 目前失敗於
  `render/atmosphere.ts` 匯入 `applyOutlineMRT`（技術美術進行中，非音效）。

## 進行中

- 無。等總監審查。

## 下一步（建議）

1. 客戶端 #1：`SfxContext` 傳 `self: playerId`（與非 0 時的 `listener.yaw`），場景開始時呼叫 `startAmbience?.()`。
2. 監製實際試聽後調整 `sounds.ts` 的 `IMPACT` 表、`RULES` 的 gain/level、`MIX`。
3. 可選：依畫質分級降低 `VOICE_LIMIT`（低階手機 16）。
4. 之後換正式素材時，`engine.ts` 的事件分派與 `voices.ts` 聲部池可原樣沿用，只把 `build` 換成播放 buffer。

## 注意事項

- 只能以 OfflineAudioContext 數值驗證，沒有人耳確認過；數值與設計意圖一致，但「好不好聽」需監製試聽。
- 開發伺服器：`cd apps/client && npx vite --port 5205 --strictPort --bypass-lock`（背景）；容器重啟會停掉它。
- 改了任何音效的響度，記得同步 `RULES[kind].level` / `IMPACT_LEVEL`（＝乾聲峰值 ÷ 規則 gain，見驗證輸出 dryPeak），
  否則響度預算會失準。
- prettier 會把巢狀陣列拆成多行，曲線請用 `pts(t0, v0, t1, v1, …)`。
- 聲部內的 WaveShaper 不要開 oversample（成本 6 倍）；濾波器頻率自動化成本 4 倍，掃頻只用在必要處。
- 離線情境要用 `suspend()` 逐 tick 排程並以 `currentTime + SFX_LOOKAHEAD` 為時間，否則數據失真。
