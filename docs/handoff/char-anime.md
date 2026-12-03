# 交接：二次元男主角 `lead-anime`（角色美術 #6）

> 最後更新：2026-12-03（第二輪 5 項完成：下襬分片、外褂後開衩、馬尾骨鏈、臉部 SDF、光環弧診斷；`lead-anime` 已是遊戲預設主角，D-058）

## 目標

依 D-057 把主角改成二次元（原神／鳴潮）風格：VRoid CC0 素體＋程序化動漫頭髮＋重新上色的漢服外裝，輸出
`apps/client/public/assets/characters/lead-anime.glb`，與 `lead.glb` 同骨架、同靜止姿勢、同座標，給 toon 材質使用
（契約見 `docs/tech/char-pipeline.md` §12）。第一階段只做外觀樣本，做完就停下回報。

## 已完成

- 素體：OpenGameArt「VRoid Studio CC0 models」的 `Base_Male.vrm`（VRM meta `licenseName: CC0`，每次建置都檢查）。
  `anime/body.py` 轉成 UAL 靜止姿勢：烘焙表情、比例（腿 1.1、肩 1.4、胸 1.05、頭 0.98、手 0.9，約 7.5 頭身）、手指放鬆、
  眼睛合成、臉部貼圖清理與皮膚平塗、1024² 頭部圖集（臉＋眼＋眉＋睫毛＋眼線），權重 J_Bip → UAL。
- 頭髮：`anime/tresses.py` 程序化透鏡截面髮束（髮帽、8 束後梳髮束、瀏海、每側 3 縷鬢髮、髮髻、8 束馬尾）＋銀冠＋玉頭簪。
- 外裝：`anime/dress.py` 重用 `garments/` 版型，`anime/toon.py` 的 `ToonShader` 換成平塗色＋金色雲紋＋描線＋淡 AO 色偏。
- 組裝：`anime/assemble.py` 權重、剔除、`_XM_OUTLINE`、`COLOR_0.r`、臉部與頭髮的橢球法線、畫進底色的接觸陰影、`extras.shade`。
- 一鍵重建：`XIANMI_TOOLS=<scratchpad> node scripts/char-pipeline/run.mjs lead-anime`（含下載約 1 分 20 秒；已驗證輸出與迭代版逐位元相同）。
- 總監 v1 審查：
  1. 表情：`expression` 改成 8 號 0.3、10 號 0.1、18 號 0.2、34 號 0.3（眼睛睜開、眉平眉尾微揚、嘴角淡笑）。
  2. 頭頂光環：頭髮法線完全換成橢球法線（`hair_normal_blend` 1.0），後梳髮束從 10 束減為 8 束、加寬、貼近髮帽。
     光環已連成一條弧；剩下的鋸齒是 `toon-material.ts` 的髮絲雜訊（見注意事項），在第一階段回報中提給總監。
  3. 下半身：`robe.flare` 縮成 [0.04, 0.07, 0.08]，站姿是長直下襬，不再像喇叭褲（綁定方式第二輪改了，見下）。
  4. 接觸陰影：瀏海 → 額頭、下巴與頭髮 → 脖子，用光線錐畫進 `toon_head`／`toon_skin` 底色。
  5. 皮膚陰影色 #F0C0BA。
- 總監第一階段審查：
  1. 脖子接觸陰影太橘紅：改在線性色彩空間乘「去飽和一半的陰影色」，射程 14 → 8 cm、強度 0.9 → 0.5，邊緣平滑淡出；
     `skin_shade` #F0C0BA → #E8C4C0（稍微去飽和）。3/4 角度剩下的暖帶是 runtime 的頭部投影＋皮膚明暗交界暖色（見 char-pipeline §12 坑）。
  2. 皮膚雜點：`skin_flat` 把臉與身體貼圖的皮膚換成大半徑模糊、只留 30% 低頻漸層。肖像上剩下的細顆粒是後處理 GTAO
     （`quality=low` 對照圖沒有），屬 render 端。
  3. 手：縮成 0.9，手指收攏並微彎（`hands`）。指尖離手腕 16.9 → 13.1 cm；握劍點（手腕前 8.5 cm）約在指根，仍可握。
- 總監第二輪（細節在 char-pipeline §12「下襬權重」「馬尾骨鏈」「臉部 SDF 陰影圖」）：
  1. 內袍前片：新綁定類別 `SKIRT_BLEND`（8），左右兩半各跟自己的大腿、中線 7 cm 平滑混合；`skirt_share` 0.7（其餘給
     `robe_f`／`robe_b`），長袍不會整片甩到前面。襯布用同一套權重，開衩不再閃出襯裡。跑、閃避翻滾、突刺（dashSlash）、御劍都看過。
  2. 背面：外褂後片與內袍後片也改 `SKIRT_BLEND`。修的過程發現兩個額外問題也一併修了：待機後腳小腿從內袍後片穿出
     （`calf_share` 0.6：膝下朝後的頂點部分跟小腿）；中縫兩側權重不一致（身體轉來的 thigh 權重＋每頂點 4 骨上限丟掉不同的骨）
     讓後開衩在待機時被拉開——現在縫附近權重左右鏡射平均、thigh 併進 skirt，成對頂點最大差 0.019。
  3. 馬尾骨鏈 `hair_1 → hair_2 → hair_3`（掛在 `hair` 下，靜止世界旋轉單位），1,080 個頂點沿馬尾平滑分權重，髮尾 100% 在 `hair_3`。
  4. 臉部 SDF：`toon_face.occlusionTexture`（512²，WebP near-lossless 14.8 KB）、`extras.faceSdfAxisU` 0.5；UV 鏡射對稱已驗證
     （1,942/1,945 對，u 誤差 ≤ 0.0004、v ≤ 0.001）。預覽表 `screenshots/anime-face-sdf-sheet.png`。
  5. 頭頂灰弧：輪廓內灰帶是 runtime rim（`k.rim=0` 消失）；頭冠旁天空的淡灰弧在寫實 `lead` 同畫面也有，與 rim／描線／AO／
     畫質無關，是背景。頭髮貼圖沒有 alpha，資產端無需修改。
- 目前輸出：LOD0 19,843 面、LOD1 8,920 面、682,620 位元組（約 0.68 MB）、31 根關節、5 張貼圖（skin 512²、head 1024²、
  outfit 1024²、hair 512×1024、face SDF 512²）。
- 第二輪截圖（DPR 2）在 `screenshots/`：`anime-portrait-yaw35`、`anime-portrait-yaw-35`、`anime-body-front`、`anime-body-34`、
  `anime-body-back`、`anime-run-pose`、`anime-flight-pose`、`anime-face-sdf-sheet`（第一階段的 `anime-portrait`、`anime-game-*`、
  `compare-*` 是舊版）。截圖腳本在 scratchpad `a6/round2shots.sh`（lookdev `?backend=webgl2&freeze=1&hero=anime`）。

## 進行中

- 無（等總監審查第二輪）。

## 下一步（第二階段候選）

1. 依總監回饋修外觀。
2. 跑步時後腳的後擺被腳跟帶起成一片斜的平面（`calf_share`），快速移動中可接受；要更柔可降 `calf_share`（待機時小腿可能再穿出）
   或由 runtime 加彈簧。`skirt_share`、`calf_share` 都在 `lead-anime.json` 的 `robe` 下，改完一鍵重建即可。
3. 內袍後中縫在外褂下襬正下方偶爾看到 1–2 px 的暗線（縫的 6 mrad 間隙＋描線）。
4. LOD1 的臉與耳朵。
5. 遊戲截圖要等 40 秒（24 秒時主角還沒載入，畫面是程序化替身）；遊戲鏡頭下主角很小，細節用 lookdev 檢查。

## 注意事項

- 下載檔不可信：VRoid 壓縮包放在 `<XIANMI_TOOLS>/xianmi-vroid-<sha 前 12 碼>/` 自己的空資料夾，Python 一律 `-I`；`-I` 不會把
  腳本目錄加進 `sys.path`，所以每個腳本自己 `sys.path.insert`。`anime/` 的模組不能和 `garments/`、`hair/` 撞名
  （所以叫 `tresses.py`、`dress.py`）。
- VRoid 表情 shape key 在 Blender 叫 `target_N`，名稱在 GLB `meshes[].primitives[0].extras.targetNames`。
- 用 `pixels` 改過的 Blender 影像，匯出時仍是原本打包的位元組；要用 `paint.to_image` 建新影像再接回材質。
- toon 頭髮光環的形狀由總監在 shader 端處理（上緣平、下緣鋸齒）；資產端只負責讓法線連續。
- 下襬改權重時要注意每頂點 4 骨上限：縫兩側若超過 4 根，skin 丟掉的骨左右不同，縫就會在動畫中被拉開。檢查方法：
  載入 `rigged.glb`，找 |x| < 4 mm 的成對頂點比較權重（scratchpad `a6/probe/seam.py`）。
- 其他工程師常同時開無頭瀏覽器，記憶體不足時截圖程序會被砍；一次只跑一個，失敗就重拍。
- 技術美術 #5 的限制：整個 GLB 最多 6 張 baseColor 貼圖；`extras.shade` 是乘在底色上的陰影色；`toon_hair`／`toon_brow` 用 MASK 0.5。
- swiftshader 截圖很慢（640×720@2x 約 1 分鐘），一次只開一個瀏覽器；遊戲畫面要等 25–30 秒主角才載入。

## 擁有的檔案

`scripts/char-pipeline/**`（含 `anime/`、`garments/`、`hair/`）、`scripts/char-pipeline/lead-anime.json`、`scripts/char-pipeline/vroid.json`、
`apps/client/public/assets/characters/lead-anime.glb`、`docs/tech/char-pipeline.md`、`docs/assets.md`、本檔。
