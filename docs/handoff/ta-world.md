# 交接：世界外觀（技術美術 #1）

> 最後更新：2026-12-02，美術轉向（D-020 / D-021）第一版完成，待審查。
> 接手者先讀本檔，再讀 `docs/tech/rendering.md`（管線、API、旋鈕、陷阱）與 `docs/art-direction.md`。
> 前一份交接（M0 水墨）已由本檔取代；角色工作交給技術美術 #2，見 `docs/handoff/ta-character-combat.md`。

## 目標

把水墨場景換成「寫實光影的東方正面修仙」：PBR、太陽與跟隨陰影、天光與 IBL、只讓發光物 bloom、色調映射與調色、雲海與喀斯特石柱、仙台與建築、密草與野花。
鏡頭固定斜俯視（D-029），構圖只為這個角度服務。

## 擁有的檔案

`apps/client/src/render/`：`renderer.ts`、`post.ts`、`sky.ts`、`lighting.ts`、`context.ts`、`surfaces.ts`、`materials.ts`、`palette.ts`、`textures.ts`、`assets.ts`、`terrain.ts`、`courtyard.ts`、`grass.ts`、`flora.ts`、`rim-props.ts`、`atmosphere.ts`、`contact-shadows.ts`、`scenery.ts`、`layout.ts`、`geometry.ts`、`random.ts`、`tsl-utils.ts`、`debug/lookdev.*`。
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

## 進行中 / 下一步

1. 瀑布：溪流在東北崖緣（u = 70）流出處加瀑布（水幕 + 霧 + 落入雲海）。
2. 懸崖與石柱改用貼圖（`rock_face_03` / `mossy_rock` triplanar）；目前仍是程序化。
3. 亭、牌坊改用 `grey_roof_tiles_02`、`dark_wooden_planks` 貼圖；目前是程序化瓦與漆。
4. 地面「高度感」：可行走區必須維持 y = 0（模擬器假設平面），所以立體感目前靠路緣石、建築、樹、岩、懸崖；真正的台階需要模擬器支援高度，需總監決定。
5. 桃樹花冠重做（目前是小球花簇，偏「塊狀」）；落花改成真的從桃樹飄出。
6. 草在手機上的成本：若 medium 跑不到 30 fps，先降 `GRASS_TIERS.medium`。
7. 效能（第 10 幀）：low 36 draws / 41 萬面、medium 59 / 63 萬、high 79 / 150 萬。high 偏重，下一步考慮 GLB 道具的 LOD 或只在鏡頭附近顯示。

## 需要總監決定 / 回報

- **阻擋可行走區的道具（目前都只是視覺，沒有碰撞）**：牌坊兩柱（溪北岸，石徑起點，左右各 2.2 m）、石徑石燈 4 盞（石徑兩側 2.1 m）、仙台外 4 盞石燈（半徑 11.6 m）、仙台外圍 GLB 岩 6 個與灌木/蕨 6 個（手擺座標見 `planCourtyard()`）、2 松 2 桃（(−15.5, 4)、(16.5, −1.5)、(12.5, 9.5)、(−12.5, 10.5)）、懸崖邊的亭。位置由 `courtyard.ts` 的 `planCourtyard()` 與 `flora.ts` 產生；要加進模擬資料或移除請指示。
  M0 留下的松、竹、岩也在可行走區內（同樣只是視覺）。
- 路緣石塊高 0.16 m，角色走過會稍微穿過。
- `contact-shadows.ts` 會把場景中不透明角色網格的 `castShadow` 打開（#2 的骨架網格本身已設定）。

## 陷阱

見 `docs/tech/rendering.md` §9。另外：
- 共用 Vite（5201）別開 HMR：我用 scratchpad 裡的設定（`server.hmr: false`、加上 `three` → `three/webgpu` 別名）啟動，否則別人存檔會讓截圖變空白。
- SwiftShader 下每張截圖需要 `--wait=12000` 以上。
