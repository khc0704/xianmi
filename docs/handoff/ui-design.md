# 交接：UI 視覺設計（客戶端 #3，M1）

> 接手者先讀本檔，再讀 `docs/art-direction.md`（UI 一節）與 `docs/tech/ui.md`（設計代號、元件、字體成本）。

## 目標

監製評原 UI「也太醜了吧」。以手繪 SVG + CSS + 網頁字體（D-024）把整套 HUD 做到 Lost Ark / 黃天逆途的質感，
明亮、清雅、正氣：血條、技能列、怪物血條、傷害數字、波次橫幅、觸控按鈕、除錯面板。

## 已完成

- 字體：`ui/fonts.css` 只引入 LXGW WenKai TC 700（unicode-range 分段）與 Noto Serif TC latin 700/900。
  三套書法字體（志莽行書、馬善政、龍藏）以 cmap 實測**缺繁體字**（來襲痺閃劍氣勁斬驚覓調雲頂…），未採用並已移除。
- `ui/theme.css`：全部設計代號（字、字級、間距、圓角、金/銀/玉/墨色階、金屬漸層、陰影、光暈、緩動、SVG 素材）
  與共用元件 `.xm-panel`（九宮格回紋框）、`.xm-title`（金箔書法字）、`.xm-icon`（三色圖示）、`.xm-seal`（玉印）。
- `ui/art/`：如意頭端飾、八角技能框（八面斜切金框）、九宮格回紋框、祥雲、雷印符文（亮/暗）、搖桿回紋環、筆刷橫幅底。
- `ui/icons.ts`：四個技能圖示重畫（64 格，`.t` 元素色、`.d` 暗部）。
- 玩家血條：金屬管框 + 如意端飾 + 分段 + 白金殘影 + 雷勁膠囊；桌機置底中（`:has(> .xm-skillbar)` 時抬高到技能列上方），
  觸控置左上並加回紋框面板。
- 桌機技能列 `ui/skill-bar.ts` + `ui/skill-bar.css`（新檔，見「待總監決定」）。
- 怪物血條（銀框 / 精英金框 + 端飾 + 玉色破防條）、雷印符文、傷害數字層級、橫幅進出場、提示牌、觸控、除錯面板、直式提示。
- UI 實驗台：`ui/lab/backdrop.svg` 明亮場景；參數 `touch=0|1`、`t`、`freeze`、`hp`、`hpFrom`、`banner=0|defeat`、`toast=1|on`、`fly=1`、`lang=en`。
  `ui/lab/art.html` 列出所有 SVG 素材。

## 進行中

- 文件 `docs/tech/ui.md` 重寫、字體實際下載量量測。

## 待總監決定

- **桌機技能列尚未接進遊戲**：`input/input.ts` 的接線（4 行）被權限擋下，我沒有改。需要客戶端 #1 或總監在 `createInput` 加上
  `const skillBar = touch ? null : createSkillBar(container);`，並把 `setCooldowns` / `setCombatEnabled` / `setFlightActive` / `dispose` 轉給它。
  接上之前，遊戲桌機版血條在底部中央，下方沒有技能列。

## 注意事項（坑）

- `-webkit-text-stroke` 會蓋掉 `background-clip: text` 的漸層（描邊畫在背景之上）。漸層字一律用 4 個 `drop-shadow` 疊出描邊。
- SVG 背景圖內的 `id` 不會互相衝突（各自是獨立文件）；但行內 SVG 圖示**不要**用 `id` 漸層（重複 id、display:none 時 Chrome 不畫），改用 class 上色。
- `filter` 先於 `mask` 套用，所以要發光的東西不能用 `mask-image` 做形狀，改用背景圖。
- 開發伺服器會因其他成員改檔整頁重載；截遊戲畫面時另開無 HMR 的伺服器（見 `docs/tech/ui.md`「驗證」）。
- 截圖一律 `?backend=webgl2`；開發伺服器 `cd apps/client && npx vite --port 5206 --strictPort --bypass-lock`。

## 負責檔案

`apps/client/src/ui/*.css`、`ui/theme.css`、`ui/fonts.css`、`ui/art/**`、`ui/icons.ts`（圖示）、`ui/skill-bar.ts`（待確認歸屬）、
`ui/lab/**`、`input/touch.css`、`docs/tech/ui.md`、本檔。
