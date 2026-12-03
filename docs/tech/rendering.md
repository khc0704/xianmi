# 渲染與場景（寫實光影的東方正面修仙）

> 負責：技術美術 #1（世界外觀）。交接狀態見 `docs/handoff/ta-world.md`。美術方向見 `docs/art-direction.md`（D-020 取代水墨方向）。
> 鏡頭固定為斜俯視（D-029，規格見 `docs/tech/camera.md`）：俯角 40°、FOV 38°、地面距離約 16.3 m（飛行 ×1.35，俯角不變）、yaw 0、永不旋轉；畫面上方 = 北 = −z。
> 畫面頂端在水平線下約 21°，在仙台中央只看得到前方約 19 m 的地面；雲海、石柱只在靠近崖緣時入鏡。
> 所以仙台附近的深度靠近處的垂直元素（牌坊、石燈、樹、岩、亭）與它們的陰影；遠景（雲海、石柱、霧）負責崖緣附近的畫面。場景構圖、光向都只為這個角度服務。

## 1. 管線總覽

| 階段 | 檔案 | 內容 |
|---|---|---|
| 渲染器 | `renderer.ts` | `WebGPURenderer`（WebGL2 備援）、ACES Filmic、曝光 1.0、`PCFShadowMap`（low 關陰影） |
| 後處理 | `post.ts` | `RenderPipeline`：場景 MRT（`output` + `emissive`）→ 只對自發光 bloom → high 加 GTAO → `renderOutput` 後在顯示空間調色（暖高光 / 青綠陰影 / 飽和度 / 暗角） |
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
| GTAO | 無 | 無 | 有（半解析度） |
| 法線貼圖 | 無（地面、GLB 都拿掉） | 有 | 有 |
| 草叢 | 70² 叢 / 30 m 方塊，無野花 | 120² / 44 m，26² 野花 | 150² / 52 m，34² 野花 |
| 崖緣 GLB（岩 / 灌木 / 蕨，不投影） | 12 / 0 / 0 | 20 / 8 / 8 | 36 / 18 / 24 |

## 2. 後處理旋鈕（`Gfx.post`，型別 `PostKnobs`，全為 uniform）

| 旋鈕 | 預設 | 說明 |
|---|---|---|
| `bloomStrength` / `bloomRadius` / `bloomThreshold` | 1.15 / 0.55 / 0.05 | bloom 只吃 MRT 的 `emissive`，一般受光表面不會泛光 |
| `warmHighlights` | 0.5 | 亮部往暖金偏（加法偏移，不會把白雲染黃） |
| `tealShadows` | 0.6 | 暗部往青綠偏 |
| `saturation` | 1.08 | |
| `vignette` | 0.22 | 輕微暗角 |
| `aoStrength` | 0.75 | 只在 high |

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
| `near` / `far` / `max` | 45 / 460 / 0.82 | 距離霧（空氣透視） |
| `cloudTop` / `cloudBottom` | −10 / −34 | 高度霧：高原以下漸變成雲海色 |
| `sunScatter` | 0.45 | 視線朝太陽時霧偏暖 |

## 5. 材質庫 API（`surfaces.ts`，穩定介面）

- `surfaceNodes(kind, opts) → { color, roughness, height, metalness }`：程序化 PBR 配方。`kind`：`rock`、`earth`、`grassGround`、`bark`、`templeStone`、`roofTile`、`foliage`、`needles`、`blossom`、`bamboo`、`lacquer`。
  `opts`：`scale`（貼圖密度）、`moss`（0–1，朝上的面長苔）、`tint`、`bump`、`space`（`world` / `local`）、`projection`（`triplanar` / `top`，平地用 `top` 只取樣一次）。
- `createSurfaceMaterial(kind, opts)`：直接拿到 `MeshStandardNodeMaterial`（可加 `name`、`side`、`positionNode`、`flatShading`）。
- `applySurface(material, nodes, bump)`、`mixSurfaces(a, b, t)`、`bumpNormal(height, strength)`。
  **`height` 是 0–1，`bump` 的單位是公尺振幅**；預設見 `defaultBump(kind, scale)`。高度只用中低頻雜訊，否則導數 bump 會出現 2×2 方塊雜點。
- `waterNodes({ shallow, foam, flow, scale })`、`createWaterMaterial(opts)`：卷動的多層雜訊、淺深色、泡沫。
- `surfaceColor(name)`、`surfaceNoiseAt(uv, channel)`、`triNoise(scale, space, projection)`。
- 貼圖 PBR：`pbrLayer(maps, uv, { tint, normals, normalScale }) → { color, roughness, metalness, ao, normal(切線空間) }`、`pbrTriplanar(maps, 公尺/重複, { tint, normals, normalScale }) → { color, roughness, ao, normal(視空間或 null) }`（世界座標三向投影，法線用 whiteout 混合；給懸崖、石柱、建築這種沒有好 UV 的模型）、`mixLayers`、`layerFromSurface`、`groundUV(公尺/重複)`、`groundNormalView`（平地用，uv = (x, −z)）。
- `materials.ts` 的 `createInkMaterial` 保留為**受光 PBR 的相容橋接**（舊參數仍可用，`roughness` 新增）。新程式請直接用 `surfaces.ts`。
- 雜訊貼圖：`surfaceNoiseTexture()`（256² 可平鋪梯度雜訊，r 大尺度、g 中、b 細、a 縱向條紋）。舊的 `noiseTexture()` 保留給 VFX。

## 6. 調色盤（`palette.ts` `WORLD_HEX`、`worldColor(name)`）

天空 `skyZenith` `skyHorizon` `cloud` `cloudShade` `haze` `sun` `sunGlow` `hemiSky` `hemiGround`；
草地 `grass` `grassLush` `grassDry` `grassTip`；土 `earth` `path`；岩 `rock` `rockDark` `moss`；
樹 `bark` `barkDark` `needle` `needleLight` `bamboo` `bambooDark` `leaf` `blossom` `blossomDeep`；
水 `water` `waterDeep` `foam`；寺 `templeStone` `templeStoneDark` `roofTile` `lacquer` `gold` `lanternGlow`；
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
| `grass.ts` | GPU 草叢：實例位置在 shader 內依焦點環繞平鋪（不用 CPU 更新），密度由溪、湖、崖、石板遮罩；風動＋角色推開；野花 |
| `trees.ts` | 樹的幾何與樹葉圖集（見下方「樹」） |
| `flora.ts` | 樹的材質與擺放（讀 `PLATEAU_PROPS`）、程序化岩石；擋住玩家（離鏡頭→玩家胸口連線 0.7–1.5 m 內）的樹冠以螢幕空間抖動透出；在玩家南方（靠鏡頭）2.5 m 外、離地 0.8 m 以上的樹冠固定透出約 50%，不再擋住畫面下半 |
| `waterfall.ts` | 瀑布（`FallSpec` 清單，全部瀑布共用 3 個 draw）：南崖瀑布（崖上 7 m 泉水小溝，可走過，草會避開 → 拋物線水幕到雲海淡出 → billboard 水霧）＋北岩台瀑布（`terrace.ts` 提供，落進既有溪流）。水幕 `uv.y` 是飛行時間 τ / 3.6（小溝為負的距離 / 90），所以不同落差的條紋速度一致；頂點屬性 `look` = (透明度淡入淡出, 崖口與落點加白) |
| `terrace.ts` | 北岩台：5 根重疊的岩柱（`TERRACE_LOBES` 的圓，底半徑內縮 0.35 m 讓玩家碰撞先停住），高度 3.4–7.2 m 前低後高；每柱三層岩層，層間內縮成平台（向上的面長苔），岩層線有傾斜，柱腳另有 3 個矮岩肩；頂上 2 棵小松（`plan.pinesB` 帶 `y`）。貼圖同懸崖（`rock_face_03` 去飽和成灰色石灰岩＋垂直水痕、`mossy_rock` 苔），1 個 draw＋陰影 |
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
- 頂點 `ink`：石材用 `ink.x` 區分砌石（0，`japanese_stone_wall`）、花崗岩（0.5，`marble_01` 灰）、青石（1，`marble_01` 壓暗偏藍）；`ink.y` = 1 是碑面刻字（金色填字）或銅器（金屬材質裡區分金與青銅，青銅有銅綠斑）。
- 紅漆（`lacquerMaterial`）：`MeshPhysicalNodeMaterial` 清漆層、縱向木紋、底部髒污、磨損處露出深色底漆；牌坊柱是圓柱，柱腳與樑下有銅箍，樑頭有金色包頭。
- 幡：16 段網格，`ink.z` = 由上到下的擺動權重，`positionNode` 依風向與時間擺動；花紋全在 shader（金邊、圓框內 ☰、字條）；下緣三條燕尾用 `maskNode`。
- 石板著色（`plazaGround`）：每塊石頭的明度與冷暖色偏、低頻髒污、石縫邊緣壓暗、深色窄灰縫；苔從路緣與溪岸往內長（距離＋雜訊，沿石縫先長）。八卦與太極環是銅嵌，`inlayRim`（外擴 3 cm 的暗邊）＋ `inlayCore`（內縮的亮芯）做出凹嵌與倒角感。
- 地面落花落葉：約 300 片（low 140、high 420），一個非實例化網格、`maskNode` 畫花瓣 / 葉形，聚成小堆，桃樹下較多。
- 香煙：每個鼎 16 個 billboard，生命週期在 shader 內循環（上升、隨風、變大、淡出），1 個透明 draw。

## 8. 效能（WebGL2 / SwiftShader 量測，`lookdev` 第 10 幀）

| tier | draw calls | 三角形（含陰影 pass） |
|---|---|---|
| low | 36 | 41 萬 |
| medium | 59 | 63 萬 |
| high | 79 | 150 萬 |

（出生點預設鏡頭、第 10 幀；GLB 是非同步載入，數字會隨載入進度略增。`lookdev` 也會在第 45 幀再印一次。）

實際遊戲出生點（1280×720、medium、HUD 讀數、素材載入完）：第三輪前 84 draws；第三輪後見 `docs/handoff/ta-world.md`（仙台道具合併烘焙後反而省下 draw）。
大宗是草叢（medium 120² × 4 葉 × 6 面 ≈ 35 萬）與 GLB 道具（每個約數千到一萬面）。手機若不夠快，先降 `GRASS_TIERS` 與 `rim-props.ts` 的 `KINDS[].count`。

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
