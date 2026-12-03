# 交接：怪物卡通外觀（技術美術 #7）

> 接手者先讀本檔，再讀 `docs/tech/creatures.md` §4、§6、§7、§9 與 `docs/tech/toon.md`（光照模型、描邊、ACES 補償）。
> 方向：D-057（角色二次元、場景寫實）、美術方向 §基本原則 2（怪物是「妖邪」：較暗、帶邪氣的配色與發光要害）。
> 最後更新：2026-12-03（檢查點 1：卡通材質、配色、描邊預算上線，調色中）。

## 目標

怪物（暗影小妖、石魈）改用跟主角同一套卡通光照（技術美術 #5 的 `toon-material.ts`），但保留妖邪感：
暗色、偏邪的配色，發光要害在明亮場景裡跳出來。受擊閃白、死亡溶解、發光脈動、石魈隨血量增長的裂紋全部保留。
描邊沿用反向外殼，但 40 隻同屏要控制成本。

## 擁有的檔案

- `apps/client/src/render/toon-creature.ts`（新）：怪物卡通材質（本體、描邊）、外觀節點、描邊預算 LOD
- `apps/client/src/render/enemies.ts`、`enemy-inkling.ts`、`enemy-golem.ts`
- `apps/client/src/render/character-material.ts`（只動怪物共用部分：`creatureDissolve`、`surfaceInput`、`vcol` 匯出；`createCreatureMaterial` 仍給程序化修士用）
- `apps/client/src/render/character-geometry.ts`（總監核准：只修了 `tube()` 的三角形繞向）
- `apps/client/src/render/lab/enemies-lab.ts`、`apps/client/lab/enemies.html`
- `docs/tech/creatures.md`、本檔

不可編輯：`toon-material.ts`、`toon-assets.ts`、`character-skinned*.ts`、`post.ts`（技術美術 #5）、`scripts/char-pipeline/**`（角色美術 #6）。
要 #5 的東西改匯出或改行為，先問總監。

## 已完成

- `toon-creature.ts`：`createCreatureToonMaterials()` 用 #5 匯出的 `ToonNodeMaterial`、`ToonLightingModel`、`surfaceShading(base, sun, irradiance, look)`、
  `outlineExtrusion`、`outlineShading`、`outlineColor`、`toonMRT`。每種怪物給一個 `surface(i)`：程序反照率、自發光、`ToonLook`（由 `lookNodes` / `mixLook` 依遮罩混合）、描邊寬。
- 暗影小妖：紫黑皮、猩紅血脈（稀疏、銳利的 Worley 線）、骨色爪、猩紅眼／嘴／胸核；猩紅邊緣光暈（`aura`，進 bloom）。
- 石魈：切面青灰石（每個切面小幅明度變化）、朝上切面整片長苔、熔岩橘裂紋隨血量增長（暗色裂縫先出現，再發光）、紫黑晶刺。
  自陰影偏移 ×5（`selfShadow`），避免手臂、胸口在腿上投出斑駁陰影。
- 描邊：`attachCreatureOutline()` 每隻多一個共用骨架的外殼 `SkinnedMesh`，掛在 `CreatureOutline`（LOD 子類）底下；
  每次主相機渲染排序距離，菁英（石魈）一律描邊，其他只描最近 `OUTLINE_BUDGET.nearest`（10）隻，6 幀淡入淡出（`creatureOutline.x` 乘描邊寬）。low 畫質不建外殼。
  石魈是切面法線，外殼用 `smoothHullGeometry()` 平均同位置頂點的法線，避免描邊在切面邊緣裂開。
- `tube()` 繞向修正（角、爪、尾巴原本是裡外相反地畫）。
- 調台：`outlines=<N>` 覆蓋描邊預算；`measure=1&frames=<N>` 依序量「無怪物／無描邊／全部描邊／預算」的平均幀時間與 draw call（兩輪）。

## 進行中

- 調色與描邊預算的取捨、遊戲內截圖、成本數字寫進 creatures.md §9。

## 下一步

1. 監製看截圖後調色：小妖紫黑的深淺（`S.hide`）、猩紅光暈強度（`aura.gain`）、石魈苔蘚覆蓋（`step(0.66, …)`）。
2. 怪物的距離 LOD（creatures.md §9）。

## 注意事項

- 截圖一律 `?backend=webgl2`。我在 scratchpad 的 `ta7/` 放了 `shot.mjs`（長逾時截圖）、`measure.mjs`（等調台印出幀時間再截圖）、`game.mjs`（遊戲內開挂機後連拍）。
- 卡通的亮面是「整面全亮」，同一個反照率會比 PBR 亮很多（PBR 有 N·L 衰減）：怪物底色要比寫實版暗一截才會有份量。
- #5 的邊緣光是「底色往白偏」，在紫黑底色上會是灰白邊；小妖的邪氣靠另外加的猩紅 `aura`（自發光）。
- 外殼與本體共用 `creatureFx`／`creatureGlow` 的 `Vector4`（`attachCreatureOutline` 會複製參考）；外殼 `userData.castShadow = false`，否則接觸陰影會把它打開。
- 卡通材質的 `mrtNode` 一定要經 `toonMRT()`：沒有後處理時材質 MRT 會取代整個片段輸出，整隻怪物消失（#5 已修，low 畫質要複驗）。
