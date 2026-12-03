# 交接：材質／光影／調色 look-dev（技術美術 #3）

> 最後更新：2026-12-03 03:40 UTC（任務完成，已交最終報告）。接手者先讀本檔，再讀 `docs/tech/rendering.md` §10。

## 目標

監製評語：「材質像二十年前的網頁遊戲」。本任務把地表、草、河水、瀑布、光影與調色拉到寫實光影的東方正面修仙（`docs/art-direction.md`）。

1. 河水：深淺色（淺灘透出河床、中央深翠）、菲涅耳天空反射、順流動的法線漣漪、柔和岸邊浪花、陽光閃點；手機要便宜。
2. 光影與後處理：AO（high GTAO，medium 也要有）、電影感色調映射、暖高光冷陰影、克制飽和度、亮部 bloom、暗角、往崖緣的空氣透視；陰影柔和度；medium 也要好看。
3. 草：照片素材草叢、地面透出、疏密與高度色彩變化、苜蓿／苔蘚斑塊、成簇野花、路與石頭旁淡出。
4. 地表材質：消除貼圖重複、高度混合圖層、法線強度、粗糙度變化。
5. 瀑布（後來交給我）：水幕與水霧配合河的色調，北岩台瀑布落點加浪花。

## 檔案所有權

我的：`terrain.ts`、`grass.ts`、`surfaces.ts`、`post.ts`、`lighting.ts`、`sky.ts`、`atmosphere.ts`、`palette.ts`、`materials.ts`、`water.ts`（新）、`waterfall.ts`（技術美術 #1 完工後交給我）、`assets.ts` 的 `loadSpriteAtlas`（總監同意的附加匯出）。
不是我的：`renderer.ts`（總監）；`courtyard.ts`、`trees.ts`、`flora.ts`、`rim-props.ts`、`scenery.ts`、`terrace.ts`（技術美術 #1）；`character-*.ts`（技術美術 #2）。
`terrain.ts` 的 `plazaGround(ground, {pave, marble, dirt, waterDistance, normals})` 呼叫是技術美術 #1 的介面，不可改。

## 已完成

- 截圖（`screenshots/lookdev/`，`?backend=webgl2`，1280×720 DPR 2；手機 iPhone 13 橫向 844×390、medium；截圖時隱藏 DOM UI）：
  `before-*`（開工前）、`mid-*`（水＋調色，中期報告）、`after-*`（最終）、`cmp-*`（上下對照）、`t-{aces,agx,neutral}`（色調映射比較）、`after-fall.png`（瀑布）。
- 河水 `water.ts`＋`terrain.ts`：見 rendering.md §10。中期報告已獲總監認可。
- 調色 `post.ts`：ACES（不改 renderer）、暖高光冷陰影、S 曲線、飽和度 0.96、bloom 吃自發光＋場景亮部、GTAO 開到 medium。
- `lighting.ts` 陰影柔邊；`atmosphere.ts` 指數空氣透視；`sky.ts` 新增 `skyReflection`。
- 草 `grass.ts`：照片草叢卡片＋成簇花與苜蓿葉，圖集 `textures/meadow_atlas/diff.webp`（`scripts/build-meadow-atlas.py` 產生，已登記 `docs/assets.md`）。
- 地表 `terrain.ts`：旋轉第二層＋高度混合反重複、lush / dry 色偏、粗糙度變化、法線 × 1.35、苔與苜蓿底色、空隙透出落葉土（與草的 `meadowFields.density` 一致）、溪岸土帶收窄壓暗。
- 瀑布 `waterfall.ts`：水幕改用 `riverDeep` / `riverShallow` / `riverFoam`；`plunge > 0` 的瀑布在落點加順流漂的浪花圓盤（併在水幕同一個 draw，外緣平方淡出）；水霧往 `riverFoam` 混 0.35。
- 量測（HUD 穩定值，出生點）：high 67 draws / 36 萬面、medium 67 / 31 萬、手機 medium 67 / 31 萬、low 42–43 / 36 萬（look-dev 前 low 42 / 44 萬，draw 沒增加、面數下降）。
- 驗證：`pnpm test`（39 檔 453 個測試通過）、`pnpm typecheck`、`pnpm build` 都通過。快照 a991488 裡 `terrain.ts` 的 `.bias(1.5)` 與 `water.ts` 的 `float(strength)` 有型別錯誤，已修正（`bias(float(1.5))`、數字才包 `float`）。

## 下一步（建議）

- 苜蓿葉在 high 的出生畫面不太明顯；若要更像「一片苜蓿」，可把 `clover` 遮罩門檻調低或在 `LEAF_CELLS` 加更小的三出葉圖。
- 仙台石板（技術美術 #1 的 `plazaGround`）在 ACES 下亮部偏白，可請 #1 壓低石板 albedo 約 10%。
- 若手機 medium 的 GTAO 太貴，把 `post.ts` 的 `AO_TIERS.medium.samples` 降到 6 或 `resolutionScale` 0.4。

## 陷阱

- 截圖要用無 HMR 的 Vite（scratchpad `vite.nohmr.mjs`，port 5208）；截圖時不要改檔（模組載入完之前改會混到新版本）。
- 遊戲畫面的 HUD draw 數會在幾秒內跳動（67–111），要取穩定值（同一頁連續取樣）。
- 反向 `smoothstep(大, 小, x)` 在 SwiftShader 不可靠，寫成 `1 - smoothstep(小, 大, x)`。
- 著色器出現 NaN 會經 bloom 把整個畫面變白（負數的 `pow`、兩端相同的 `smoothstep`、零向量 normalize）。
- `TextureNode.sample()` / `texture(t, uv)` 會在建立當下複製 `value`；草的圖集是先用空的 `Texture` 建節點，載入後逐一改 `node.value`，網格在那之前 `visible = false`。
- `rippleField` 的斜率貼圖是 CPU 生成（128²，約數毫秒）。
- 同機有其他工程師在跑 Chromium，不要 `pkill chromium`。
