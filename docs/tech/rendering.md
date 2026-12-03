# 渲染與場景（寫實光影的東方正面修仙）

> 負責：技術美術 #1（世界外觀）。交接狀態見 `docs/handoff/ta-world.md`。美術方向見 `docs/art-direction.md`（D-020 取代水墨方向）。
> 鏡頭固定為斜俯視（D-029，規格見 `docs/tech/camera.md`）：俯角 40°、FOV 38°、地面距離約 16.3 m（飛行 ×1.35，俯角不變）、yaw 0、永不旋轉；畫面上方 = 北 = −z。
> 畫面頂端在水平線下約 21°，在仙台中央只看得到前方約 19 m 的地面；雲海、石柱只在靠近崖緣時入鏡。
> 所以仙台附近的深度靠近處的垂直元素（牌坊、石燈、樹、岩、亭）與它們的陰影；遠景（雲海、石柱、霧）負責崖緣附近的畫面。場景構圖、光向都只為這個角度服務。

## 1. 管線總覽

| 階段 | 檔案 | 內容 |
|---|---|---|
| 渲染器 | `renderer.ts` | `WebGPURenderer`（WebGL2 備援）、ACES Filmic、曝光 1.0、`PCFShadowMap`（low 關陰影） |
| 後處理 | `post.ts` | `RenderPipeline`：場景 MRT（`output` + `emissive`）→ bloom（自發光＋場景超過 `highlightKnee` 的亮部）→ medium / high 加 GTAO → `renderOutput`（ACES）後在顯示空間調色（暖高光 / 青綠陰影 / 輕 S 曲線 / 飽和度 / 暗角）；見 §10 |
| 天空與 IBL | `sky.ts`、`assets.ts` | 程序化天空（背景用）＋ PMREM 環境光（備援）；HDRI 載入後換成 IBL（不當背景） |
| 光 | `lighting.ts` | 太陽方向光（陰影框跟著玩家並對齊 texel）＋半球天光 |
| 霧 | `atmosphere.ts` `applyWorldFog` | 距離霧（空氣透視、向陽暖散射）＋高度霧（高原下方漸變成雲海白） |
| 材質庫 | `surfaces.ts` | 程序化 triplanar PBR（岩、土、草地、樹皮、寺石、瓦、葉、竹、漆、水）＋貼圖 PBR 圖層 |
| 場景 | `scenery.ts` | `buildScenery`（契約）把下列模組組起來 |

畫質分級（`platform/quality.ts` 的 tier）：

| | low | medium | high |
|---|---|---|---|
| 陰影 | 無（改用接觸陰影 blob） | 1024²，半徑 22 m | 2048²，半徑 28 m |
| bloom | 無（沒有後處理） | 有 | 有 |
| GTAO | 無 | 有（半解析度、8 樣本） | 有（半解析度、16 樣本） |
| 陰影柔邊（`shadow.radius`，texel） | — | 2 | 3 |
| 法線貼圖 | 無（地面、GLB 都拿掉） | 有 | 有 |
| 草叢（照片卡片） | 64² 張 / 30 m 方塊，無點綴 | 110² / 44 m，80² 點綴（每個 3 片：花或苜蓿葉） | 140² / 52 m，100² 點綴 |
| 卡片邊緣 | alpha test | alpha-to-coverage（MSAA） | alpha-to-coverage（MSAA） |
| 崖緣 GLB（岩 / 灌木 / 蕨，不投影） | 12 / 0 / 0 | 20 / 8 / 8 | 36 / 18 / 24 |

## 2. 後處理旋鈕（`Gfx.post`，型別 `PostKnobs`，全為 uniform）

| 旋鈕 | 預設 | 說明 |
|---|---|---|
| `bloomStrength` / `bloomRadius` / `bloomThreshold` | 1.15 / 0.55 / 0.05 | bloom 吃 MRT 的 `emissive`＋場景亮部（下一列） |
| `highlightBloom` / `highlightKnee` | 0.35 / 1.1 | 場景線性亮度超過 knee 的部分 × 強度送進 bloom（太陽、水面閃點、濕石反光）；一般受光表面約 ≤ 1，不會泛光 |
| `contrast` | 0.12 | 顯示空間的 smoothstep S 曲線混合量 |
| `warmHighlights` | 0.5 | 亮部往暖金偏（加法偏移，不會把白雲染黃） |
| `tealShadows` | 0.6 | 暗部往青綠偏 |
| `saturation` | 0.96 | ACES 本身會加飽和，這裡稍微收 |
| `vignette` | 0.2 | 輕微暗角 |
| `aoStrength` | 0.65 | medium / high |

**MRT 規則（給技術美術 #2、#3）：**
- `MeshStandardNodeMaterial` / `MeshPhysicalNodeMaterial`：設 `emissiveNode` 就會進 bloom，不用另外處理。
- `MeshBasicNodeMaterial` 要發光：`applyGlowMRT(material, glowColor, alpha?)`。
- 透明材質：`applyTransparentMRT(material)`（emissive 寫 alpha 0，搭配 `MaterialBlending` 不會蓋掉後面的發光）。
- `applyOutlineMRT` 只是過渡期的空函式（水墨描邊已移除），沒有人引用後就刪。

## 3. 光與天空

- `towardSun`（`context.ts`）：(-0.48, 0.78, -0.40) 正規化 —— 太陽在畫面左上後方，影子落向畫面右下（朝鏡頭），立體感最好。
- 太陽 `DirectionalLight` 強度 3.1，色 `sun`；半球光 0.85（`hemiSky` / `hemiGround`）。
- 陰影框：正交，半徑見上表；`follow(focus)` 每幀把中心對齊到光空間的 texel，移動時陰影不會閃。
- 環境光：先用程序化天空的 PMREM（`createSkyEnvironment`，`environmentIntensity` 0.6）；HDRI（`kloofendal_48d_partly_cloudy_puresky_1k.hdr`）載入後取代，強度 0.45。HDRI 不當背景。
- 背景：`scene.backgroundNode = skyBackgroundNode()`（天頂藍 → 地平線淡藍，地平線以下是雲海白）。固定俯角下幾乎看不到天空。

## 4. 霧（`FogKnobs`，`Scenery.fog`）

| 旋鈕 | 預設 | 說明 |
|---|---|---|
| `near` / `far` / `max` | 22 / 380 / 0.85 | 指數型空氣透視：`max × (1 − e^(−3 (d − near) / (far − near)))`；出生點畫面頂端約 8%，崖外 80 m 約 30%，200 m 約 65% |
| `cloudTop` / `cloudBottom` | −10 / −34 | 高度霧：高原以下漸變成雲海色 |
| `sunScatter` | 0.45 | 視線朝太陽時霧偏暖 |

## 5. 材質庫 API（`surfaces.ts`，穩定介面）

- `surfaceNodes(kind, opts) → { color, roughness, height, metalness }`：程序化 PBR 配方。`kind`：`rock`、`earth`、`grassGround`、`bark`、`templeStone`、`roofTile`、`foliage`、`needles`、`blossom`、`bamboo`、`lacquer`。
  `opts`：`scale`（貼圖密度）、`moss`（0–1，朝上的面長苔）、`tint`、`bump`、`space`（`world` / `local`）、`projection`（`triplanar` / `top`，平地用 `top` 只取樣一次）。
- `createSurfaceMaterial(kind, opts)`：直接拿到 `MeshStandardNodeMaterial`（可加 `name`、`side`、`positionNode`、`flatShading`）。
- `applySurface(material, nodes, bump)`、`mixSurfaces(a, b, t)`、`bumpNormal(height, strength)`。
  **`height` 是 0–1，`bump` 的單位是公尺振幅**；預設見 `defaultBump(kind, scale)`。高度只用中低頻雜訊，否則導數 bump 會出現 2×2 方塊雜點。
- `waterNodes({ shallow, foam, flow, scale })`、`createWaterMaterial(opts)`：卷動的多層雜訊、淺深色、泡沫（舊版水，溪湖已改用 `water.ts`，見 §10）。
- `surfaceColor(name)`、`surfaceNoiseAt(uv, channel)`、`triNoise(scale, space, projection)`。
- 貼圖 PBR：`pbrLayer(maps, uv, { tint, normals, normalScale }) → { color, roughness, metalness, ao, normal(切線空間) }`、`pbrTriplanar(maps, 公尺/重複, { tint, normals, normalScale }) → { color, roughness, ao, normal(視空間或 null) }`（世界座標三向投影，法線用 whiteout 混合；給懸崖、石柱、建築這種沒有好 UV 的模型）、`mixLayers`、`layerFromSurface`、`groundUV(公尺/重複)`、`groundNormalView`（平地用，uv = (x, −z)）。
- `materials.ts` 的 `createInkMaterial` 保留為**受光 PBR 的相容橋接**（舊參數仍可用，`roughness` 新增）。新程式請直接用 `surfaces.ts`。
- 雜訊貼圖：`surfaceNoiseTexture()`（256² 可平鋪梯度雜訊，r 大尺度、g 中、b 細、a 縱向條紋）。舊的 `noiseTexture()` 保留給 VFX。

## 6. 調色盤（`palette.ts` `WORLD_HEX`、`worldColor(name)`）

天空 `skyZenith` `skyHorizon` `cloud` `cloudShade` `haze` `sun` `sunGlow` `hemiSky` `hemiGround`；
草地 `grass` `grassLush` `grassDry` `grassTip`；土 `earth` `path`；岩 `rock` `rockDark` `moss`；
樹 `bark` `barkDark` `needle` `needleLight` `bamboo` `bambooDark` `leaf` `blossom` `blossomDeep`；
水 `water` `waterDeep` `foam`（瀑布用）、`riverDeep` `riverShallow` `riverFoam`（溪湖，§10）；寺 `templeStone` `templeStoneDark` `roofTile` `lacquer` `gold` `lanternGlow`；
野花 `flowerWhite` `flowerYellow` `flowerViolet` `flowerPink`。
元素發光 `ELEMENT_GLOW_HEX`（與美術方向表一致）、敵方預警 `TELEGRAPH_HEX`。

## 7. 場景「雲頂仙台」

區域資料（崖緣、溪、湖、25 m 空地、`PLATEAU_WALKABLE`）在 `packages/shared/src/zones/plateau.ts`，渲染端只讀不改。

**實體道具與碰撞（D-040，單一來源）：** 牌坊、亭、石燈、石碑、旗杆、鼎、北岩台、仙台外圍大岩、松、桃、竹的位置都在 `PLATEAU_PROPS`（shared）。
`PLATEAU_OBSTACLES` 由它推導（牌坊是兩根柱子，各 0.55 m；北岩台是 `TERRACE_LOBES` 的 5 個圓；其餘依種類半徑 × `size`），`walkableDistance` = min(崖緣距離, 障礙距離)，
所以伺服器與客戶端都經由 `keepOnWalkable` 碰撞，`isLand` 也會避開障礙（怪物不會生在裡面）。
渲染端（`courtyard.ts` 的 `planCourtyard`、`flora.ts` 的 `planProps`）只讀這份資料擺放；要移動或新增實體道具，改 `PLATEAU_PROPS`，不要在渲染端另擺。
灌木、蕨、踏石、0.16 m 路緣石塊可穿過，不算障礙；崖緣程序化小岩與 GLB 岩放在可行走邊界外。

| 模組 | 內容 |
|---|---|
| `terrain.ts` | 地面（程序化備援 → 貼圖載入後換成 PBR：`rocky_terrain_02` 草、`leafy_grass` 樹下、`grass_path_2` 溪岸、`mossy_rock` 崖緣、`marble_01` 仙台、`monastery_stone_floor` 石徑；溪湖是同一個 shader 的水）、懸崖與喀斯特石柱（`rock_face_03` + `mossy_rock` 三向投影貼圖，朝上的面長苔；載入前是程序化岩；石柱從雲海升起、頂上長綠，最近一圈離崖緣 26–48 m 且較矮） |
| `courtyard.ts` | 仙台：極座標石板（半徑 9.85 m，外圈 9.3–9.85 m 是路緣石，另有實體路緣石塊高 0.16 m；靠溪一側是石砌岸）、中央太極＋第 1 圈八卦（伏羲先天，銅嵌）、北岸石徑、牌坊、石燈、亭、石碑、旗杆與幡、銅鼎＋香煙、踏石、地面落花落葉。石板的地面著色（`plazaGround`）也在這裡，由 `terrain.ts` 的 PBR 地面呼叫。見下方「仙台構圖」 |
| `grass.ts` | GPU 草叢：照片草叢卡片＋成簇的花與苜蓿葉（`meadow_atlas`），實例位置在 shader 內依焦點環繞平鋪（不用 CPU 更新），密度由溪、湖、崖、石板遮罩；風動＋角色推開。見 §10 |
| `trees.ts` | 樹的幾何與樹葉圖集（見下方「樹」） |
| `flora.ts` | 樹的材質與擺放（讀 `PLATEAU_PROPS`）、程序化岩石；擋住玩家（離鏡頭→玩家胸口連線 0.7–1.5 m 內）的樹冠以螢幕空間抖動透出；在玩家南方（靠鏡頭）2.5 m 外、離地 0.8 m 以上的樹冠固定透出約 50%，不再擋住畫面下半 |
| `waterfall.ts` | 瀑布（技術美術 #3 接手；`FallSpec` 清單，全部瀑布共用 3 個 draw；水色用溪的 `riverDeep` / `riverShallow` / `riverFoam`；有 `plunge` 的瀑布在落點加一片順流漂的浪花圓盤，與水幕同一個 draw）：南崖瀑布（崖上 7 m 泉水小溝，可走過，草會避開 → 拋物線水幕到雲海淡出 → billboard 水霧）＋北岩台瀑布（`terrace.ts` 提供，落進既有溪流）。水幕 `uv.y` 是飛行時間 τ / 3.6（小溝為負的距離 / 90），所以不同落差的條紋速度一致；頂點屬性 `look` = (透明度淡入淡出, 崖口與落點加白) |
| `terrace.ts` | 北岩台：5 根重疊的岩柱（`TERRACE_LOBES` 的圓，底半徑內縮 0.35 m 讓玩家碰撞先停住），高度 3.4–7.2 m 前低後高；每柱三層岩層，層間內縮成平台（向上的面長苔），岩層線有傾斜，柱腳另有 3 個矮岩肩，5 根主柱朝南（看得到的那半圈）的腳下各有約 10 塊碎石（`blob`，0.1–0.5 m，瀑布落點 ±0.5 rad 內不放），柱 0 與柱 2 各靠一塊斜倚的石板（約 46°），碎石與石板合併進岩台網格、不加 draw，坐在碰撞圓內或只超出幾十公分（玩家邊距 0.5 m）；頂上 2 棵小松（`plan.pinesB` 帶 `y`）。貼圖同懸崖（`rock_face_03` 去飽和成灰色石灰岩＋垂直水痕、`mossy_rock` 苔），1 個 draw＋陰影 |
| `rim-props.ts` | GLB 岩、灌木、蕨，以 instancing 放在崖緣（可行走區外）與仙台外圍 |
| `atmosphere.ts` | 霧、雲海平面（受光的翻滾雲）、遠處雲帶、桃花瓣 |
| `contact-shadows.ts` | 角色腳下的接觸陰影（所有畫質；low 是唯一的陰影）；並替場景中的不透明角色網格打開 `castShadow` |

素材全部非同步載入，載入前用程序化備援；失敗只在 console 警告，不影響遊戲。

**樹（`trees.ts`）：** 樹冠是透明卡片，不是實心球。
- 樹葉圖集：執行時用 canvas 畫一張 1024² 圖，2×2 格：松針簇（俯視，一簇簇針叢）、松針側枝、竹葉、桃花簇（五瓣花＋花苞＋葉）。透明處的 RGB 補成該格平均色，mipmap 才不會出黑邊。
- 黃山松：彎曲主幹＋根部外擴、5–6 層近水平的枝，每層枝端一片扁平的針雲（平放卡片為主，外圈加側枝卡，下層卡較暗）。竹：每竿 9–13 張下垂竹葉卡。桃：枝上與樹冠內約 70 張花卡。
- 材質（`flora.ts` `treeMaterial`）：同一個材質同時畫枝幹（程序化樹皮）與卡片（`ink.y` 區分），所以每個樹種仍是一個 InstancedMesh、draw call 不增加。卡片法線取「樹冠中心 → 頂點」的半球法線（`normalViewGeometry`，背面不翻轉），再往太陽偏 0.35，模擬柔和包覆光；逆光時樹葉提亮模擬透光；`ink.x` 是樹冠內外的明暗。
- 透明測試：`maskNode` 用螢幕抖動門檻（0.2–0.55，WebGL2 / WebGPU 都可用，不需要 MSAA）；`maskShadowNode` 用固定門檻 0.4，卡片投影正確且不受遮擋抖動影響。

**仙台構圖（第三輪，`courtyard.ts`）：** 鏡頭 40° 看不到天空，所以「立體、華麗」都要站在畫面裡。出生畫面由近到遠：
腳下太極與八卦 → 左右兩塊青石碑（金字）→ 北緣兩根 7 m 旗杆與長幡（左紅右藍，☰ 紋）＋中央偏右的銅鼎與香煙 → 溪與踏石 → 牌坊、石燈、北岩台與瀑布。
- 合併烘焙：所有仙台道具在建置時依 `PLATEAU_PROPS` 套好位置，按材質合併成一個靜態網格（石、瓦、漆、木、金屬、燈芯、布），不再「每種道具 × 每種材質」一個 InstancedMesh。因此這些材質裡 `positionLocal` 就是世界座標。
- 頂點 `ink`：石材用 `ink.x` 區分砌石（0，`japanese_stone_wall`）、花崗岩（0.5）、青石（1）；`ink.y` = 1 是碑面刻字（金色填字）或銅器（金屬材質裡區分金與青銅，青銅有銅綠斑）；石材的 `ink.z` 是接地 AO：0 = 不做，≥ 1 時 `ink.z − 1` = 離該石塊底面的高度（建置時由 `grounded()` 依包圍盒算），底部 16 cm 內壓暗到 0.58。高度在平面上是線性的，所以頂點內插就是精確值，不需要額外頂點。
- 整石（花崗岩、青石）：不再用 `marble_01`（那是一張方磚牆貼圖，貼在整石上會變成一格一格的磚，看起來像沒貼圖的方塊）。改成 `COLORS.granite` / `COLORS.bluestone` 固定底色 × `rock_face_03` 亮度紋理（三向投影 0.9 m，花崗岩 55%、青石 30%）× 它的 AO，法線用 `rock_face_03`（強度 0.65，青石再往平面混 60%）。low 檔沒有法線貼圖，只有色彩紋理。
- 倒角：石碑底座、旗杆底座與夾石、牌坊柱礎、路緣石用 `chamferedBox`（6 面 + 12 條倒角面 + 8 個角三角，平面法線，倒角 3–5 cm）；鼎的底座改成三層八角（`plinthTier`，`LatheGeometry` 8 邊、上緣倒角、轉成非索引網格取平面法線，一個平面朝南對鏡頭）。都進同一個合併石材網格，不加 draw。
- 紅漆（`lacquerMaterial`）：`MeshPhysicalNodeMaterial` 清漆層、縱向木紋、底部髒污、磨損處露出深色底漆；牌坊柱是圓柱，柱腳與樑下有銅箍，樑頭有金色包頭。
- 幡：16 段網格，`ink.z` = 由上到下的擺動權重，`positionNode` 依風向與時間擺動；花紋全在 shader（金邊、圓框內 ☰、字條）；下緣三條燕尾用 `maskNode`。
- 石板著色（`plazaGround`）：ACES 下石板偏白刺眼，底色明度乘 0.61–0.90（原 0.72–1.06，約 −15%，冷暖色偏不變）；畫面上石板平均亮度降約 5%（ACES 肩部壓縮），讀起來是曬到太陽的淺色花崗岩。每塊石頭的明度與冷暖色偏、低頻髒污、石縫邊緣壓暗、深色窄灰縫；苔從路緣與溪岸往內長（距離＋雜訊，沿石縫先長）。八卦與太極環是銅嵌，`inlayRim`（外擴 3 cm 的暗邊）＋ `inlayCore`（內縮的亮芯）做出凹嵌與倒角感。
- 地面落花落葉：約 300 片（low 140、high 420），一個非實例化網格、`maskNode` 畫花瓣 / 葉形，聚成小堆，桃樹下較多。
- 香煙：每個鼎 16 個 billboard，生命週期在 shader 內循環（上升、隨風、變大、淡出），1 個透明 draw。

## 8. 效能（WebGL2 / SwiftShader 量測，`lookdev` 第 10 幀）

| tier | draw calls | 三角形（含陰影 pass） |
|---|---|---|
| low | 36 | 41 萬 |
| medium | 59 | 63 萬 |
| high | 79 | 150 萬 |

（出生點預設鏡頭、第 10 幀；GLB 是非同步載入，數字會隨載入進度略增。`lookdev` 也會在第 45 幀再印一次。）

實際遊戲出生點（HUD 讀數、素材載入完）：桌面 medium 第三輪前 84 draws → 後 80 draws / 98 萬面；手機 medium 87 / 107 萬；桌面 low 42 / 44 萬。仙台道具合併烘焙省下的 draw 付了石碑、旗幡、鼎、香煙、落花與北岩台。
look-dev 後（2026-12-03，同一出生點、HUD 穩定值）：桌面 high 67 draws / 36 萬面、medium 67 / 31 萬、手機 medium 67 / 31 萬、low 42–43 / 36 萬。HUD 數字會在幾秒內短暫跳到 80–111（粒子／仙台），要取連續取樣的穩定值。
石材修飾後（2026-12-03，桌面 high 1280×720 DPR 2，HUD 穩定值）：前 67 draws / 35.6 萬面 → 後 67 / 36.7 萬面（倒角與碎石約 +1.1 萬面，draw 不變）；low lookdev 37 draws。
草叢改成照片卡片後只剩每叢 2 面（medium 110² ≈ 2.4 萬面，原本約 35 萬），三角形大宗變成 GLB 道具（每個約數千到一萬面）。手機若不夠快，先降 `GRASS_TIERS` 與 `rim-props.ts` 的 `KINDS[].count`。

## 9. 陷阱

- r187 已移除 `PCFSoftShadowMap`，用 `PCFShadowMap`。
- `MeshBasicNodeMaterial` 沒有設定 `EmissiveColor`；要進 bloom 必須 `applyGlowMRT`。
- 反向 `smoothstep(大, 小, x)` 在 SwiftShader 上不可靠（接觸陰影曾因此全透明）；新程式寫成 `1 − smoothstep(小, 大, x)`。
- 導數 bump（`bumpNormal`）只能吃中低頻高度，細雜訊會變成 2×2 方塊。
- 開發伺服器共用時其他人存檔會觸發整頁重載，截圖會變空白；我用關閉 HMR 的 Vite 設定跑 5201。
- 截圖一律加 `?backend=webgl2`。
- 固定北向鏡頭只看得到「面向南方」的崖面（玩家走到南崖時鏡頭懸在崖外往下看）；東北、北側崖面背對鏡頭，放在那裡的瀑布幾乎看不到，所以瀑布在南崖（θ = 1.25）。
- 節點材質的陰影 pass 會沿用 `maskNode`（除非另設 `maskShadowNode`）；畫面用的抖動遮罩不要直接進陰影。
- GLB 都用 `KHR_mesh_quantization`（int16 正規化座標）；`assets.ts` 會先轉成 float 再套節點矩陣，否則座標被夾在 ±1，模型變成「木箱」。
- 仙台道具是合併烘焙的世界座標網格：材質裡別用 `positionLocal` 當物件座標；要分區請用頂點 `ink`。
- 北岩台的碰撞是 `TERRACE_LOBES` 的圓；改岩台形狀要同時改 shared 的圓與 `terrace.ts` 的高度表，並跑 `plateau.test.ts`。
- `lookdev.html` 參數：`cam=game|flight`（40° / FOV 38° / 16.3 m，飛行 ×1.35）、`at=x,z`、`eye=x,y,z&look=x,y,z`（自由鏡頭）、`quality=`、`scenery=0`、`fly`、`speed`、`yaw`、`t`、`freeze`。

## 10. Look-dev：水、調色、AO、草（技術美術 #3）

> 交接狀態見 `docs/handoff/ta-lookdev.md`。

**溪與湖（`water.ts`，由 `terrain.ts` 的地面 shader 呼叫）：** 水仍是地面材質的一部分（不透明、不多 draw），用水域距離 `wd`（負值在水裡）做出深度。
- `rippleField(flow)`：程序化 128² 可平鋪「斜率貼圖」（28 個整數波向量的正弦和，r/g = ∂h/∂x、∂h/∂z），兩層不同尺度與方向，以水流速度捲動，再乘一個低頻「平靜區」雜訊。
- `riverShading({ distance, flow, ripple, bed, obstacles })`：
  - 深度 `depth ≈ 2.4 × smoothstep(0, 2.2, −wd)` 公尺；透射 `T = exp(−depth × (1.9, 0.85, 0.8))`（紅光最先被吸收）；`body = mix(riverDeep, 河床 × riverShallow, T)` → 岸邊透出河床、偏青綠，中央翠綠。
  - 河床由呼叫端給：PBR 版用 `grass_path_2` 與 `mossy_rock` 的 diffuse，UV 加上漣漪斜率當折射位移，mip bias 1.5 讓河床柔和。
  - 反射：漣漪法線算反射向量，取 `skyReflection(r)`（`sky.ts`，無日輪的天空色），Schlick 菲涅耳 × `REFLECTION_GAIN` 1.7 混進 albedo（藝術化，40° 俯角下物理值太弱看不出是水）。真正的 IBL 反射仍由 PBR 處理。
  - 陽光閃點：用斜率 × 0.5 的「陡」法線再算一次反射，`pow(dot(r, 太陽), 260) × 6` 寫進 `emissiveNode`，會經 bloom 發亮；low 沒有後處理，直接加亮。
  - 浪花：岸邊 0.7 m 內（強度 0.35）與障礙物（踏石的 footprint，`contact`）處，兩層順流雜訊打散；不再是整條白邊。
  - 岸上 0.7 m 的濕土帶：顏色 × (1 − 0.4)、粗糙度 × (1 − 0.45)。
- 手機成本：多 2 次斜率貼圖、2 次河床貼圖、2 次雜訊取樣與幾個 `pow`，沒有額外 draw 或透明疊圖。

**色調映射：** 比較過 ACES / AgX / Khronos Neutral（`screenshots/lookdev/t-*.png`）。AgX 在這個場景偏灰、亮部發白；Neutral 色彩忠實但較平；選 **ACES**（暖、對比好、與 low 的 renderer 設定一致，不必改 `renderer.ts`），再用 `saturation` 0.96 收一點飽和。

**調色（顯示空間）：** 暖高光 `smoothstep(0.4, 0.95, lum)`、冷陰影 `1 − smoothstep(0.04, 0.5, lum)`（都寫成正向 smoothstep）、S 曲線 `contrast`、飽和度、暗角。

**AO：** GTAO 在 medium（半解析度、8 樣本）與 high（半解析度、16 樣本），乘在整個 HDR 上（含直射光，強度 0.65 已收斂）。low 沒有後處理，靠地面資料貼圖的接觸 AO（`terrain.ts` footprint）、草根壓暗、角色接觸陰影。

**陰影：** `PCFShadowMap` 是 5 個 Vogel disk 樣本、每像素旋轉；`shadow.radius`（texel）決定半影寬度：medium 2（約 8 cm）、high 3（約 8 cm）。

**草（`grass.ts`）：** 原本是每叢 3–4 片同樣的程序化葉片（「整片卡通草毯」），改成照片草叢卡片。
- 圖集 `meadow_atlas`（`assets.ts` 的 `loadSpriteAtlas`）：上半 12 格草叢（`grass_medium_01` 的 5 種密草叢、`grass_bermuda_01` 的 7 種闊葉草），下半 3 朵毛茛花＋5 片圓葉（`celandine_01`）。載入完成前草不顯示。
- 每叢一張朝鏡頭的卡片（鏡頭 yaw 固定，所以不用十字卡；±0.55 rad 隨機轉向、隨機左右翻 UV、FrontSide），寬 = 2 × 高，高 0.3–0.62 m 依草地雜訊與 hash 變化，溪岸較高且多闊葉草。
- 疏密：`meadowFields(p)`（`surfaces.ts`，草與地面共用）的 `density` 決定哪裡有草；沒草的地方地面 shader 混入 `leafy_grass` 落葉土，所以「地面透出來」的位置與草的空隙一致。靠近石板、路、崖、溪時草變矮再消失。
- 顏色：圖集照片色 × `GRASS_TINT`（把照片的橄欖綠平均色對到調色盤的草綠），再依草地雜訊偏深綠（lush）或偏黃（dry）、低頻明暗；草根 0.42 倍壓暗當作烘焙 AO（medium、low 也有）。法線固定朝上偏鏡頭，受光與地面一致。
- 點綴：`meadowFields` 的 `flowers` / `clover` 兩個成簇遮罩，每個實例 3 片卡：花（往後仰 0.9 rad、離地 0.14–0.32 m，同一簇同一種顏色：白、黃、紫、粉，花心保留原色）或苜蓿／圓葉（幾乎平躺貼地）。
- 成本：草卡從 medium 約 35 萬面降到約 2.4 萬面；卡片是 alpha test（medium / high 用 alpha-to-coverage，邊緣平滑），每像素 1 次圖集取樣。

**地表（`terrain.ts` PBR 版）：**
- 反重複：草地兩層——4.2 m 正常 UV ＋ 7.3 m 旋轉 0.61 rad 偏移（`pbrLayerRotated`，法線 xy 反向旋轉回來）——用 `heightBlend`（亮度＋AO 當高度，邊緣跟著紋理細節走）混合，而不是平滑淡入淡出。
- 巨觀變化：草地雜訊驅動的 lush / dry 色偏、0.021 頻率的明暗、粗糙度 × 0.86–1.08。
- 草地法線強度 × 1.35。
- 苔：地面資料貼圖 g 通道（溪岸、崖緣、道具 footprint）＋苜蓿簇，顏色 = `moss` × `mossy_rock` 亮度細節，粗糙度 0.95。
- 溪岸土帶收窄到約 1.5 m、壓暗並混一些苔，不再是一條亮米色沙灘。

**瀑布（`waterfall.ts`）：** 水幕本體 = `mix(riverDeep, riverShallow, 0.32)`，再依條紋雜訊與崖口／落點往 `riverFoam` 加白，所以瀑布與溪是同一種水色。有 `plunge` 的瀑布（北岩台）在落點加一片浪花圓盤：沿 `STREAM_DIR` 拉長（下游 1.4×、上游 0.7×）、往下游偏 0.45 m，兩層順流漂移的雜訊決定白沫，中心較密、外緣以 `(1 − smoothstep(0.2, 1, r))²` 淡出；頂點屬性 `pool` 區分水幕與圓盤，所以仍是同一個 draw。水霧 billboard 顏色往 `riverFoam` 混 0.35。

**medium 比 high 少了什麼：** 像素比 1.5（high 2）、陰影 1024²／22 m（high 2048²／28 m）、GTAO 8 樣本（high 16）、草與點綴較少、粒子 800（high 3000）、地面散落物 300（high 420）。水、調色、bloom、法線貼圖、空氣透視都與 high 相同。
