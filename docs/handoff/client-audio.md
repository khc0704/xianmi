# 交接：合成音效（客戶端 #2，M1）

> 接手者先讀本檔，再讀 `docs/tech/audio.md`（概念與調參）。

## 目標

在 `apps/client/src/audio/` 以 WebAudio 純合成（不用音檔）實作 `createSfx(): Sfx`：揮劍、命中（依 weight 分層）、
雷鳴、突進、閃避、完美閃避、麻痺、預警鼓、破防、死亡；立體聲定位與距離衰減；聲部上限、同類最短間隔/合併、
隨機音高/音量、主壓縮/限幅。延伸目標：`startAmbience()`（風聲 + 古琴五聲音階撥弦）。

## 負責檔案

- `apps/client/src/audio/**`（`sfx.ts` 保留合約匯出）
- `apps/client/lab/audio.html`、`apps/client/src/audio/lab/audio-lab.ts`（開發用試聽頁）
- `docs/tech/audio.md`、`docs/handoff/client-audio.md`
- 驗證腳本 `scripts/audio-check.mjs`

**不可編輯**：`game/`（客戶端 #1 正在接 `createSfx`）與其他所有檔案。

## 已完成

- （開工）讀完規格與合約。

## 進行中

- 音效合成函式與事件分派。

## 下一步

1. 每個音效寫成「在任意 `BaseAudioContext` 上建圖」的函式。
2. `createSfx` 事件分派、定位、聲部管理、主匯流排。
3. 試聽頁、離線渲染驗證腳本。
4. `docs/tech/audio.md`。

## 注意事項

- 不能實際聽，只能以 OfflineAudioContext 數值驗證（峰值、長度、頻譜）。
