# 交接：世界外觀（技術美術 #1）

> 最後更新：2026-12-03，樹改成卡片、南崖瀑布、石材貼圖完成。
> 接手者先讀本檔，再讀 `docs/tech/rendering.md`（管線、API、旋鈕、陷阱）與 `docs/art-direction.md`。
> 前一份交接（M0 水墨）已由本檔取代；角色工作交給技術美術 #2，見 `docs/handoff/ta-character-combat.md`。

## 目標

把水墨場景換成「寫實光影的東方正面修仙」：PBR、太陽與跟隨陰影、天光與 IBL、只讓發光物 bloom、色調映射與調色、雲海與喀斯特石柱、仙台與建築、密草與野花。
鏡頭固定斜俯視（D-029），構圖只為這個角度服務。

## 擁有的檔案

`apps/client/src/render/`：`renderer.ts`、`post.ts`、`sky.ts`、`lighting.ts`、`context.ts`、`surfaces.ts`、`materials.ts`、`palette.ts`、`textures.ts`、`assets.ts`、`terrain.ts`、`courtyard.ts`、`grass.ts`、`flora.ts`、`trees.ts`、`waterfall.ts`、`rim-props.ts`、`atmosphere.ts`、`contact-shadows.ts`、`scenery.ts`、`layout.ts`、`geometry.ts`、`random.ts`、`tsl-utils.ts`、`debug/lookdev.*`。
`packages/shared/src/zones/**`（區域資料，確定性數學）。
文件：`docs/tech/rendering.md`、本檔。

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

## 進行中 / 下一步

1. 樹：圖集可再加一格「松針側視」給遠景輪廓；松樹冠在 high 的陰影可以再柔一點（PCF 半徑）。
2. 三向投影貼圖每層 9 次取樣（懸崖兩層），手機若吃緊，先在 medium 關掉懸崖的苔層或法線。
3. 瀑布落點只有水霧；若要更強的「落入雲海」感，可在雲海平面加局部擾動。
4. 地面「高度感」：玩法維持平面（D-029），台階 / 梯田只能做成可行走區外的純視覺。
5. 落花改成真的從桃樹飄出（目前是全域花瓣）。
6. 草在手機上的成本：若 medium 跑不到 30 fps，先降 `GRASS_TIERS.medium`。
7. 效能（第 10 幀）：low 36 draws / 41 萬面、medium 59 / 63 萬、high 79 / 150 萬。high 偏重，下一步考慮 GLB 道具的 LOD 或只在鏡頭附近顯示。

## 需要總監決定 / 回報

- 已依 D-040 處理（見「已完成」）。灌木/蕨、踏石、0.16 m 路緣石塊仍可穿過。
- 亭的障礙是圓（半徑 3.1 m），方形台基的角會稍微被穿過。
- `lab/enemies-lab.ts`（#2，預設 52°）與 `lab/vfx-lab.ts`（#3，預設 50°）的鏡頭預設不是我的檔案，需要各自改成 40° / 38°。
- `contact-shadows.ts` 會把場景中不透明角色網格的 `castShadow` 打開（#2 的骨架網格本身已設定）。

## 陷阱

見 `docs/tech/rendering.md` §9。另外：
- 共用 Vite（5201）別開 HMR：我用 scratchpad 裡的設定（`server.hmr: false`、加上 `three` → `three/webgpu` 別名）啟動，否則別人存檔會讓截圖變空白。
- SwiftShader 下每張截圖需要 `--wait=12000` 以上。
