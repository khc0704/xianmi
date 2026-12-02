# 交接：UI 視覺設計（客戶端 #3，M1）

> 接手者先讀本檔，再讀 `docs/art-direction.md`（UI 一節）與 `docs/tech/ui.md`。

## 目標

監製評原 UI「也太醜了吧」。以手繪 SVG + CSS + 網頁字體（D-024）把整套 HUD 做到 Lost Ark / 黃天逆途的質感，
明亮、清雅、正氣：血條、技能列、怪物血條、傷害數字、波次橫幅、觸控按鈕、除錯面板。

## 已完成

- （開工）讀完文件與現有 DOM。

## 進行中

- 安裝字體、確認書法字體的繁體字形覆蓋。

## 下一步

1. `ui/theme.css` 設計代號、字體。
2. 血條、技能列（桌機）、怪物血條、傷害數字、橫幅、觸控。
3. UI 實驗台背景改為明亮山景，桌機/手機截圖反覆調整。

## 注意事項（坑）

- 截圖一律 `?backend=webgl2`；開發伺服器 `cd apps/client && npx vite --port 5206 --strictPort --bypass-lock`。

## 負責檔案

`apps/client/src/ui/*.css`、`ui/theme.css`、`ui/art/**`、`ui/icons.ts`（圖示）、`ui/lab/**`、`input/touch.css`、
`docs/tech/ui.md`、本檔。
