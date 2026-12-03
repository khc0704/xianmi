# 交接：材質／光影／調色 look-dev（技術美術 #3）

> 最後更新：2026-12-03 03:00 UTC。接手者先讀本檔，再讀 `docs/tech/rendering.md` §10。

## 目標

監製評語：「材質像二十年前的網頁遊戲」。本任務把地表、草、河水、光影與調色拉到寫實光影的東方正面修仙（`docs/art-direction.md`）。

1. 河水：深淺色（淺灘透出河床、中央深翠）、菲涅耳天空反射、順流動的法線漣漪、柔和岸邊浪花、陽光閃點；手機要便宜。
2. 光影與後處理：AO（high GTAO，medium 也要有）、電影感色調映射（AgX / ACES 比較）、暖高光冷陰影、克制飽和度、亮部 bloom、暗角、往崖緣的空氣透視；檢查太陽方向與陰影柔和度；medium 也要好看。
3. 草：照片素材的草叢卡片、地面透出、疏密與高度色彩變化、苜蓿／苔蘚斑塊、成簇野花、路與石頭旁淡出。
4. 地表材質：消除貼圖重複（巨觀變化、高度混合圖層）、法線強度、粗糙度變化。

## 檔案所有權

我的：`terrain.ts`、`grass.ts`、`surfaces.ts`、`post.ts`、`lighting.ts`、`sky.ts`、`atmosphere.ts`、`palette.ts`、`materials.ts`、新檔 `water.ts`。
不是我的：`renderer.ts`、`assets.ts`（總監）；`courtyard.ts`、`trees.ts`、`flora.ts`、`waterfall.ts`、`rim-props.ts`、`scenery.ts`（技術美術 #1）；`character-*.ts`（技術美術 #2）。
`terrain.ts` 的 `plazaGround(ground, {pave, marble, dirt, waterDistance, normals})` 呼叫是技術美術 #1 的介面，不可改；要改先告訴總監。

## 已完成

- 「之前」截圖：`screenshots/lookdev/before-{high,medium,mobile}.png`（`?backend=webgl2`，1280×720 DPR 2；手機 iPhone 13 橫向 844×390，medium）。截圖時隱藏 DOM UI，只留 canvas。
- 河水 `water.ts`：`rippleField(flow)`（程序化 128² 可平鋪斜率貼圖，兩層沿水流捲動）＋ `riverShading({distance, flow, ripple, bed, obstacles})`。地面材質（`terrain.ts` 兩個版本）改用它：河床貼圖加折射位移、依深度吸收（紅最快 → 淺灘青綠、深處翠綠）、岸邊碎浪花、岸上濕土帶、陽光閃點寫進 `emissiveNode`（會 bloom）。
- `palette.ts` 新增 `riverDeep`、`riverShallow`、`riverFoam`（沒改 `water` / `foam`，瀑布仍用舊色）。
- `post.ts`：bloom 輸入 = 自發光 + 場景超過 `highlightKnee` 的亮部；GTAO 也開在 medium（半解析度、8 樣本）；調色改成正向 smoothstep（SwiftShader 反向 smoothstep 不可靠）＋輕微 S 曲線對比；暫時支援 `?tonemap=aces|agx|neutral` 比較用。
- `lighting.ts`：陰影柔邊 `shadow.radius`（medium 2、high 3 texel）。
- `atmosphere.ts`：距離霧改成指數型空氣透視（near 22、far 380），高度霧改正向 smoothstep。
- 草叢照片圖集（處理中，見下）。

## 進行中

- 色調映射比較截圖 `screenshots/lookdev/t-{aces,agx,neutral}.png`。

## 下一步

1. 選定色調映射；若不是 ACES，請總監把 `renderer.ts` 的 `toneMapping` 一起改（low 沒有後處理，用的是 renderer 的設定），然後移除 `?tonemap`。
2. 「之後」截圖 → 中期報告給總監。
3. 草（`grass.ts`）改成照片草叢卡片（圖集 `textures/meadow_atlas/diff.webp`）。
4. 地表反重複。

## 陷阱

- 截圖要用無 HMR 的 Vite（scratchpad `vite.nohmr.mjs`，port 5208），截圖時不要改檔（模組載入完之前改會混到新版本）。
- 反向 `smoothstep(大, 小, x)` 在 SwiftShader 不可靠，寫成 `1 - smoothstep(小, 大, x)`。
- 著色器出現 NaN 會經 bloom 把整個畫面變白（負數的 `pow`、兩端相同的 `smoothstep`、零向量 normalize）。
- 同機有其他工程師在跑 Chromium，不要 `pkill chromium`。
