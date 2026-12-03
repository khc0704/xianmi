# 交接：UI 視覺設計（客戶端 #3，M1）

> 接手者先讀本檔，再讀 `docs/art-direction.md`（UI 一節）與 `docs/tech/ui.md`（設計代號、元件、字體成本、驗證方法）。

## 目標

監製評原 UI「也太醜了吧」。以手繪 SVG + CSS + 網頁字體（D-024）把整套 HUD 做到 Lost Ark / 黃天逆途的質感，
明亮、清雅、正氣：血條、技能列、怪物血條、傷害數字、波次橫幅、觸控按鈕、除錯面板。

## 已完成（本輪交付）

- 字體：`ui/fonts.css` 引入 HUD 子集（見下一節）、LXGW WenKai TC 700（unicode-range 分段，作回退）與 Noto Serif TC latin 700/900。
  三套書法字體（志莽行書、馬善政、龍藏）以 cmap 實測**缺繁體字**（來襲痺閃劍氣勁斬驚覓調雲頂…），未採用並已移除（D-041）。
- `ui/theme.css`：全部設計代號與共用元件 `.xm-panel`、`.xm-title`、`.xm-icon`、`.xm-seal`。
- `ui/art/`：如意頭端飾、八角技能框、九宮格回紋框、祥雲、雷印符文（亮/暗）、搖桿回紋環、筆刷橫幅底（橫向拉伸）、金菱玉珠飾件。
- `ui/icons.ts`：四個技能圖示重畫（64 格，`.t` 元素色、`.d` 暗部）。
- 玩家血條 + 雷勁；桌機置底中（有技能列時自動抬高），觸控置左上回紋面板。
- 桌機技能列 `ui/skill-bar.ts` + `ui/skill-bar.css`（新檔，見「待總監決定」）。
- 怪物血條（銀 / 精英金 + 端飾 + 玉色破防條）、雷印符文、傷害數字層級、橫幅進出場（最後一輪重排：退場整組淡出，不再分層倒播）、
  提示牌、觸控、除錯面板、直式提示。
- 圖層：`.xm-chud` 不再設 z-index，傷害數字（12）改疊在怪物血條（11）之上、玩家血條（14）與橫幅（15）之下。
- UI 實驗台：`ui/lab/backdrop.svg` 明亮場景；參數見 `docs/tech/ui.md` 第 10 節。修正：`freeze` 搭配 `t` 時傷害數字也會出現。
- `docs/tech/ui.md` 全面重寫。
- 驗證：client typecheck 0 錯誤；`vite build` 通過（CSS 176 KB / gzip 66 KB）。
- 截圖（`screenshots/`，不進版控）：`ui-lab-desktop.png`、`ui-lab-mobile.png`、`ui-lab-desktop-en.png`、`ui-lab-mobile-en.png`、
  `ui-game-desktop.png`、`ui-game-mobile.png`、`ui-game-portrait.png`、`ui-banner-anim.png`、`ui-art.png`、`ui-zoom-*.png`。

## 追加：玩家名牌（連線模式，已完成）

- `combat-hud.css`：`.xm-ebar-name` 楷書名字 + 深色描邊 + 柔光 + 前置記號；`.is-friendly` 玉白名字、圓形玉珠、玉色血條、隱藏雷印；
  `.is-hostile` 朱紅名字、紅色微光、菱形朱砂記號。玩家血條 `.xm-ebar-cultivator .xm-bar-enemy` 84px、5 段。
- 實驗台加了三個遠端玩家（`ui-lab.ts` 的 `f`、`h`、`p`）。
- 截圖：`screenshots/ui-lab-desktop.png`、`ui-lab-mobile.png`、`ui-zoom-names-friendly.png`、`ui-zoom-names-hostile.png`。
- 沒有改任何 TS 邏輯；class 由客戶端 #1 的 `combat-hud.ts` 提供。

## 第三輪：HUD 子集字、挂機、連線狀態（已完成）

- **HUD 子集字**：`scripts/build-hud-font.mjs` 從 `strings.ts`（兩種語言）＋數字標點取字，從 fontsource 700 分段取字形合併，
  改名 `Xianmi HUD Kai`，輸出到 `apps/client/src/ui/fonts/`（`xianmi-hud-kai-700.woff2`、產生的 `hud-kai.css`、`OFL.txt`）。
  工具在暫存 venv 裝固定版本 fonttools/brotli，不加專案相依；輸出可重現（同輸入同位元組）。`--check` 只檢查有沒有漏字。
  目前 161 字、32 KB。`--xm-font-kai` 以它開頭，霞鶩文楷分段留作玩家名等回退。OFL 已登記 `docs/assets.md`。
- **下載量**：遊戲開場（中文，桌機/手機）275 / 430 KiB → **68 KiB**（3 檔，含預熱）。詳表見 `docs/tech/ui.md` 第 2 節。
  客戶端 #1 的 `ui/fonts.ts` 預熱清單已改為只含子集＋Noto（含 LXGW 時實測 1135 KiB，千萬別加回去）。
- **挂機按鈕**（`input/touch.css`，`.xm-auto-btn`）：與御劍同款玉印，第二圈御劍左下；關時降飽和，開（`.is-on`）時提亮、呼吸光暈、
  外圈雙色光弧旋轉、深色圓暈托底。
- **挂機標示**（`combat-hud.css`，`.xm-auto-badge`）：頂部中央深青牌，旋轉玉環＋金箔「挂機中」＋小字接管提示；觸控版放在氣血面板右側。
- **連線狀態**（`.xm-net-status`）：頂部中央小膠囊＋狀態燈；`is-reconnecting` 刻意醒目（朱紅、放大、外框呼吸、燈快閃）。
- 圖層與讓位：標示與膠囊 z 15；提示牌在它們出現時往下讓（`:has()`）；矮螢幕挂機中時橫幅降到 30%。
- `[hidden]` 坑：這兩個元素用 `hidden` 屬性，CSS 設了 `display:flex` 就必須補 `[hidden] { display: none }`。
- 共用動畫 `@keyframes xm-spin` 移到 `theme.css`。
- 實驗台新參數：`auto=1`、`net=connecting|reconnecting|online|offline`、`names=0`。
- 截圖：`screenshots/ui-lab-auto-mobile.png`、`ui-lab-auto-desktop.png`、`ui-lab-auto-mobile-en.png`、`ui-lab-net-offline-mobile.png`、
  `ui-zoom-auto.png`（關／開對照）。
- 沒有改客戶端 #1 的 TS；class 都來自 `touch.ts`、`combat-hud.ts`。

## 進行中

- 無。

## 待總監決定

- **桌機技能列尚未接進遊戲**：`input/input.ts` 的接線（4 行）被權限擋下，我沒有改。需要客戶端 #1 或總監在 `createInput` 加上
  `const skillBar = touch ? null : createSkillBar(container);`，並把 `setCooldowns` / `setCombatEnabled` / `setFlightActive` / `dispose` 轉給它。
  接上之前，遊戲桌機版血條在底部中央，下方沒有技能列。
- `ui/skill-bar.ts` 歸屬（呈現模組，目前由我維護）。

## 下一步（接手者）

- 技能列接上後，用遊戲截一次桌機畫面確認血條抬高與技能列位置。
- `strings.ts` 每次加字後跑 `node scripts/build-hud-font.mjs`（或在 CI 跑 `--check`）。忘了也不會壞，只是新字回退去抓分段。
- 給客戶端 #1 的建議（邏輯不歸我）：`damage-numbers.ts` 對同幀同目標的數字錯位。

## 注意事項（坑）

- `-webkit-text-stroke` 會蓋掉 `background-clip: text` 的漸層（描邊畫在背景之上）。漸層字一律用 4 個 `drop-shadow` 疊出描邊。
- SVG 背景圖內的 `id` 不會互相衝突；行內 SVG 圖示**不要**用 `id` 漸層，改用 class 上色。
- `filter` 先於 `mask` 套用，要發光的東西不能用 `mask-image` 做形狀，改用背景圖。
- 開發伺服器會因其他成員改檔整頁重載；截遊戲畫面時另開無 HMR、不監看檔案的伺服器，改 CSS 後要重啟它。
- 截圖一律 `?backend=webgl2`；開發伺服器 `cd apps/client && npx vite --port 5206 --strictPort --bypass-lock`。
- 遊戲中怪物血條只在怪受傷時出現；`__xianmi.fake()` 只生數字不扣血，所以遊戲截圖看不到怪物血條，請用實驗台驗。

## 負責檔案

`apps/client/src/ui/*.css`、`ui/theme.css`、`ui/fonts.css`、`ui/fonts/**`（產生檔）、`ui/art/**`、`ui/icons.ts`（圖示）、
`ui/skill-bar.ts`（待確認歸屬）、`ui/lab/**`、`input/touch.css`、`scripts/build-hud-font.mjs`、`docs/tech/ui.md`、本檔。

## 對客戶端 #1 檔案的標記修改

- 無。`ui/*.ts`、`input/*.ts` 的結構與 class 都沒動；`apps/client/package.json` 加了兩個 `@fontsource` 依賴（D-024 已核准）。
