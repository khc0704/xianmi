# 合成音效（技術說明與調參）

> 負責：客戶端 #2。程式在 `apps/client/src/audio/`；交接見 `docs/handoff/client-audio.md`。
> 全部以 WebAudio 即時合成，不載入任何音檔。音色方向依 D-020（寫實光影、明亮、正氣的東方修仙）。

## 1. 架構與資料流

```
CombatEvent[]（每個 sim tick 一次）
  → engine.ts   事件 → SoundRequest（種類、合併 key、位置、優先度、延遲、標稱響度、擁有者）
  → voices.ts   同 tick 合併 → 同 key 最短間隔（剩餘計入下次加成）→ 響度預算 ducking
                → 種類上限 / 全域上限（搶占最舊、最低優先）→ 建立 voice
  → voice 鏈    gain（距離 × 規則 × 隨機）→ 空氣低通（遠距）→ StereoPanner → sfx 匯流排
                └→ 殘響送出（per kind）
  → mixer.ts    sfx + 環境音 + 殘響回送 → glue 壓縮 → 主音量（靜音）→ 限幅 → 軟削波 → 輸出
```

- 每個音效是 `sounds.ts` 裡的函式 `(Synth, params) => 秒數`，在任何 `BaseAudioContext` 上建圖，所以同一份
  程式可以即時播放，也可以在 `OfflineAudioContext` 裡離線渲染驗證。
- `createSfx()`（`sfx.ts`）只負責生命週期：第一次手勢時建立/恢復 AudioContext（並播放 1 個樣本的靜音
  buffer 以解鎖 iOS）、靜音、分頁隱藏時暫停、環境音排程。
- 排程時間是 `currentTime + SFX_LOOKAHEAD`（8 ms），確保包絡的起音不會落在過去而被截掉。

## 2. 音效清單

| 事件 | 音效 | 組成 | 長度 |
|---|---|---|---|
| `skillStart` 普攻一/二 | 揮劍 swish | 帶通噪音 650→4.2k→1.4 kHz 掃頻 + 高 Q「劍鳴」+ 尾端嘶聲；二段音高 ×1.08 | ~0.16 s |
| `skillStart` 普攻三（突刺） | 重揮 swish | 更低更寬的掃頻 + 棕噪音氣團 + 70→48 Hz 低頻 | ~0.25 s |
| `hit` | 命中 impact | 低頻 thump（音高下墜、輕度飽和）+ 高通噪音 click + 帶通「肉感」掃頻 + 劍刃 shing（劍技）；heavy/burst 加 sub（64→31 Hz）與低通尾音；雷屬性加爆裂 sizzle；土屬性加碎石 | 0.12–0.5 s |
| `hit`（打在玩家身上） | 受擊 hurt | 同上但較悶（低通肉感、無劍刃），優先度最高之一 | ~0.12 s |
| `skillStart` 天雷引 | 蓄雷 + 落雷 | 前搖 0.3 s 上升電流聲；在判定幀播放大雷：電弧 snap（方波 3.2k→180 Hz）+ 寬頻爆裂 + 撕裂裂音 + 75→34 Hz boom + 起伏的低頻滾雷 | ~1.6 s |
| `thunderBurst` | 雷爆 | 小一號的雷：裂音、電弧、較短滾雷 | ~0.9 s |
| `skillStart` 驚雷步 | 電光突進 | 噪音掃頻 + 鋸齒波電流（顫音 45 Hz）+ 持續爆裂 | ~0.31 s |
| `skillStart` 閃避 | 閃避 whoosh | 較暗較軟的寬頻掃頻 + 低頻氣流 | ~0.2 s |
| `evade` | 完美閃避「叮」 | 鐘形非諧和泛音（G6 1568 Hz）+ 五度上方的餘韻 | ~0.86 s |
| `stun` | 麻痺電流 | 兩支微走音鋸齒波 → 帶通 → 飽和 → 22 Hz 斷續 + 爆裂；長度隨麻痺秒數 | 0.5–1.1 s |
| `telegraph` | 戰鼓 | 鼓皮音高下墜 + 1.59 倍模態 + 鼓皮拍擊 + 鼓槌；依預警面積：小墨妖小鼓、石魈大鼓 | 0.23 / 0.61 s |
| `poiseBreak` | 破防石裂 | 尖銳裂音 + 5 個碎片（click + 非諧和短鳴）+ 石塊重量 thump + 碎石滾落 | ~0.4 s |
| `death`（妖邪） | 淨化 purify | 暗沉吐息（低通噪音下掃 + 下墜低音）→ 0.17 s 後五聲音階鈴音（C D F G A，隨機一音）；精英低八度並加碎石 | ~0.95 / 1.15 s |
| `death`（修士） | 倒下 | 同上但沒有淨化鈴音 | |
| `thunderMark` 1/2 | 雷印 | 3 kHz / 4 kHz 短促上滑音 + 爆裂，層數越高音越高 | ~0.08 s |

延遲與同步：
- 揮劍的最響點（`SWISH_PEAK`）對齊技能 `activeFromTick`（從共用技能資料讀取）。
- 天雷引的落雷排在 `activeFromTick / tickRate` 秒後；施放者在那之前被擊退/麻痺/破防/死亡，或開始新技能，
  尚未開始的音效會被取消、正在響的蓄雷會淡出（`cancelOwner`）。
- `death` 延後 70 ms、`stun` 延後 40 ms（`EVENT_OFFSET`），避開命中瞬間的瞬態，同時讓「先打中、再淨化」聽得出來。

## 3. 空間化（`spatial.ts`，`SPATIAL`）

| 參數 | 值 | 說明 |
|---|---|---|
| `panWidth` / `panMax` | 12 m / 0.8 | 橫向距離 12 m 時聲像到 ±0.8（不完全偏一邊，戴耳機不刺耳） |
| `refDistance` / `rolloff` | 5 m / 0.9 | 5 m 內全音量，之後反比衰減 |
| `maxDistance` | 45 m | 之外不播（音量 ≤ 0.02 的請求直接丟掉） |
| `airNear` / `airFar` / `airCutoffFar` | 10 / 40 m / 2.5 kHz | 遠處逐漸低通（空氣吸收），遠方的戰鬥聽起來「遠」 |

橫向軸由 `SfxContext.listener.yaw`（鏡頭固定 yaw，預設 0：畫面右 = +X）決定。

## 4. 聲部管理（`voices.ts`）

| 種類 | max | interval (s) | perTick | 優先度 | gain | level | 殘響 | 音高 ±cents |
|---|---|---|---|---|---|---|---|---|
| swish | 4 | 0.03 | 1 | 6 | 0.8 | 0.6 | 0.05 | 40 |
| impact | 8 | 0.045 | 2 | 5 (+weight 0–3) | 1 | 依 weight 0.55–0.85 | 0.08 | 70 |
| hurt | 2 | 0.06 | 1 | 8 (+weight) | 1.1 | 依 weight | 0.06 | 40 |
| thunder | 2 | 0.15 | 1 | 9 | 1 | 0.85 | 0.35 | 50 |
| burst | 3 | 0.08 | 1 | 7 | 0.85 | 0.75 | 0.25 | 80 |
| charge | 2 | 0.1 | 1 | 6 | 0.8 | 0.2 | 0.1 | 20 |
| dash | 2 | 0.1 | 1 | 6 | 0.85 | 0.4 | 0.1 | 30 |
| dodge | 2 | 0.08 | 1 | 6 | 0.8 | 0.25 | 0.04 | 40 |
| evade | 2 | 0.12 | 1 | 8 | 0.9 | 0.3 | 0.3 | 10 |
| stun | 3 | 0.1 | 1 | 5 | 0.7 | 0.4 | 0.1 | 60 |
| drum | 4 | 0.12 | 1 | 4（大鼓 +2） | 0.9 | 0.5 | 0.25 | 40 |
| stone | 2 | 0.15 | 1 | 7 | 0.95 | 0.65 | 0.2 | 60 |
| death | 6 | 0.06 | 2 | 3（精英 +3） | 0.8 | 0.35 | 0.2 | 40 |
| mark | 3 | 0.05 | 1 | 2 | 0.7 | 0.1 | 0.1 | 30 |

全域：`VOICE_LIMIT = 24`；`BUDGET = { window: 25 ms, level: 1.6, floor: 0.25 }`；合併加成上限 1.5。

1. **合併 key**：同一 tick 內 key 相同的請求（例如 `impact:light`）只保留 `perTick` 個（優先度高、離聽者近者優先），
   第一個依合併數量加成 `1 + 0.3·log2(n/保留數)`（上限 1.5），其餘 ×0.6，並錯開 0 / 11 / 24 ms，
   讓一刀砍中 30 隻聽起來是一記「厚」的命中，而不是 30 個疊在同一個樣本上的音。
2. **最短間隔**：同 key 在 `interval` 內再出現就不播，數量累積到下一次播放的加成（250 ms 內有效）。
   驚雷步連續數個 tick 砍中一排敵人時，命中聲大約每 2 tick 一次、越來越厚，不會變成機關槍。
3. **響度預算**：開始時間相差 25 ms 內的聲部共用 1.6 的「標稱峰值總和」（`level` × 增益）。超出時，
   後來（優先度較低）的請求被壓低到剩餘額度，最低 0.25。天雷引落雷那一瞬間，雷聲完整、命中與雷爆讓路。
4. **上限與搶占**：每種有 `max`，超過就淡出（25 ms）最舊、最低優先的同類；全域滿 24 時，新請求優先度
   不低於最弱的聲部才搶占，否則丟棄。
5. **隨機性**：每個聲部隨機音高（±cents，整個配方一起移調）與 ±1.5 dB 音量。淨化鈴音與完美閃避的音高
   不跟著移調（維持在五聲音階上）。

`createSfx().debug?.()` 會回報 context 狀態、目前聲部數與累計統計（started / merged / dropped / stolen / cancelled / ducked / peakVoices）。

## 5. 主匯流排（`mixer.ts`，`MIX`）

- sfx 匯流排 0.8、環境音匯流排 0.8、殘響回送 0.45。
- 殘響：程式產生的 1.6 s 立體聲 impulse（12 ms 預延遲、指數衰減、隨時間變暗），一個 ConvolverNode 全部共用。
- glue 壓縮：threshold −10 dB、knee 8、ratio 2.5、attack 4 ms、release 180 ms（把多層聲音黏在一起，但保留瞬態）。
- 主音量（靜音用，20 ms 淡入淡出）。
- 限幅：threshold −3 dB、ratio 20、attack 1 ms、release 80 ms。
- 軟削波：0.85 以下完全線性，之上以 tanh 逼近 0.98 天花板（先 ×0.5 讓曲線涵蓋 ±2 的輸入），**保證輸出峰值 < 1.0**。

單一音效的乾聲峰值刻意控制在 0.2–0.87（雷最大），讓限幅器只在大量疊加時才介入。

## 6. 環境音（選用，`ambience.ts`，`AMBIENCE`）

`sfx.startAmbience?.()` / `stopAmbience?.()`；未解鎖前呼叫會記住，解鎖後自動開始，3 s 淡入。
- 風：兩層棕噪音帶通（420 / 520 Hz，左右各一），中心頻率與音量以 0.06–0.12 Hz LFO 緩慢起伏。
- 鳥鳴：每 2.5–9 s 一串 2–5 聲啁啾（2.6–5 kHz 正弦上/下滑音），隨機左右、略低通（遠處的鳥）。
- 遠方古琴：Karplus–Strong 撥弦（激發噪音經低通與撥弦位置梳狀濾波），正調五聲音階 C D F G A（C3–A4），
  20% 機率泛音（高八度、較純），30% 機率綽音（從下方滑入），延音時加緩慢的吟（±0.6%）；
  每 5–12 s 一句 1–4 音、音與音間隔 0.35–1.1 s；殼體共鳴（210 Hz +4 dB）、3.2 kHz 低通、殘響送出 0.6。
- 整體約 −40 dBFS RMS，峰值約 0.13；被 glue 壓縮器自然地讓位給戰鬥音效。

## 7. 驗證（`scripts/audio-check.mjs`）

需要開發伺服器：`cd apps/client && npx vite --port 5205 --strictPort --bypass-lock`，然後
`node scripts/audio-check.mjs http://localhost:5205 [--json=out.json]`。腳本開啟 `lab/audio.html`，透過
`window.__audioLab` 用 OfflineAudioContext 渲染：

- **每個音效**（乾聲與經過主匯流排兩種）：非靜音、主匯流排峰值 < 1.0、沒有滿刻度樣本、長度在設計範圍內
  （−50 dB 相對峰值）、頻譜特徵（例如雷的前 50 ms > 2 kHz 能量比例 0.50 vs thump 0.00；thump < 200 Hz
  能量比例 0.75/0.85；重擊 sub 能量 > 2× 輕擊；完美閃避基頻 1570 Hz；死亡先暗（前 50 ms > 2 kHz ≈ 0）後在 250 ms
  出現五聲音階鈴音）。
- **情境**：連招、驚雷步穿 8 隻、天雷引打 20 隻（含雷爆、死亡、麻痺）、天雷引被打斷、同 tick 30 次命中、
  3 秒持續群戰（每 tick 12 次命中）。每個情境渲染三次：raw（不做聲部管理、不經主匯流排）、managed（有聲部管理、
  不經主匯流排）、mixed（完整）。情境以 `OfflineAudioContext.suspend()` 逐 tick 排程，和遊戲一樣。
- **環境音** 24 s、**即時** `createSfx` 冒煙測試（點試聽頁按鈕）。

最近一次結果（全部 PASS）：

| 情境 | raw 峰值 | managed 峰值 | 最終峰值 | 聲部（開始/同時） |
|---|---|---|---|---|
| 連招 1-2-3 | 0.92 | 0.92 | 0.87 | 7 / 3 |
| 驚雷步穿 8 隻 | 1.35 | 0.93 | 0.91 | 8 / 7 |
| 天雷引打 20 隻 | 13.6 | 1.81 | 0.93 | 10 / 10 |
| 同 tick 30 次命中 | 13.0 | 2.38 | 0.94 | 7 / 7 |
| 3 秒群戰（360 次命中/秒） | 6.5 | 2.18 | 0.95 | 229 / 22 |

## 8. 效能

離線微基準（Xeon 2.3 GHz 單核，40 個並行節點）：
- BiquadFilter 頻率有自動化（ramp）時約是固定頻率的 **4 倍** 成本（Chrome 逐樣本重算係數）；掃頻只用在必要處。
- WaveShaper `oversample: '2x'` 約是 `'none'` 的 **6 倍**；聲部內的飽和一律不 oversample（低頻 thump 與噪音的
  混疊聽不出來），只有主匯流排的軟削波用 `'2x'`。
- 每個聲部在發聲期間約佔 0.05–0.27% 單核；24 聲部上限 ≈ 最多 6%。主匯流排（殘響 + 壓縮 + 削波）≈ 2–3%。
- 3 秒持續群戰（極端：每秒 360 次命中）離線渲染約 4× 即時（含逐 tick suspend 的額外開銷）。

## 9. 瀏覽器注意事項

- **解鎖**：Safari/Chrome 需要使用者手勢；`unlock()` 建立 context 並播放 1 個樣本的靜音 buffer（舊 iOS）。
  之後每次 `pointerdown` / `keydown` / `touchend` 若 context 非 running 會再試著 `resume()`（iOS 來電等
  `interrupted` 狀態）。
- **靜音與背景**：靜音或分頁隱藏 → 主音量淡出後 `suspend()`（省電）；回來時 `resume()`。
- **iOS 靜音開關**：WebAudio 預設會被實體靜音開關靜音；我們沒有改 `navigator.audioSession`（尊重使用者設定），
  若產品決定遊戲音效要無視靜音開關，再設 `navigator.audioSession.type = 'playback'`。
- **手機喇叭**：100 Hz 以下幾乎放不出來；thump、sub 都經過輕度飽和產生泛音，並且每個命中都有 1–5 kHz 的瞬態與
  肉感層，所以在手機上依然「有打到」。
- `AudioScheduledSourceNode.stop(t)` 若 `t` 早於開始時間，該聲音完全不會播放——取消尚未開始的落雷就靠這點。
- `OfflineAudioContext.suspend(t)` 會把 `t` 進位到 128 樣本邊界，排程時要用 `currentTime + lookahead`，否則起音被截。
- 同一 frame 內補跑多個 sim tick 時，它們的事件會在同一個音訊時間播放（不做 tick → 時間的重建，避免延遲）；
  靠合併與最短間隔避免疊音。

## 10. 整合（給客戶端 #1）

- 目前 `game.ts` 傳 `{ listener, positionOf }` 已可運作。建議加上 `self: playerId`（受擊音與完美閃避判斷更準；
  沒傳時以「站在聽者位置上的實體」推斷）。鏡頭 yaw 若不是 0，傳 `listener.yaw`。
- 環境音：進入場景時呼叫 `sfx.startAmbience?.()`（可在 unlock 前呼叫）。
- 除錯 HUD：`sfx.debug?.()`。

## 11. 試聽頁

`http://localhost:5205/lab/audio.html`（只在開發伺服器，不進正式建置）：可調音源位置、元素、暴擊、
「打在玩家身上」、靜音、環境音；每個單一音效與上述情境都有按鈕，全部走真正的 `createSfx()` 路徑。
