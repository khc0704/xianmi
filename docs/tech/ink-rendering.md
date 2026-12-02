# 水墨渲染技術說明

> 負責：技術美術 #1（`apps/client/src/render/`）。交接狀態見 `docs/handoff/ta-ink-rendering.md`。
> 程式碼刻意少註解；概念、調參、共用 API 都寫在這裡。

## 1. 總覽

畫面是「紙上的墨」，不是「打光的 3D 加濾鏡」：

1. **材質**（`materials.ts`）把每個表面算成一個純量「墨值」v，量化成墨五色，再查色。不用 three.js 的燈光。
2. **霧**（`atmosphere.ts`）依距離把一切淡回紙色（遠淡近濃、留白）。
3. **後處理**（`ink-post.ts`，僅 `quality.postProcessing`）加上筆觸描邊、墨暈、宣紙紋理、暗角。
4. **低畫質**（無後處理）：材質本身仍有墨階、濕邊、邊緣變深（fresnel）與地面紙紋，單看材質仍是水墨。

全部用 TSL 寫，WebGPU 與 WebGL2 兩個後端同一套程式碼。只從 `three/webgpu`、`three/tsl` 匯入。

| 檔案 | 職責 |
|---|---|
| `renderer.ts` | `createRenderer`（契約）、後端選擇、後處理開關 |
| `ink-post.ts` | `createInkPost`：場景 MRT pass ＋ 全螢幕合成 |
| `materials.ts` | 墨值管線的 TSL 積木與 `createInkMaterial` |
| `palette.ts` | 墨五色、顏料色 |
| `context.ts` | 共用 uniform 與 `renderState` |
| `textures.ts` | 程序化貼圖（墨階、雜訊、宣紙） |
| `tsl-utils.ts` | GPU 雜湊 |
| `random.ts` | CPU 端決定性亂數與雜訊 |
| `geometry.ts` | 幾何工具：`ink` 屬性、合併、變形、管狀 |
| `layout.ts` | 場景佈局唯一來源（CPU 與 TSL 共用） |
| `terrain.ts` | 地面、懸崖、遠山 |
| `flora.ts` | 植物與石頭（instancing） |
| `atmosphere.ts` | 霧、雲霧、落花 |
| `scenery.ts` | `buildScenery`（契約） |
| `characters.ts` | `createCultivator`（契約） |
| `debug/lookdev.*` | 調光台 |

## 2. 墨值與色盤（`palette.ts`）

墨值 v ∈ [0, 1]，0 最濃、1 是紙。六個停點，色值取自 `docs/art-direction.md`：

| v | 常數 `INK.*` | 名稱 | sRGB |
|---|---|---|---|
| 0.0 | `jiao` | 焦墨 | `#1a1714` |
| 0.2 | `nong` | 濃墨 | `#3a352f` |
| 0.4 | `zhong` | 重墨 | `#6b645a` |
| 0.6 | `dan` | 淡墨 | `#a59d8e` |
| 0.8 | `qing` | 清墨 | `#cfc6b4` |
| 1.0 | `paper` | 紙 | `#efe6d2` |

顏料 `PIGMENT_HEX`（只作點綴，不作大面積填色）：

| 鍵 | 名稱 | 元素 | sRGB |
|---|---|---|---|
| `cinnabar` | 朱砂 | 火 | `#c0392b` |
| `gamboge` | 藤黃 | 雷 | `#e0a526` |
| `azurite` | 石青 | 水／冰 | `#2e6f9e` |
| `indigo` | 花青 | 風 | `#4a6670` |
| `malachite` | 石綠 | 木 | `#3f8a68` |
| `ochre` | 赭石 | 土／金 | `#9a5b34` |
| `seal` | 印章紅 | UI 點綴 | `#b22222` |

**改墨色：只改 `INK_HEX`**。墨階貼圖、霧、後處理、UI 以外的所有顏色都從這裡來。
`inkColors`、`paperColor`、`pigmentColor(name)` 是 linear 空間的 `Color`。

## 3. 墨材質（`materials.ts`）

`createInkMaterial(opts)` 回傳 `MeshBasicNodeMaterial`（無燈光），每像素計算：

```
lit = inkLight(N)                     // 半 Lambert 0.72 + 天光 0.28，光源方向 context.towardSun
v   = tone − shade·(1 − lit)          // tone = 受光面墨值，shade = 背光面下沉量
    + brush·(noise − 0.5)             // 世界座標筆觸雜訊；streak = 垂直皴法
    − rim·smoothstep(.55, .92, rimFactor)  // 輪廓變深，無後處理也有「描邊感」
    + toneOffset
{q, edge} = quantizeInk(v, softness)  // 墨分五色，edge = 色階交界的濕邊遮罩
col = inkRamp(q) · (1 − edge·wetEdge) // 交界處積墨
col = pigmentWash(col, q, pigment, amount)
col = mix(col, paper, fadeToPaper)
```

之後 `scene.fogNode` 再把距離淡入紙色。

### `InkMaterialOptions`

| 選項 | 預設 | 意義 |
|---|---|---|
| `tone` | 0.6 | 受光面墨值（0 焦 … 1 紙）。`vertexInk` 時改用屬性 `ink.x` |
| `shade` | 0.4 | 背光面下沉多少墨值（0.2 = 一階） |
| `pigment` | — | 顏料名（`PigmentName`）或 `Color` |
| `pigmentAmount` | 0 | 顏料量 0..1。`vertexInk` 時改用 `ink.y` |
| `vertexInk` | false | 從 vec3 屬性 `ink` 讀：x 墨值、y 顏料量、z 自由用途（擺動權重、霧化等） |
| `brush` | 0.12 | 筆觸雜訊振幅（墨值單位，0.1 ≈ 半階） |
| `brushScale` | 0.6 | 筆觸頻率（每公尺） |
| `streak` | false | 陡面用垂直長筆（皴），平面用圓形暈染 |
| `brushChannel` | `'g'` | 圓形筆觸用的雜訊通道：`'g'` 暈染、`'b'` 細點（松針） |
| `rim` | 0.35 | 輪廓變深量（墨值單位） |
| `softness` | 0.08 | 量化柔和度（0 硬色階 … 0.5 不量化） |
| `wetEdge` | 0.12 | 色階交界積墨變深量 |
| `outline` | 1 | 後處理描邊權重（0 無、1 一般、2 加粗） |
| `flatShading` | false | 平面著色（石頭的切面感） |
| `side` | `FrontSide` | |
| `positionNode` | — | 頂點位移（在 instancing 之後執行，見坑） |
| `toneOffset` | — | 額外墨值偏移（float node） |
| `fadeToPaper` | — | 0..1，把最終顏色推向紙（遠山雲腳、崖底） |

回傳的 `InkMaterial.inkUniforms.{tone, shade, pigmentAmount}` 可在執行期調整（例如受擊閃白、死亡淡出）。

### 共用積木（穩定 API，其他技術美術會引用，請勿改簽名）

| 匯出 | 用途 |
|---|---|
| `inkRamp(v)` | 墨值 → linear 顏色（相鄰停點間線性內插） |
| `quantizeInk(v, softness?)` | → `{ q, edge }`：量化後墨值與濕邊遮罩 |
| `inkLight(normal?)` | 0..1 受光量（畫家光） |
| `rimFactor(normal?)` | 0 正對鏡頭 … 1 輪廓 |
| `brushNoise(scale, streak, normal?, channel?)` | 世界座標筆觸雜訊 0..1 |
| `pigmentWash(ink, q, pigment, amount)` | 顏料罩染：墨越濃顏料越暗 |
| `noiseAt(uv, channel)`、`paperAt(uv)` | 取樣共用雜訊／宣紙貼圖 |
| `colorUniform(color)` | 顏色 → vec3 uniform（`Color` uniform 型別是 `'color'`，TSL 向量運算不接受） |
| `applyOutlineMRT(material, weight)` | 自訂 NodeMaterial 也要寫描邊緩衝時呼叫 |
| `applyTransparentMRT(material)` | 透明材質（煙、光暈、影子）一定要呼叫，否則四邊形邊緣會被描邊 |
| `createInkMaterial(opts)` | 見上 |

`palette.ts`：`INK_HEX`、`INK`、`PAPER_HEX`、`PIGMENT_HEX`、`PigmentName`、`inkColors`、`paperColor`、`pigmentColor`。
`tsl-utils.ts`：`hash12(vec2)`、`hash11(float)` → [0,1)，不用 `sin()`（行動 GPU 上 `sin` 雜湊精度差）。
`context.ts`：`towardSun`（指向光源）、`windVector`（XZ 風）、`focusPoint`（鏡頭焦點，`Scenery.update` 每幀更新）、`paperUniform`、`renderState.writeOutlineBuffer`。
`geometry.ts`：`paint`、`paintBy`、`place`、`mergeGeometries`、`displace`、`tube`。

### 自訂 NodeMaterial 的規則

- 顏色一律從墨值經 `quantizeInk` → `inkRamp` 得來，顏料用 `pigmentWash`；不要直接寫 RGB。
- 不透明：`applyOutlineMRT(material, weight)`；透明：`applyTransparentMRT(material)`。兩者在後處理關閉時都是 no-op。
- 特效需要「發光」時用紙色或顏料淡入，不要超過 1.0（`NoToneMapping`，色盤即最終色）。

## 4. 後處理鏈（`ink-post.ts`）

```
pass(scene, camera) + MRT { output, normal: vec4(packNormalToRGB(normalView), 描邊權重) } + depth
  → 全螢幕合成：描邊 → 墨暈 → 積墨 → 宣紙 → 暗角
RenderPipeline(renderer, composite)
```

1. **描邊**：在半徑 r 處取樣鄰點（高畫質 8 方向，其他 4 方向）。深度用「相對深度差」只畫在前景一側；法線夾角產生摺痕線。r 隨低頻螢幕雜訊（筆壓）、距離（近粗遠細）、材質權重（≥1.2 加粗）變化。再乘飛白（乾筆斷續）與距離淡出（遠山無線）。
2. **墨暈**：四個斜向鄰點中最暗者滲入較亮像素。
3. **積墨**：鄰點平均比自己亮時（淡墨面邊緣）變深。
4. **宣紙**：纖維、紙漿顆粒、斑駁；墨越濃顆粒越明顯（礬面吸墨不均）。
5. **暗角**：四角淡回紙色（留白），角落略舊黃。

### 調參（`gfx.ink`，皆為 TSL uniform，執行期改 `.value` 即生效）

| 旋鈕 | 預設 | 意義 |
|---|---|---|
| `outlineWidth` | 1.35 | 描邊半徑（CSS px，筆壓／距離縮放前） |
| `outlineStrength` | 0.92 | 描邊不透明度 |
| `depthThreshold` | 0.035 | 相對深度差開始成線（2.5 倍處飽和） |
| `normalThreshold` | 0.32 | 1 − cos(法線夾角) 開始成摺痕線 |
| `widthVariation` | 0.85 | 線寬沿筆畫變化（0 = 均勻） |
| `dryBrush` | 0.35 | 飛白斷續（0 = 實線） |
| `jitter` | 0.7 | 線條抖動（CSS px） |
| `outlineFadeNear` / `outlineFadeFar` | 45 / 220 | 描邊開始／結束淡出的視距（m） |
| `bleedRadius` | 2.2 | 墨暈半徑（CSS px） |
| `bleed` | 0.35 | 墨暈量 |
| `edgeDarken` | 1.4 | 積墨強度 |
| `paperStrength` | 1.0 | 宣紙紋理總強度 |
| `paperScale` | 1.0 | 宣紙紋理尺度（每貼圖像素幾個 CSS px） |
| `vignetteFade` | 0.55 | 邊緣淡回紙色 |
| `vignetteDark` | 0.16 | 角落變暗 |

範例：主控台 `gfx.ink.outlineWidth.value = 2`（若 main.ts 有暴露 `gfx`）。

## 5. 霧（`atmosphere.ts`，`scenery.fog`）

`fogFactor = pow(smoothstep(near, far, 視距), 0.75) · max`，顏色 `paperUniform`；`scene.background` 也是紙色。

| 旋鈕 | 預設 | 意義 |
|---|---|---|
| `near` | 32 | 開始淡出的視距（m） |
| `far` | 330 | 達到 `max` 的視距（m） |
| `max` | 0.94 | 最遠處淡出比例（< 1 讓最遠山仍留一點墨影） |

## 6. 程序化貼圖（`textures.ts`）

| 貼圖 | 大小 | 通道（0.5 為中性） |
|---|---|---|
| `inkRampTexture` | 6×1，sRGB，線性過濾 | 焦、濃、重、淡、清、紙；墨值 v 取樣於 u = (5v + 0.5) / 6 |
| `noiseTexture` | 256²，可平鋪 | R 大塊暈染、G 中頻筆觸、B 細顆粒（飛白）、A 8:1 拉長紋（皴） |
| `paperTexture` | 512²，可平鋪 | R 紙漿顆粒、G 纖維、B 大範圍斑駁、A 中頻雲紋 |

全部開機時在 CPU 產生一次（快取），不用任何圖檔。墨階貼圖直接寫 sRGB 位元組並標記為 sRGB。

## 7. 場景（`layout.ts`、`terrain.ts`、`flora.ts`、`atmosphere.ts`）

座標：公尺；畫面上方 = 世界 −Z（北）。

- **平台（仙山之巔）**：y = 0 平地，崖緣半徑 `rimRadius(θ)`（北邊約 40 m、南邊約 66 m）。`CLEAR_RADIUS = 25` 內只有草（移動測試區）。
- **溪流**：從 `STREAM_ORIGIN (1, −10)` 沿 `STREAM_DIR` 往東北，兩組正弦彎曲；西南端流入 `LAKE (−40, 19)`。原點北方 u = −6 處有五塊踏石。
- **地面**：留白為主＋幾塊水彩暈染（邊緣暈開變深）、道具接觸陰影、岸邊漸層乾筆、崖緣積墨、兩層點苔、水面留白＋漣漪線、岸線與崖線。地面資料貼圖（256²，覆蓋 ±90 m）：R 接觸陰影、G 苔點密度、B 草地暗度。
- **懸崖**：崖面向內收（浮空仙山），從上方看崖緣俐落；往下淡入紙色。
- **遠山**：四圈山峰立於雲海中，70% 在北半邊（鏡頭永遠朝北）。山脊為 ridged noise，山腳以波浪雜訊線淡入紙（雲腳）。花青點綴。
- **道具**（每種變體一個 `InstancedMesh`）：崖邊迎客松（向外傾）、散松、東側竹林、水邊三株梅（朱砂，落花來源）、崖石／湖石／踏石、草叢與岸邊蘆葦。草、竹、松在頂點著色器隨 `windVector` 擺動（權重 = `ink.z`）。
- **雲霧**：`InstancedMesh` 四邊形。35% 是焦點附近的低空薄霧（在 90×60 m 窗內循環），其餘是崖下雲海。烘雲托月：白色雲心＋淡墨外緣，接近角色與鏡頭時變淡。
- **落花**：GPU 全動畫（`instanceIndex` 雜湊），在焦點周圍 56×9×40 m 的盒子內循環；75% 朱砂梅瓣、25% 墨葉。數量 = clamp(`particleBudget`·0.3, 40, 600)，其餘預算留給戰鬥特效。

**構圖幾何**：遊戲鏡頭俯角 50°、FOV 40°，畫面頂端在水平線下 30°，永遠看不到天際。所以遠山放在平台**下方**的雲海裡：走到北緣（或飛行時鏡頭拉高）就能看到山從雲中升起。改佈局只改 `layout.ts`；`terrain.ts` 的 `streamTSL` / `lakeTSL` / `rimTSL` 是它的 GPU 鏡像，兩邊公式必須同步。

## 8. 佔位修士（`characters.ts`）

- 造型：長袍（車削＋腰帶飄帶）、交領（白內襯 V 字）、朱砂腰帶、髮髻＋玉簪、長髮、背後斜背劍鞘、大袖。一個顏料點綴（朱砂）。
- 階層：`root > body`（前傾支點在腳）`> robe, torso`（腰部支點 y = 1.0）`> sleeveL, sleeveR`；`sword` 直接掛在 `root`。
- 動畫：呼吸、行走上下與左右擺、隨 `speed01` 前傾、袍擺在頂點著色器中依 `swayBack` / `swaySide` / `flutter` 擺動（權重隨離腰距離增加）。
- 御劍：`flying` 變 true 後 0.42 s 內劍沿二次貝茲曲線從背後劍鞘飛過頭頂、旋轉一圈、放大 2.3 倍，平躺於腳下；落地 0.55 s 反向。飛行姿勢：右手劍指在胸前、左手收在背後、袍擺高頻飄動、身體前傾。
- 接觸陰影：透明噪點圓盤，貼地（y ≈ 0.03），隨高度縮小變淡。
- Draw calls：6（袍、上身、兩袖、劍、影子）。

## 9. 調光台（`debug/lookdev.html`）

開發伺服器上開 `/src/render/debug/lookdev.html?backend=webgl2&...`，第 10 幀會在主控台印出 `drawCalls` / `triangles`。

| 參數 | 意義 |
|---|---|
| `fly=1`、`alt=m` | 御劍姿勢、離地高度 |
| `speed=0..1` | 移動速度 |
| `yaw=deg` | 角色朝向 |
| `pitch=deg`、`dist=m` | 鏡頭俯角、距離（預設 20°、4.5 m） |
| `at=x,z` | 角色位置 |
| `t=s` | 首幀前先模擬幾秒動畫（例如起飛中段 `t=0.2`） |
| `freeze=1` | 停止動畫 |
| `scenery=0` | 只有角色，紙色背景 |
| `cam=game` | 模擬遊戲鏡頭（俯角 50°、20 m、FOV 40°） |
| `cam=flight` | 模擬飛行鏡頭（55°、27 m） |
| `quality=low|medium|high` | 畫質（由 `platform/quality` 讀取） |

## 10. 效能

- `renderer.info` 實測（調光台 `cam=game`，原點）：

  | 畫質 | Draw calls | 三角形 |
  |---|---|---|
  | high | 19 | 202k |
  | medium（含行動裝置） | 19 | 167k |
  | low | 19 | 142k |

  組成：地面、懸崖、遠山 3；道具 7 個 instanced 變體（松 ×2、竹、梅、立石、平石、草）；落花 1；雲霧 1；角色 6。
- 材質、貼圖、幾何都在載入時一次建好；每幀 CPU 工作只有雲霧矩陣（≤18 個）與角色骨架。
- 畫質分級：草 2600 / 1500 / 700；雲霧 18 / 18 / 10；描邊取樣 8 / 4 / 4 方向；低畫質無後處理（材質＋地面世界紙紋撐起水墨感）。
- SwiftShader（無頭 Chromium）的幀率不具代表性，需在實機量測。

## 11. 坑

- **呼叫順序**：`createRenderer` 必須先於 `buildScenery` / `createCultivator`，它設定 `renderState.writeOutlineBuffer`，材質建立時讀取。後處理關閉時若仍設定 `mrtNode`，會破壞內部 sRGB framebuffer。
- **透明物件與描邊**：場景 MRT 的 `normal` 附件使用 `MaterialBlending`；透明材質寫 alpha 0，混合後等於不寫。忘了 `applyTransparentMRT` → 四邊形邊緣出現黑線。
- `positionNode` 在 instancing 之後執行：`positionLocal` 已含 instance 矩陣，世界座標位移要直接加。
- `normalView` 在背面已自動翻轉，雙面材質不用再處理。
- `three/addons` 的 BufferGeometryUtils 會匯入裸 `three`（專案禁止），所以 `geometry.ts` 自己實作 `mergeGeometries`（只保留 `position`、`normal`、`ink`）。
- `MeshBasicMaterial` 的型別沒有 `flatShading`，但 node builder 會讀取；用 `Object.assign` 設定。
- r187 已棄用舊名：用 `packNormalToRGB` / `unpackRGBToNormal`，`RenderPipeline`（舊 `PostProcessing`）。
- 截圖一律 `?backend=webgl2`；開發伺服器若與他人衝突，加 `--bypass-lock`。
