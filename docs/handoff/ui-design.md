# 交接：UI 視覺設計（客戶端 #3，M1）

> 接手者先讀本檔，再讀 `docs/art-direction.md`（UI 一節）與 `docs/tech/ui.md`（設計代號、元件、字體成本、驗證方法）。

## 目標

監製評原 UI「也太醜了吧」。以手繪 SVG + CSS + 網頁字體（D-024）把整套 HUD 做到 Lost Ark / 黃天逆途的質感，
明亮、清雅、正氣：血條、技能列、怪物血條、傷害數字、波次橫幅、觸控按鈕、除錯面板。

## 已完成（本輪交付）

- 字體：`ui/fonts.css` 只引入 LXGW WenKai TC 700（unicode-range 分段）與 Noto Serif TC latin 700/900。
  三套書法字體（志莽行書、馬善政、龍藏）以 cmap 實測**缺繁體字**（來襲痺閃劍氣勁斬驚覓調雲頂…），未採用並已移除。
  實測下載量：中文 HUD ≈795 KiB（13 檔），英文 ≈192 KiB（4 檔）。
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

## 進行中

- 無。

## 待總監決定

- **桌機技能列尚未接進遊戲**：`input/input.ts` 的接線（4 行）被權限擋下，我沒有改。需要客戶端 #1 或總監在 `createInput` 加上
  `const skillBar = touch ? null : createSkillBar(container);`，並把 `setCooldowns` / `setCombatEnabled` / `setFlightActive` / `dispose` 轉給它。
  接上之前，遊戲桌機版血條在底部中央，下方沒有技能列。
- **HUD 子集字**：17 KB（44 字）取代中文 HUD ≈795 KiB 的字體分段；需記 OFL 授權到 `docs/asset-licenses.md`。
- `ui/skill-bar.ts` 歸屬（呈現模組，目前由我維護）。

## 下一步（接手者）

- 技能列接上後，用遊戲截一次桌機畫面確認血條抬高與技能列位置。
- 若採子集字：`pyftsubset` 依 `strings.ts` 切字、改字族名、加 `@font-face` 到 `ui/fonts.css` 最前。
- 給客戶端 #1 的建議（邏輯不歸我）：開場 `document.fonts.load` 預熱 HUD 字；`damage-numbers.ts` 對同幀同目標的數字錯位。

## 注意事項（坑）

- `-webkit-text-stroke` 會蓋掉 `background-clip: text` 的漸層（描邊畫在背景之上）。漸層字一律用 4 個 `drop-shadow` 疊出描邊。
- SVG 背景圖內的 `id` 不會互相衝突；行內 SVG 圖示**不要**用 `id` 漸層，改用 class 上色。
- `filter` 先於 `mask` 套用，要發光的東西不能用 `mask-image` 做形狀，改用背景圖。
- 開發伺服器會因其他成員改檔整頁重載；截遊戲畫面時另開無 HMR、不監看檔案的伺服器，改 CSS 後要重啟它。
- 截圖一律 `?backend=webgl2`；開發伺服器 `cd apps/client && npx vite --port 5206 --strictPort --bypass-lock`。
- 遊戲中怪物血條只在怪受傷時出現；`__xianmi.fake()` 只生數字不扣血，所以遊戲截圖看不到怪物血條，請用實驗台驗。

## 負責檔案

`apps/client/src/ui/*.css`、`ui/theme.css`、`ui/fonts.css`、`ui/art/**`、`ui/icons.ts`（圖示）、`ui/skill-bar.ts`（待確認歸屬）、
`ui/lab/**`、`input/touch.css`、`docs/tech/ui.md`、本檔。

## 對客戶端 #1 檔案的標記修改

- 無。`ui/*.ts`、`input/*.ts` 的結構與 class 都沒動；`apps/client/package.json` 加了兩個 `@fontsource` 依賴（D-024 已核准）。
