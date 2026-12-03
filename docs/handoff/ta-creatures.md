# 交接：所有生物（技術美術 #2）— 主角修士、怪物、戰鬥姿勢、劍光

> 接手者先讀本檔，再讀 `docs/tech/creatures.md`（怪物與程序化修士的概念、調參、成本）和 `docs/tech/char-pipeline.md`（主角 `lead` 的身體、骨架、整合、LOD）。
> 美術方向見 `docs/art-direction.md`（D-020：寫實光影的東方正面修仙）。主角決策：D-046（UAL 骨架與動作）、D-050（MakeHuman 身體 + bpy 程式建模服裝）。

## 目標

- 主角：MakeHuman CC0 身體 + 技術美術 #4 的服裝與頭髮，綁在 UAL 骨架上，沿用 `cultivator.glb` 的 20 個動作、劍骨和技能時序。我負責身體、骨架與遊戲整合。
- 怪物：暗影小妖、石魈（M1 完成，見 creatures.md）。
- 劍光、雷印符文、受擊閃白、溶解死亡共用 `createCreatureMaterial`。

## 擁有的檔案

- `apps/client/src/render/`：`characters.ts`（契約 `createCultivator`、`CharacterVisual`、`CharacterAnimState`、`disposeCharacterAssets`）、`character-*.ts`、`enemies.ts`、`enemy-*.ts`
  - 主角相關：`character-skinned-assets.ts`（載入、反量化、每層 LOD 的幾何、模板）、`character-skinned.ts`（每個實例：mixer、狀態機、劍、布料骨、LOD）、
    `character-lod.ts`（`HeroLod`）、`character-model.ts`（`createHeroMaterial`、`HERO_GROUP`）、`character-material.ts`（`SurfaceOut` 契約，可選 `rim`、`normal`、`ao`、`cutout`）
- 調台：`apps/client/lab/enemies.html`、`src/render/lab/enemies-lab.ts`
- `scripts/char-pipeline/**`（技術美術 #4 的 `garments/**`、`hair/**` 除外）
- `docs/tech/creatures.md`、`docs/tech/char-pipeline.md`（§1–§9；§10–§11 是技術美術 #4 的）、本檔

不可編輯：`render/combat-anim.ts`（總監）、技術美術 #1 的世界檔案（`renderer`、`post`、`scenery`、`lighting`、`sky`、`materials`、`palette`、`assets.ts`、`water.ts`、`context.ts`…，只能讀或匯入）、#3 的 `vfx*`、`game/**`、#4 的 `garments/**`、`hair/**`。

## 已完成

- M1：怪物、程序化修士、劍光（細節見 creatures.md 與 git 歷史）。
- Quaternius UAL 蒙皮修士（D-046）：一個 SkinnedMesh、劍是額外骨、`skirt_l/r`／`robe_f/b`／`hair` 程序化布料骨、技能時序對齊、`cultivator.glb` 294 KB。
- 主角 `lead`（D-050），仍在 `?hero=lead` 後面：
  - `run.mjs lead`（約 30 秒）：MakeHuman 形變 → 重擺成 UAL T-pose（靜止 = 綁定）→ 程序皮膚貼圖（眼睛、眉、唇、髮際、髮帽下緣頭皮、暖色 AO）→ 合併服裝、轉移權重、剔除被遮住的身體面、兩段減面 → finish 重建骨架、meshopt 簡化出 LOD1、壓縮。
  - 臉部大改（監製說「像皮影戲的鬼臉」之後）：眼球前推、眼白、虹膜、高光、細眼線、暖膚、次表面散射、劍眉、唇色，臉型改成丹鳳眼、高鼻樑、顴骨、窄而有稜角的下顎。總監已接受，等監製判斷要不要更帥。
  - 一個英雄 = 一個 draw call + 一個陰影 draw call：單一材質，用每頂點群組（`surf.w` 2/3/4 = 皮膚／服裝／頭髮）選貼圖組，只有頭髮做 alpha test。
  - LOD0 20,921、LOD1 9,412 三角形；`lead.glb` 1.38 MB（5 張 1024 WebP）。LOD 依螢幕大小與人群數量切換。
  - 服裝跟腿（`GARMENT_CLOTH`）：弓步、抬膝時不再穿出黑色褲管。肩甲黑塊：AO 改成只壓間接光，加上 #4 調亮皮革。銀冠加暖色。
  - 量測：腳步滑移全速約 0.21 m/s（3.6%），和人體模型相當；30 位英雄 CPU 動作更新 1.19 ms／幀（人體模型 1.31 ms，雲端容器 SwiftShader）。數字見 char-pipeline.md §9。

## 進行中／等待

- 總監暫停角色美術路線：監製仍覺得主角不好看，路線重新評估中。在總監給新方向之前，不再調臉、頭髮、布料外觀。下面兩項先擱著。
- 等監製對臉的判斷。要更帥的話，總監定的方向是：保留 MakeHuman 幾何，在 bpy 加幾個程序化 shape key（顴骨上提、下顎角、眉骨、鼻樑，用平滑的放射狀位移），再把畫的五官做得更俐落（眉、睫毛線更清楚）。不做手雕 target。
- 監製核可後才把主角改成預設（拿掉 `?hero=` 的條件，`loadCultivatorTemplate` 預設載 `lead.glb`）。

## 下一步（建議）

1. 監製看過後依意見調臉（見上）。
2. 主角改成預設後，`character-skinned-dress.ts` 的過渡期漢服只剩沒有 `--outfit` 時用，可以考慮刪掉。
3. 怪物的距離 LOD（creatures.md §9）。
4. 已知但未處理（美術路線暫停）：御劍站姿（`Fly`）近看時，左腿膝蓋附近會從長袍左半片的淺色布穿出一塊深色褲管。遊戲鏡頭距離下看不出來（`screenshots/ta2-final-game-fly-crop.png`），
   調台近看才明顯（`kind=cultivator&hero=lead&action=move&flying=1&speed=0.6&dist=4.2&pitch=8&ty=1.7&face=35`）。
   量過：飛行時大腿擺角 0.41–0.70 rad，下擺跟隨係數已是 0.92–0.95，所以不是跟隨不夠；比較可能是屈膝時膝蓋往前凸，或 `_XM_RAMP` 過渡區的線性混合。

## 注意事項（坑）

- `skinIndex` 必須是 `Uint32Array`：WebGL2 後端只對 32 位元整數陣列用 `vertexAttribIPointer`。
- `userData(key, 'vec4')` 讀的是「正在畫的物件」的 `userData`；第一次畫之前就要設好。LOD1 網格和 LOD0 共用同一組 `Vector4`。
- SkinnedMesh 要手動給 `boundingSphere`，否則第一次剔除會在 CPU 蒙皮整個網格。
- meshopt 量化以網格為單位，所以 GLB 裡每個 LOD 有自己的 skin（反綁定矩陣不同）。反量化要用每個網格自己的 `skeleton.boneInverses`，不能共用第一個網格的。
- `HeroLod.update` 只理會透視相機；陰影相機不能切 LOD，否則身上會有 LOD 不一致的自陰影。
- Blender 的 DECIMATE COLLAPSE 會把平的下擺片收成大三角旗；LOD 一律用 finish 的 meshopt simplify（誤差上限 0.01）。
- bpy：圖片要 `alpha=True` 建立、材質要把 alpha 接到 BSDF，否則匯出會丟掉 alpha（皮膚的粗糙度在 alpha）；但 AO 烘焙要在接 alpha 之前做。
- 腳本 import body.py／skin.py 做探測時，它們都有 `__main__` 防護。
- 截圖一律 `?backend=webgl2`，一次最多兩張。開發伺服器：在 `apps/client` 執行 `npx vite --port <port> --strictPort --bypass-lock`（背景）。
- 調台常用：`kind=cultivator&hero=lead&dist=1&pitch=0&ty=1.66&fov=22`（1 m 肖像）、`face=<度>`、`lod=9`（強制 LOD1）、`mode=poses`、`mode=crowd&n=30&measure=1`。
