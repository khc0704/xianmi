# 交接：世界外觀（技術美術 #1）

> 最後更新：2026-12-03，第三輪後的石材修飾（石板降亮、整石倒角與石紋、北岩台碎石）。
> 接手者先讀本檔，再讀 `docs/tech/rendering.md`（管線、API、旋鈕、陷阱）與 `docs/art-direction.md`。
> 前一份交接（M0 水墨）已由本檔取代；角色工作交給技術美術 #2，見 `docs/handoff/ta-character-combat.md`。

## 目標

把水墨場景換成「寫實光影的東方正面修仙」：PBR、太陽與跟隨陰影、天光與 IBL、只讓發光物 bloom、色調映射與調色、雲海與喀斯特石柱、仙台與建築、密草與野花。
鏡頭固定斜俯視（D-029），構圖只為這個角度服務。

## 擁有的檔案

2026-12-03 起（總監調整）：
`apps/client/src/render/`：`courtyard.ts`（含仙台石板著色 `plazaGround`）、`trees.ts`、`flora.ts`、`waterfall.ts`、`terrace.ts`（新）、`rim-props.ts`、`scenery.ts`、新的道具檔、`debug/lookdev.*`。
`packages/shared/src/zones/plateau.ts` 的 `PLATEAU_PROPS` / `PLATEAU_OBSTACLES` / `TERRACE_LOBES` 增補。
文件：`docs/tech/rendering.md` 的場景段落、本檔。

**已移交技術美術 #3**：`terrain.ts`、`grass.ts`、`surfaces.ts`、`post.ts`、`lighting.ts`、`sky.ts`、`atmosphere.ts`、`palette.ts`、`materials.ts`、溪流水面。
`terrain.ts` 裡只剩一處是我的：PBR 地面呼叫 `plazaGround(...)`（石板著色在 `courtyard.ts`）。要改溪的形狀或 `terrain.ts`，先找總監協調。
**不可編輯**：`characters.ts`、`character-*.ts`、`enemies.ts`、`enemy-*.ts`、`lab/enemies-lab.ts`（技術美術 #2）；`vfx*.ts`（技術美術 #3）；`combat-anim.ts`、`main.ts`（總監）。

## 已完成

- 渲染器：ACES、PCF 陰影（low 關）、`Gfx.post`（取代舊的 `Gfx.ink`，型別 `PostKnobs`）。`ink-post.ts` 已刪。
- 後處理：場景 MRT（output + emissive）、只對自發光 bloom、high 才有 GTAO、顯示空間調色（加法式暖高光 / 青綠陰影，白雲不會變黃）、暗角。
- 光：太陽在畫面左上後方（影子落向右下）、陰影框跟著焦點並對齊 texel、半球天光、程序化天空 PMREM → HDRI IBL。
- 霧：距離霧＋向陽暖散射＋高原下方的高度霧（雲海）。
- 材質庫 `surfaces.ts`（程序化 triplanar PBR、水、貼圖 PBR 圖層），穩定 API 見 rendering.md §5。
- `createInkMaterial` 改成受光 PBR 相容橋接（#2 的怪物材質仍在用）；`applyOutlineMRT` 是空函式過渡（總監要求），`applyTransparentMRT` 保留真實作（簽名相容）。
- 地面：程序化備援 → 素材到齊後換成貼圖 PBR（草、樹下落葉、溪岸、崖緣苔岩、仙台大理石、石徑）。
- 仙台（`courtyard.ts`）：極座標石板＋中央刻紋、乾淨的路緣石圈（shader 路緣＋實體路緣石塊 0.16 m 高）、靠溪側石砌岸、溪北石徑、牌坊（溪北岸、石徑起點）、石徑石燈 2 對、仙台外 4 盞石燈、懸崖邊的亭、5 塊立體踏石。
- 草：GPU 草叢（焦點周圍平鋪、遮罩、風、角色推開、明度變化）＋野花；舊的散落草簇已移除。
- 樹：松、竹、桃改 PBR；仙台兩側加了 2 松 2 桃做前景立體感；樹擋住玩家時以抖動透出（`flora.ts` `revealFocus`）。
- 崖緣：GLB 岩、灌木、蕨（instancing，在崖唇、可行走區外）；仙台外圍 GLB 岩與灌木。
- 遠景：喀斯特石柱從雲海（y = −22，受光翻滾雲平面）升起、頂上長綠；最近一圈推到崖外 26–48 m 並壓低；遠處雲帶。
- 接觸陰影：所有角色腳下；low 是唯一陰影。
- 文件：`docs/tech/rendering.md`（取代 `ink-rendering.md`，舊檔已刪）。
- D-040 障礙：`packages/shared/src/zones/plateau.ts` 新增 `PLATEAU_PROPS`（牌坊、亭、7 盞石燈、6 顆大岩、16 松、5 桃、9 竹）、`PLATEAU_OBSTACLES`、`obstacleDistance`、`GATE_PILLAR_OFFSET`；`walkableDistance` 與 `isLand` 都納入障礙。渲染端改讀這份資料（單一來源）。測試在 `plateau.test.ts`（障礙被挖掉、`keepOnWalkable` 擋住、出生點與仙台中央淨空、障礙在平台上且不在水裡）。combat golden 沒變。
  M0 的崖緣小岩移到可行走邊界外；湖邊小岩與樹旁小岩已移除；擋在牌坊柱前的那盞石燈已移除。崖緣 GLB 岩改放在崖緣外 0.2–1.1 m。
- GLB「木箱」修正：所有 GLB 都是 int16 量化座標，`loadModel` 套節點矩陣前先轉 float（之前大於 1 m 的模型被夾成方塊）。`rock_07`（偏紅褐）不再使用；仙台外圍 6 顆大岩統一用 `stone_01`（直立，草叢裡看得到）。
- 樹冠遮擋：只有離鏡頭→玩家胸口連線 0.7–1.5 m 內的樹冠會抖動透出（`flora.ts` `revealFocus`）。
- 牌坊與亭改用貼圖：`grey_roof_tiles_02` 瓦、`dark_wooden_planks` 樑（`Kit.wood`）、牌坊柱改紅漆（底座仍是石），漆的粗糙度 0.28–0.55 變化；`courtyard.useTextures`。
- 懸崖與石柱改用 `rock_face_03` + `mossy_rock` 三向投影貼圖（`surfaces.ts` `pbrTriplanar`、`terrain.useRockMaps`）；low 不用法線貼圖。
- 喀斯特石柱最近一圈推到崖外 26–48 m 並壓低。
- 樹重做（`trees.ts` 新檔）：程序化樹葉圖集＋透明卡片；黃山松（彎幹、層狀水平枝、扁平針雲）、竹葉卡、桃花卡。材質在 `flora.ts` `treeMaterial`（抖動 alpha test、`maskShadowNode` 投影、半球法線＋向陽偏移、逆光提亮）。仍讀 `PLATEAU_PROPS`，draw call 不變。
- 瀑布（`waterfall.ts` 新檔）：南崖 θ = 1.25（約 (20.3, 61)），崖上 7 m 泉水小溝（可走過；`grass.ts` 用 `runnelDistanceTSL` 讓草避開）、拋物線水幕、水霧、崖口岩塊（在可行走區外）。新增 3 個 draw call，只在入鏡時畫。原本規劃的東北崖瀑布已放棄（崖面背對固定鏡頭）。
- 石燈、牌坊底座、路緣石、亭台基改用 `japanese_stone_wall` 三向投影；懸崖岩貼圖提亮。
- `lookdev` 的 `cam=game|flight` 已改成 40° / FOV 38° / 16.3 m（飛行 ×1.35）。

- 第三輪（出生點第一印象）：
  - 新道具種類 `stele | flagpole | ding | terrace`（shared，含障礙半徑；`TERRACE_LOBES` 5 個圓）。出生點淨空測試改成：出生點離障礙 > 2 m、半徑 1.5 m 與 4.5 m 的圓全可走（最近的是鼎，2.3 m）。
  - 鼎（1.7, −2.6）：車床成形的青銅鼎、三足、雙耳、香、倒角階梯花崗岩座、香煙。旗杆（±5.9, −2.4）：夾桿石、紅漆杆、長幡（左紅右藍）。石碑（±7.9, 1.8，0.85 倍）：青石、圓首、金字。
  - 框景樹：松（−10.3, −2.6）、（15.5, −9.4）；擋住下半畫面的桃樹從（−12.5, 10.5）移到（−11.2, −8.6）。樹冠在玩家南方時固定半透出。
  - 石燈重做：六角花崗岩座、發光燈室、六角翹角帽（不再是方盒頂）。
  - 紅漆牌坊：圓柱、清漆、木紋、磨損露底漆、銅柱腳與銅箍、金色樑頭。
  - 石板：太極＋八卦銅嵌（凹邊與亮芯）、每塊石頭明度與冷暖色偏、髒污、石縫邊緣壓暗、窄深灰縫、苔從邊緣長入、地面落花落葉。
  - 仙台道具改成每材質一個合併網格（7＋踏石 1），省下的 draw 拿去付新道具。
  - 北岩台（5.6, −16.4）：5 根岩柱 3.4–7.2 m、岩層平台、岩肩、灰色石灰岩貼圖、頂上 2 棵小松。原本（7.5, −15）的大岩在岩台範圍內，已移除；岩台腳的 GLB 大岩偏紅褐，也已拿掉（改用下面的碎石）。
  - 第二道瀑布從 4.8 m 的岩柱頂落進既有溪流（不改溪形），水霧在落點；`waterfall.ts` 改成 `FallSpec` 清單，兩道瀑布共用 3 個 draw。
  - 出生點量測（HUD，素材載入完）：桌面 medium 84 → 80 draws / 98 萬面；手機 medium 81 / 104.6 萬 → 87 / 107.4 萬；桌面 low 42 / 43.8 萬。截圖 `screenshots/ta-r3-*.png`（gitignored）：`after-desktop`、`after-mobile`、`after-low`、`walk-north`（KeyD:14000,KeyW:42000，負載高時約走到 (3, −7)）、`terrace3`（lookdev `cam=game&at=0,-12.5`）。
  - 南崖瀑布崖口細線修正：水幕改從崖緣外 2 cm 開始（之前在崖內 0.3 m 就下墜、穿過地面），崖口一段加白、加不透明度。

- 石材修飾（技術美術 #3 的 ACES / GTAO look-dev 之後）：
  - 石板：`plazaGround` 底色明度乘 0.61–0.90（原 0.72–1.06，約 −15%），冷暖色偏不變；畫面平均亮度約 −5%，不再刺白。
  - 整石材質：花崗岩 / 青石不再用 `marble_01`（方磚牆貼圖，貼在整石上變成一格一格的磚）。改成固定底色（`COLORS.granite` / `COLORS.bluestone`）× `rock_face_03` 亮度紋理與 AO＋其法線。`courtyard.useTextures` 的參數從 `marble` 改成 `rock`（`scenery.ts` 載入 `rock_face_03`，與懸崖共用快取）。
  - 接地 AO：石材 `ink.z`（`grounded()`，見 rendering.md）讓每塊石頭底部 16 cm 變暗，階梯交接處讀得出來。
  - 倒角幾何：`chamferedBox`（石碑底座兩層、旗杆底座兩層與夾石、牌坊柱礎、路緣石）；鼎座改三層八角倒角台（`plinthTier`）。石燈底座兩層也加了接地 AO。
  - 北岩台：主柱朝南腳下的碎石（每柱約 10 塊）＋柱 0、柱 2 各一塊斜倚石板，合併進岩台網格。
  - 量測（桌面 high 1280×720 DPR 2，HUD 穩定值）：67 draws / 35.6 萬面 → 67 / 36.7 萬面。`pnpm test` 39 檔 453 測試全過（含 combat golden），`pnpm build` 通過。
  - 截圖（gitignored）：`screenshots/ta-polish-before.png` / `ta-polish-after.png`（遊戲出生點）、`ta-polish-cmp.png`（上前下後）、`ta-polish-crops.png`（鼎、旗杆、石碑特寫，上前下後）、`ta-polish-before-ld.png` / `ta-polish-after-ld.png`（lookdev 無 UI）、`ta-polish-after-scree.png`（岩台腳）、`ta-polish-after-low.png`。DPR 2 截圖腳本在 scratchpad（`polish-shot.mjs`：1280×720、`deviceScaleFactor: 2`，並印出 HUD 的 draws 行）。

## 進行中 / 下一步

1. 北岩台：柱腳已有碎石與斜倚石板；柱身中段仍偏圓柱感，可再加縱向裂隙或把岩層做得更不對稱。岩台頂的小溝目前只在瀑布那根柱上。
2. 瀑布落點可加一圈浮沫貼片（目前只有水霧與水幕底部加白）。
3. 石碑與旗杆在出生畫面左右緣；若 UI 改版擋到，可往內 0.5 m。
4. 樹：圖集可再加一格「松針側視」給遠景輪廓。
5. 落花改成真的從桃樹飄出（目前是全域花瓣，地面落花已集中在桃樹下）。
6. 效能：high 偏重，下一步考慮 GLB 道具的 LOD 或只在鏡頭附近顯示。

## 需要總監決定 / 回報

- 已依 D-040 處理（見「已完成」）。灌木/蕨、踏石、0.16 m 路緣石塊仍可穿過。
- 亭的障礙是圓（半徑 3.1 m），方形台基的角會稍微被穿過。
- `lab/enemies-lab.ts`（#2，預設 52°）與 `lab/vfx-lab.ts`（#3，預設 50°）的鏡頭預設不是我的檔案，需要各自改成 40° / 38°。
- `contact-shadows.ts` 會把場景中不透明角色網格的 `castShadow` 打開（#2 的骨架網格本身已設定）。

## 陷阱

見 `docs/tech/rendering.md` §9。另外：
- 共用 Vite（5201）別開 HMR：我用 scratchpad 裡的設定（`server.hmr: false`、加上 `three` → `three/webgpu` 別名）啟動，否則別人存檔會讓截圖變空白。
- SwiftShader 下每張截圖需要 `--wait=12000` 以上。
