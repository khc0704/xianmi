# 介面視覺（HUD）設計與設計代號

> 負責：UI 視覺設計（客戶端 #3）。依 `docs/art-direction.md` 的 UI 一節（D-020）：明亮、清雅、正氣的修仙；
> 質感目標 Lost Ark / 黃天逆途。只用手繪 SVG + CSS + 網頁字體（D-024），不用點陣圖。
> 交接狀態見 `docs/handoff/ui-design.md`。

## 1. 原則

- **場景很亮**（草地、石板、雲海），所以所有資訊都放在「深青墨玻璃」底上，或帶深色描邊。白字、金字在亮地面上不用底也讀得到。
- **三種金屬，各有語意**：金是玩家與重要物（血條框、技能框、精英怪），銀是一般敵人，玉是點綴與「氣」（內線、寶石、破防條、搖桿）。
- **紋飾克制**：回紋只出現在框角與搖桿環，祥雲只出現在橫幅與搖桿頭。每個元件最多一個主紋飾。
- **發光只給有意義的東西**：技能圖示、雷勁線、點亮的雷印、暴擊與雷爆數字、冷卻完成的一閃。一般數字、框、文字都不發光。
- **字**：標題與中文用楷書（霞鶩文楷），數字與拉丁字用襯線粗體（Noto Serif TC），不用無襯線字。
- **元件只引用 `--xm-*` 代號**，不寫死色碼；新的顏色先加到 `ui/theme.css` 的 `:root`。

## 2. 字體

### 採用

| 字族           | 來源                                       | 引入                                                | 用途                                        |
| -------------- | ------------------------------------------ | --------------------------------------------------- | ------------------------------------------- |
| Xianmi HUD Kai | 霞鶩文楷 TC Bold 的 HUD 子集（本專案產生） | `ui/fonts/hud-kai.css` → `xianmi-hud-kai-700.woff2` | `strings.ts` 裡所有字（兩種語言）＋數字標點 |
| LXGW WenKai TC | `@fontsource/lxgw-wenkai-tc`               | `700.css`（115 個 unicode-range 分段）              | 子集以外的中文（玩家名、聊天）              |
| Noto Serif TC  | `@fontsource/noto-serif-tc`                | `latin-700.css`、`latin-900.css`                    | 數字、英文、按鍵字母                        |

- 引入集中在 `ui/fonts.css`（子集排第一），由 `ui/theme.css` 第一行 `@import`；`main.ts` 不用改。
- 楷書堆疊：`--xm-font-kai: 'Xianmi HUD Kai', 'LXGW WenKai TC', <系統楷書>`。子集的 `unicode-range` 只列它真的有的字，
  所以瀏覽器對 HUD 字只下載子集，遇到子集沒有的字（玩家名）才去抓霞鶩文楷分段。兩者是同一套字形，混排看不出來。
- UI 堆疊：`--xm-font-ui: 'Noto Serif TC', <楷書堆疊>`。Noto 的 latin 檔只含拉丁字與數字，瀏覽器逐字回退：
  數字、英文用襯線，中文落到楷書。`--xm-font-title`、`--xm-font-num` 都指向它。
- 子集用 `font-display: block`（約 30 KB，很快載完），避免載入期間改用下一個字族（霞鶩文楷分段）畫字而觸發分段下載（`swap` 未實測）。
- 開場預熱：`ui/fonts.ts`（客戶端 #1）以 `document.fonts.load` 預熱 `Xianmi HUD Kai` 與 Noto 兩個字重。
  **不要**把 `LXGW WenKai TC` 加進預熱清單：它會用全部 HUD 字去抓分段，實測多下載約 1.1 MB。
- **不要**改用 `chinese-traditional-700.css`：那是單一 2 MB 檔，沒有 unicode-range 分段。
- 系統退路：Kaiti TC、BiauKai、STKaiti、KaiTi、DFKai-SB；襯線退路 Songti TC、Georgia。

### HUD 子集字（`scripts/build-hud-font.mjs`）

```bash
node scripts/build-hud-font.mjs          # 重新產生子集（改了 strings.ts 之後）
node scripts/build-hud-font.mjs --check  # 只檢查：列出 strings.ts 裡子集沒涵蓋的字，有缺就回傳 1
```

- 取字：`strings.ts` 的 `STRINGS` 表裡所有字串（中英文都收）＋數字、ASCII 標點、全形標點（，。、：；！？「」『』（）《》〈〉…—·～）。
- 取字形：依 `@fontsource/lxgw-wenkai-tc/700.css` 的 unicode-range 找出每個字在哪個分段，各分段先子集化，再用 fontTools 合併，
  改字族名為 `Xianmi HUD Kai`（PostScript `XianmiHUDKai-Bold`），保留原著作權（name 0）與授權網址（name 14），name 10 註明為改作子集。
  只保留 `vert`/`vrt2` 版面特性（直排「氣血」用），其他 GSUB 替代字形不收。
- 輸出：`apps/client/src/ui/fonts/` 下的 `xianmi-hud-kai-700.woff2`、`hud-kai.css`（產生檔，勿手改；精確 unicode-range）、`OFL.txt`（授權全文）。
  放在 `src/` 而非 `public/`，讓 Vite 加雜湊檔名、正確處理部署路徑。
- 工具：在系統暫存目錄建一個 Python venv，裝固定版本 `fonttools==4.69.1`、`brotli==1.2.1`（不是專案相依）。需要 `python3`。
  輸出可重現：固定 `PYTHONHASHSEED`、`head` 時間戳沿用來源字型，同樣輸入產生位元組相同的檔案。
- 目前：161 字、197 個字形、**32 KB**。新字串進來時忘了重產也不會壞，只是那幾個字會回退去抓分段；可在 CI 跑 `--check`。
- 授權：SIL OFL 1.1（霞鶩文楷無保留字型名稱，仍改名以免與 fontsource 的字族混淆），登記於 `docs/assets.md`。

### 書法字體驗證（未採用，D-041）

D-024 允許的三套書法字（`zhi-mang-xing` 志莽行書、`ma-shan-zheng` 馬善政、`long-cang` 龍藏）以 fonttools 讀 cmap，
對 `ui/strings.ts` 會顯示的字逐一比對：三套都**缺繁體字**，例如「來襲痺閃劍氣勁斬驚覓調雲頂」。
混用會出現同一個詞裡一半行書、一半楷書，所以全部不用，套件也已移除。日後若要行書標題，需要確認涵蓋繁體的字體（或自製子集）。

### 實際下載量（量測）

Playwright（swiftshader）開頁面，等字體與網路都靜止後統計下載的 woff2：

| 畫面                                                | 子集前        | 子集後（含預熱）                                  |
| --------------------------------------------------- | ------------- | ------------------------------------------------- |
| 遊戲，中文，桌機（開場 25 秒）                      | 5 檔 275 KiB  | 3 檔 **68 KiB**（子集 31.9 + Noto 18.3 + 18.0）   |
| 遊戲，中文，手機橫向                                | 7 檔 430 KiB  | 3 檔 **68 KiB**                                   |
| 遊戲，英文，桌機                                    | —             | 3 檔 68 KiB                                       |
| 實驗台，中文觸控，全部 HUD 元件＋兩個中文玩家名     | 16 檔 966 KiB | 6 檔 294 KiB（子集＋Noto＋玩家名用到的 3 段分段） |
| 實驗台，同上但不顯示玩家名（`names=0`），中文或英文 | —             | 3 檔 **68 KiB**                                   |
| 預熱清單含 `LXGW WenKai TC` 時（錯誤示範）          | —             | 20 檔 1135 KiB                                    |

- 子集前的成本來自「為了幾個字下載整段」：HUD 的中文散在十幾個依字頻切的分段裡，每段 40–80 KiB。
- 實驗台的中文玩家名（青嵐、雲中君）不在子集裡，會拉 3 段分段，這是預期的回退行為。
- CSS 本身：霞鶩文楷 115 條 `@font-face` 使建置後 CSS 約 176 KB（gzip 約 66 KB）。

## 3. 設計代號（`ui/theme.css` `:root`）

### 尺寸

| 代號                          | 值                                            | 說明                                           |
| ----------------------------- | --------------------------------------------- | ---------------------------------------------- |
| `--xm-fs-2xs` … `--xm-fs-4xl` | 10 / 11 / 13 / 15 / 18 / 24 / 32 / 44 / 60 px | 字級（2xs、xs、sm、md、lg、xl、2xl、3xl、4xl） |
| `--xm-sp-1` … `--xm-sp-6`     | 4 / 8 / 12 / 16 / 24 / 32 px                  | 間距                                           |
| `--xm-r-xs/sm/md/pill`        | 2 / 4 / 8 / 999 px                            | 圓角（框以直角為主）                           |
| `--xm-slot`                   | 58px                                          | 桌機技能格邊長                                 |
| `--xm-dock-bottom`            | 安全區 + 22px                                 | 桌機底部元件基線                               |

### 色彩

| 代號                                                   | 值                                    | 用途                     |
| ------------------------------------------------------ | ------------------------------------- | ------------------------ |
| `--xm-ink-950/900/800/700`                             | #040c0f / #071419 / #0c2329 / #133640 | 墨色（最深的底、描邊）   |
| `--xm-glass` / `-top` / `-deep`                        | 深青半透明三階                        | 面板玻璃（上亮下深）     |
| `--xm-ink-glass`                                       | rgba(7,20,25,.72)                     | 除錯面板                 |
| `--xm-gold-50/100/300/500/700/900`                     | #fffaf0 → #4a2f08                     | 金：字、框、端飾、按鍵框 |
| `--xm-silver-100/300/500/700`                          | #f5f8fb → #4f5a66                     | 銀：一般敵人血條框       |
| `--xm-jade-100/300/500/700/900`                        | #e4fff4 → #0a3a2d                     | 玉：內線、寶石、破防條   |
| `--xm-gold`、`-hi`、`-lo`、`--xm-jade`、`--xm-jade-lo` | 舊名，指向新色階                      | 相容既有程式碼           |
| `--xm-text` / `--xm-text-dim` / `--xm-outline`         | #f8f1de / 70% / rgba(5,11,14,.94)     | 文字與描邊               |
| `--xm-hp-hi` / `--xm-hp` / `--xm-hp-lo`                | #ff9073 / #e0311f / #7c1009           | 朱紅血條（上亮下深）     |
| `--xm-hp-chip`                                         | #fff0cc                               | 剛失去的血（白金殘影）   |
| `--xm-thunder` / `-core` / `-deep`                     | #7f9bff / #eef2ff / #1a2470           | 雷：光暈 / 核心 / 暗部   |
| `--xm-crit` / `--xm-hurt` / `--xm-wind`                | #ffd27a / #ff3b2f / #9fe6c8           | 暴擊 / 受傷 / 閃避（風） |

### 金屬、陰影、緩動、素材

- `--xm-metal-gold`（直向六段，含一條暗帶模擬圓管反光）、`--xm-metal-gold-ring`（錐形，圓形按鍵框）、`--xm-metal-silver`。
- `--xm-engrave`：重複錐形漸層的細刻紋，疊在金屬圈上。
- `--xm-shadow-sm/md/lg`、`--xm-glow-gold/thunder/jade`、`--xm-stroke-text`（文字描邊用的多層 text-shadow）。
- `--xm-ease-out`（進場）、`--xm-ease-in`（退場）、`--xm-ease-pop`（彈出）。
- `--xm-art-*`：指向 `ui/art/*.svg`（見第 5 節）。Vite 會改寫自訂屬性裡的 `url()`，4 KB 以下的 SVG 直接內嵌成 data URI。

## 4. 共用元件（`ui/theme.css`）

- **`.xm-panel`**：深青玻璃漸層 + 頂部微光；`::before` 以 `border-image` 九宮格套上回紋金框（`panel-frame.svg`，切 20、寬 14px）。
- **`.xm-title`**：金箔字。`background-clip: text` 的五段金漸層；描邊用四個方向的 `drop-shadow`（`--edge`、`--edge-w: .035em`）再加一層柔影。
  不能用 `-webkit-text-stroke`（見第 9 節）。
- **`.xm-icon`**：技能圖示的上色規則。元素分三種：預設（`currentColor`，亮核）、`.t`（元素色，`--icon-tone`）、`.d`（暗部，`--icon-deep`）。
  按鍵外層設定 `--core`、`--tone`、`--deep`、`--glow` 四個變數即可換色。
- **`.xm-seal`**：御劍印。玉色印面、金框、楷書直排；飛行中（`.is-airborne`）反轉為金底玉字並發光。

## 5. 素材（`apps/client/src/ui/art/`）

全部手寫 SVG，以 CSS 背景圖使用（不放行內，所以內部 `id` 漸層不會互相衝突）。`ui/lab/art.html?h=96` 可一次檢視。

| 檔案                        | 尺寸     | 內容                                                                                                 | 用在                     |
| --------------------------- | -------- | ---------------------------------------------------------------------------------------------------- | ------------------------ |
| `panel-frame.svg`           | 60×60    | 九宮格：金細框、四角回紋、玉色鉚釘                                                                   | `.xm-panel`              |
| `cap-ruyi.svg`              | 48×56    | 如意頭端飾，金色放射漸層 + 玉珠                                                                      | 玩家血條、精英怪血條兩端 |
| `slot-octagon.svg`          | 64×64    | 八角技能框：16 個斜切面分明暗、玉色內線、頂部玉菱                                                    | 桌機技能格               |
| `rune.svg` / `rune-lit.svg` | 16×16    | 菱形雷印（暗 / 點亮白核藍光）                                                                        | 怪物雷印                 |
| `cloud.svg`                 | 80×36    | 三層線祥雲                                                                                           | 橫幅兩側、搖桿頭刻紋     |
| `banner-stroke.svg`         | 1000×200 | 筆刷橫幅底：15 條梭形筆絲 + 位移濾鏡做飛白，上下金線（`preserveAspectRatio="none"`，隨字長橫向拉伸） | 波次 / 力竭橫幅          |
| `gem.svg`                   | 14×16    | 金菱嵌玉珠（不拉伸，另以背景層疊在橫幅上下金線中央）                                                 | 橫幅                     |
| `joystick-ring.svg`         | 200×200  | 搖桿環：24 個回紋單元、雙金環、玉線、四向小菱                                                        | 觸控搖桿                 |

`banner-stroke.svg` 由程式產生（筆絲的隨機寬度與位置）；產生器沒有進版控，修改請直接改 SVG，或重寫一支小腳本。
當背景圖的 SVG 有 `viewBox` 時，`background-size: 100% 100%` **不會**拉伸（預設 `xMidYMid meet` 等比縮放），要拉伸必須在 SVG 寫 `preserveAspectRatio="none"`；
不能變形的小飾件（菱形）因此拆成獨立檔。

技能圖示在 `ui/icons.ts`（64 格 viewBox，行內 SVG，無 `id`）：

- **斬**：劍身（亮核 + `.d` 暗半邊 + 血槽線）、護手、纏柄、劍穗，後方兩道金色弧光。
- **驚雷步**：經典閃電 + 錯位殘影（42% 透明）+ 左側速度線 + 小星芒。
- **天雷引**：雲團（`.t`）上落下閃電，下方一柄朝下的劍、兩側光芒。
- **閃避**：以阿基米德螺線計算的迴旋（核心一條、元素色一條）+ 三道速度線。

## 6. 元件

### 玩家血條與雷勁（`combat-hud.css`）

- **結構**：`.xm-bar-frame`（金屬管框，2px 內距）→ `.xm-bar`（深色槽）→ `.xm-bar-chip`（白金殘影）、`.xm-bar-fill`（朱紅漸層）、`.xm-bar-seg`（10 段刻線 + 上半高光）。
  兩端 `::before/::after` 掛如意頭，右端 `scaleX(-1)` 鏡像。
- **桌機**：置底中，寬 `clamp(240px, 34vw, 420px)`、高 22px，數字疊在條中央（襯線 700、深紅描邊、等寬數字）。
  「氣血」字在桌機只給讀屏（視覺隱藏），因為位置與端飾已說明它是血條。
  容器裡有 `.xm-skillbar` 時（`:has(> .xm-skillbar)`），整組抬高 `--xm-slot + 30px` 讓出技能列。
- **觸控**：容器裡有 `.xm-touch` 時改到左上，套回紋面板，「氣血」直排楷書（英文改橫排襯線），條寬 `clamp(150px, 26vw, 220px)`。
  左上是因為右下被技能按鈕、左下被搖桿佔住，拇指不會蓋到。
- **低血（`.is-low`）**：紅條與外框一起以 0.9 s 呼吸發紅光。
- **雷勁**：深藍膠囊槽中一條鋸齒線（`viewBox` 拉伸、`vector-effect: non-scaling-stroke` 保持線寬），軌道淡藍、填充白核藍光；
  滿格（`.is-full`）時光暈呼吸。放在血條正下方，比血條窄，讀起來是「附屬資源」。

### 桌機技能列（`skill-bar.ts` + `skill-bar.css`）

- 置底中央：斬、驚雷步、天雷引、閃避四格八角金框，加一枚御劍印。後方一層由下往上的暗色放射漸層托底，
  一條橫向金線貫穿各格中心，把五個元件連成一組。
- **格子**：`slot-octagon.svg` 金框在最上層；面板以 `clip-path` 八角形（內縮 11.7%）裁切，深青玻璃 + 元素色中心光；圖示 70%、雙層光暈。
- **按鍵標**：格子下緣的小牌（深青底、金框）：攻擊顯示滑鼠左鍵圖示，其餘 Q、E、Space，御劍 F。
- **冷卻**：`--cd`（0–1）驅動順時針錐形掃描，掃描邊緣一條 2.5° 亮線；圖示降飽和；中間白字秒數（黑描邊）。
  冷卻結束（`.is-ready`）框發金光一次（760 ms）並有一道斜光掃過面板。
- **停用（飛行中）**：整列降飽和、降亮度。
- **元素色**：攻擊金、雷技白核藍光、閃避玉白綠暈（與觸控一致）。

### 怪物血條

- **一般（墨妖）**：銀管框 62×8，4 段。不加端飾，避免小怪喧賓奪主。
- **精英（石魈，`.xm-ebar-stoneGolem`）**：金管框 150×12，10 段，小如意端飾；下方玉色破防條（金細框），破防（`.is-broken`）時紅金交替閃。
- **雷印**：三枚菱形符文；點亮時換成 `rune-lit.svg` 並以 1.4 s 呼吸發藍光。暗的符文仍看得見，玩家才知道還差幾枚。

### 玩家名牌（連線模式）

遠端玩家共用怪物血條的 DOM：`.xm-ebar.xm-ebar-cultivator`，第一個子元素 `.xm-ebar-name` 是名字；未受傷時只顯示名字。

- **名字**：楷書 13px、深色 3px 描邊（`paint-order: stroke fill`）＋柔光，在亮石板、草地、雲上都讀得到。名字前一個小記號。
- **友方（`.is-friendly`）**：白中帶玉的名字（#effff8）、深綠描邊、玉色微光，記號是**圓形**玉珠；血條改玉色，並隱藏雷印列（友方不會被上雷印）。
- **敵方（`.is-hostile`）**：朱紅名字（#ff6b4e）、深褐描邊、紅色微光，記號是**菱形**朱砂；血條維持紅色。
- 敵友除了顏色，記號形狀也不同（圓 / 菱），色弱玩家也分得出來。
- 玩家血條比墨妖寬（84px、5 段），沒有端飾。怪物也會帶 `.is-hostile`，但牠們沒有名字，所以不受影響。

### 傷害數字（`damage-numbers.css`）

數字一律襯線 900、深色描邊；字級乘 `--k`（矮螢幕 `max-height: 480px` 時 0.84）。動態（彈出、上飄）由 `damage-numbers.ts` 控制。

| 樣式      | 字級 | 處理                                                                     |
| --------- | ---- | ------------------------------------------------------------------------ |
| `normal`  | 22   | 白字、黑描邊、微光                                                       |
| `heavy`   | 27   | 同上，加大                                                               |
| `thunder` | 27   | 白核藍光                                                                 |
| `crit`    | 36   | 金漸層字、四向 drop-shadow 描邊、暖光                                    |
| `burst`   | 46   | 白藍漸層字、強藍光；上方「雷爆」楷書小標（19px，深藍底光），下方一道光線 |
| `hurt`    | 24   | 朱紅（玩家受傷）                                                         |
| `break`   | 34   | 「破防」金橘漸層字、紅暈                                                 |
| `evade`   | 28   | 「閃」玉白、綠暈                                                         |
| `stun`    | 22   | 「麻痺」白藍                                                             |

層級：一般 < 重擊/雷擊 < 暴擊 < 雷爆。顏色只用三組（白、金、藍），加上玩家受傷的紅，避免彩虹。

### 波次 / 力竭橫幅

- 筆刷底（`banner-stroke.svg`）+ 金箔楷書 + 兩側祥雲 + 一層淡金光暈。寬度隨字長（`max-content`，最小 `min(84vw, 600px)`），英文也不會溢出。
- **進場**：容器 160 ms 淡入並由上方落下（600 ms）；筆刷由 30% 寬橫向展開（680 ms）；字距由 .62em 收到 .26em（900 ms）並淡入；
  祥雲延遲 220 ms 由字旁向外滑出。
- **退場**：整組 420 ms 淡出上移；內部各層等到完全透明後（440 ms）才瞬間歸位，所以退場時不會看到各層各自倒播。
  技巧：可見與隱藏兩種狀態各自定義 `transition`（瀏覽器用「目的狀態」的 transition）。
- **力竭（`.is-defeat`）**：筆刷去色變暗，字改為白→朱紅漸層。
- 分格動畫：`screenshots/ui-banner-anim.png`。

### 提示牌（toast）

頂部中央，回紋框面板 + 金色字，淡入下移。連線狀態或挂機標示出現時自動往下讓位（`:has()`）。

### 挂機標示（`.xm-auto-badge`）

- 頂部中央的深青玻璃牌：左側一個旋轉的玉色環（表示「正在自動進行」），金箔楷書「挂機中」，細金線隔開的小字提示
  （桌機「按 T 或移動即可接管」、觸控「移動或出招即可接管」）。左緣一抹玉色暈，與玉印按鈕呼應。
- 出現時下滑淡入；用 `hidden` 屬性隱藏，所以 CSS 必須寫 `[hidden] { display: none }`（否則 `display: flex` 會蓋掉 `hidden`）。
- 觸控版改到氣血面板右側（`left` 依血條寬度算出），避免在窄手機上壓到面板；矮螢幕（≤ 480px）縮小內距與字級，
  且挂機中時把橫幅下移到 30% 高，三者不重疊。

### 連線狀態（`.xm-net-status`）

- 頂部中央的小膠囊（觸控版同挂機標示，放在氣血面板右側），在挂機標示之上；前面一顆狀態燈。
- `is-connecting`：金燈慢閃。`is-online`：玉燈（只在斷線後恢復時短暫出現）。`is-offline`：暗紅燈、字變淡（單機繼續玩，不搶眼）。
- `is-reconnecting`：**刻意醒目**——膠囊變大一號、朱紅底、朱紅外框呼吸發光、紅燈快閃。玩家必須注意到輸入可能沒送到伺服器。

### 觸控（`input/touch.css`）

- **尺寸**：搖桿 `clamp(112px, 31vmin, 150px)`、攻擊 `clamp(84px, 25vmin, 114px)`、技能 `clamp(56px, 16vmin, 72px)`、御劍 `clamp(54px, 15vmin, 70px)`；
  每顆按鈕的可點範圍再外擴 8px（攻擊 14px）。全部位置加上 `env(safe-area-inset-*)`。
- **搖桿**：回紋環（`joystick-ring.svg`），閒置 72% 不透明；搖桿頭是金框玉珠（祥雲淺刻紋），按住時發綠光。
- **技能群**：右下扇形排列（攻擊為中心，閃避、驚雷步、天雷引在第一圈，御劍在第二圈），背後一層暗色放射漸層托底，避免亮地面吃掉按鈕。
- **按鈕**：刻紋 + 錐形金圈、頂端玉菱鑲嵌、內圈細線；面板深青玻璃 + 玉色內線；冷卻、就緒、停用表現與桌機技能列一致。
- **挂機（`.xm-auto-btn`）**：與御劍同款的玉印（同尺寸），放在第二圈、御劍左下方（`r2` 方向 −0.8, −0.6），離常用技能有距離以免誤觸。
  - 關：玉印降飽和、略暗，讀起來是「未啟用」。
  - 開（`.is-on`，同時 `aria-pressed="true"`）：玉色提亮、字轉白並微發光、外框與玉色光暈呼吸（1.8 s）；
    外圈一道玉白＋金白兩段弧的光環旋轉（2.4 s），背後一片深色圓暈托底，在亮地面上也看得出「正在運轉」。
  - 與御劍飛行中的反轉配色（金底玉字）刻意不同，兩個印同時啟用也分得清。

### 除錯面板與直式提示（`hud.css`）

- 除錯面板：墨色玻璃、左側金線、等寬字。直式手機（寬 ≤ 600px）時下移到 +160px、9px 字，避開觸控血條面板與直式提示。
- 直式提示：+96px，楷書金字、金色圖示微光；英文副行用襯線。

## 7. 圖層順序（z-index）

| 層                               | z   | 說明                           |
| -------------------------------- | --- | ------------------------------ |
| 全螢幕閃光                       | 6   | `screen-flash.ts`              |
| 觸控                             | 10  |                                |
| 怪物血條                         | 11  | `.xm-ebars`                    |
| 傷害數字                         | 12  | 疊在怪物血條上，但在玩家資訊下 |
| 技能列                           | 13  |                                |
| 玩家血條                         | 14  | `.xm-player`                   |
| 橫幅、提示牌、挂機標示、連線狀態 | 15  |                                |
| 除錯 / 直式提示                  | 20  | `.xm-hud`                      |

`.xm-chud` 本身**不設** z-index（不形成堆疊脈絡），所以它的子層能和傷害數字交錯排序。

## 8. 標記（DOM）

- 樣式完全套在客戶端 #1 既有的 class 上；`ui/*.ts`、`input/*.ts` 的邏輯與結構沒有改動。
- 唯一新增的 TS 是 `ui/skill-bar.ts`（純呈現：建 DOM、吃冷卻與狀態）。介面：
  `createSkillBar(container) → { setCooldowns, setCombatEnabled, setFlightActive, dispose }`，與觸控控制同形，可在 `createInput` 裡非觸控時建立並轉發。
  **尚未接進遊戲**（見交接檔「待總監決定」）。

## 9. 技巧與坑

- `-webkit-text-stroke` 與 `text-shadow` 都畫在 `background-clip: text` 漸層之上，會把漸層字弄髒。漸層字一律用四個 `drop-shadow` 疊出描邊。
- 行內 SVG 圖示不能用 `id` 漸層（同頁重複 id；`display: none` 的那份被引用時 Chrome 不畫）。用 class + CSS 變數上色。
- `filter` 先於 `mask` 套用：要發光的形狀不能用 `mask-image` 做，改用背景圖。
- 八角面板用 `clip-path: polygon(30.2% 0, 69.8% 0, 100% 30.2%, …)`，內縮 11.7% 剛好貼齊 `slot-octagon.svg` 的內緣。
- 順時針冷卻掃描：`conic-gradient(transparent 0 calc((1 - var(--cd)) * 360deg), 亮邊 0 +2.5deg, 暗色 0)`。
- 桌機 / 觸控版面切換用 `:has(> .xm-skillbar)`、`:has(> .xm-touch)`，不需要 JS 加 class。
- 重新觸發一次性動畫（`.is-ready`）要先移除 class、讀一次 `offsetWidth` 再加回（`skill-bar.ts`、`touch.ts` 都這麼做）。

## 10. 實驗台與驗證

### 實驗台

- `http://localhost:<port>/src/ui/lab/ui-lab.html?backend=webgl2`：明亮草地河流背景（`ui/lab/backdrop.svg`）上擺出全部 HUD，包含三個遠端玩家名牌（友方未受傷、友方受傷、敵方受傷）。
- 參數：

| 參數                                            | 說明                                                |
| ----------------------------------------------- | --------------------------------------------------- |
| `touch=0\|1`                                    | 桌機技能列 / 觸控控制（預設依 `pointer: coarse`）   |
| `t=<秒>`                                        | 起始時間（冷卻進度、雷勁）                          |
| `freeze=<秒>`                                   | 在該時間凍結（截圖用；傷害數字在凍結前 0.3 s 生成） |
| `hp`、`hpFrom`                                  | 目前血量與受擊前血量（看殘影）                      |
| `banner=0\|defeat`                              | 不顯示橫幅 / 力竭橫幅                               |
| `toast=1\|on`                                   | 顯示「靜音 / 聲音開啟」提示牌                       |
| `fly=1`                                         | 御劍飛行狀態                                        |
| `flash=thunder\|burst\|hurt`                    | 全螢幕閃光                                          |
| `auto=1`                                        | 挂機中：玉印按鈕亮起＋挂機標示                      |
| `net=connecting\|reconnecting\|online\|offline` | 連線狀態膠囊                                        |
| `names=0`                                       | 不顯示遠端玩家名牌（量字體下載量用）                |
| `lang=en`                                       | 英文                                                |

- `window.__lab`（`hud`、`floats`、`skillBar`、`touch`）可在主控台直接呼叫，例如 `__lab.hud.banner('墨妖來襲', 1.2, 'wave')` 看進退場。
- `ui/lab/art.html?h=96`：全部 SVG 素材一覽。

### 截圖

```bash
cd apps/client && npx vite --port 5206 --strictPort --bypass-lock
node scripts/screenshot.mjs "http://localhost:5206/src/ui/lab/ui-lab.html?backend=webgl2&touch=0&t=4&freeze=4.35&toast=on" screenshots/ui-lab-desktop.png
node scripts/screenshot.mjs "http://localhost:5206/src/ui/lab/ui-lab.html?backend=webgl2&touch=1&t=4&freeze=4.35" screenshots/ui-lab-mobile.png --mobile
```

- **遊戲畫面**：多人同時改檔時開發伺服器會整頁重載，Playwright 會報「Execution context was destroyed」。
  另開一個不監看檔案的伺服器（設定 `server: { hmr: false, watch: { ignored: ['**/*'] } }`），改了 CSS 要重啟它。
- 雲端容器用 swiftshader 跑得很慢：加 `quality=low`，先點一下畫面再按住 S 走 10 秒左右讓怪進鏡頭；
  之後用開發掛鉤 `window.__xianmi.fake(style, id)` 生出各種傷害數字（只在 DEV 存在）。
- 交付前：`pnpm --filter @xianmi/client typecheck`、`pnpm build`。

## 11. 待決事項

- 桌機技能列接進 `input/input.ts`（4 行，見交接檔）。
- 傷害數字在怪群中會互相重疊：建議 `damage-numbers.ts` 對同一幀、同一目標的數字做小幅錯位（邏輯屬客戶端 #1）。
