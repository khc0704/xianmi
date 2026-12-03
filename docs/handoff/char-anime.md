# 交接：二次元男主角 `lead-anime`（角色美術 #6）

> 最後更新：2026-12-03（第一階段外觀樣本完成；已處理總監 v1 審查 5 點與第一階段審查 3 點）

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
  3. 下半身：`robe.flare` 縮成 [0.04, 0.07, 0.08]，前後片綁 `robe_f`／`robe_b`，站姿是長直下襬，不再像喇叭褲。
  4. 接觸陰影：瀏海 → 額頭、下巴與頭髮 → 脖子，用光線錐畫進 `toon_head`／`toon_skin` 底色。
  5. 皮膚陰影色 #F0C0BA。
- 總監第一階段審查：
  1. 脖子接觸陰影太橘紅：改在線性色彩空間乘「去飽和一半的陰影色」，射程 14 → 8 cm、強度 0.9 → 0.5，邊緣平滑淡出；
     `skin_shade` #F0C0BA → #E8C4C0（稍微去飽和）。3/4 角度剩下的暖帶是 runtime 的頭部投影＋皮膚明暗交界暖色（見 char-pipeline §12 坑）。
  2. 皮膚雜點：`skin_flat` 把臉與身體貼圖的皮膚換成大半徑模糊、只留 30% 低頻漸層。肖像上剩下的細顆粒是後處理 GTAO
     （`quality=low` 對照圖沒有），屬 render 端。
  3. 手：縮成 0.9，手指收攏並微彎（`hands`）。指尖離手腕 16.9 → 13.1 cm；握劍點（手腕前 8.5 cm）約在指根，仍可握。
- 目前輸出：LOD0 19,843 面、LOD1 8,920 面、約 0.66 MB、4 張貼圖（skin 512²、head 1024²、outfit 1024²、hair 512×1024）。
- 第一階段截圖（DPR 2）在 `screenshots/`：`anime-portrait`、`anime-body-front`、`anime-body-34`、`anime-body-back`、
  `anime-run-pose`、`anime-game-idle(-crop)`、`anime-game-run(-crop)`、`compare-body-lead-vs-anime`、`compare-portrait-lead-vs-anime`。

## 進行中

- 無（等總監審查第一階段）。

## 下一步（第二階段候選）

1. 依總監回饋修外觀。
2. 跑步時內袍前片（綁 `robe_f`）是一整片硬板跟著前腳甩出，內側還露出一小片襯裡；可考慮分成左右兩片或調 ramp。
3. 背面開衩在站姿 3/4 背面會露出褲管。
4. LOD1 的臉與耳朵；馬尾只有一根 `hair` 骨（甩動較僵）。
5. 遊戲截圖要等 40 秒（24 秒時主角還沒載入，畫面是程序化替身）。

## 注意事項

- 下載檔不可信：VRoid 壓縮包放在 `<XIANMI_TOOLS>/xianmi-vroid-<sha 前 12 碼>/` 自己的空資料夾，Python 一律 `-I`；`-I` 不會把
  腳本目錄加進 `sys.path`，所以每個腳本自己 `sys.path.insert`。`anime/` 的模組不能和 `garments/`、`hair/` 撞名
  （所以叫 `tresses.py`、`dress.py`）。
- VRoid 表情 shape key 在 Blender 叫 `target_N`，名稱在 GLB `meshes[].primitives[0].extras.targetNames`。
- 用 `pixels` 改過的 Blender 影像，匯出時仍是原本打包的位元組；要用 `paint.to_image` 建新影像再接回材質。
- toon 頭髮光環：`toon-material.ts` 用 `atan(p.x, p.z)` 的髮絲雜訊（±0.11）推移光環，而光環帶寬只有約 ±0.04，
  所以光環一定是鋸齒狀；深色頭髮上光環色偏灰。這是 shader 端，資產端已讓法線連續。
- 技術美術 #5 的限制：整個 GLB 最多 6 張 baseColor 貼圖；`extras.shade` 是乘在底色上的陰影色；`toon_hair`／`toon_brow` 用 MASK 0.5。
- swiftshader 截圖很慢（640×720@2x 約 1 分鐘），一次只開一個瀏覽器；遊戲畫面要等 25–30 秒主角才載入。

## 擁有的檔案

`scripts/char-pipeline/**`（含 `anime/`、`garments/`、`hair/`）、`scripts/char-pipeline/lead-anime.json`、`scripts/char-pipeline/vroid.json`、
`apps/client/public/assets/characters/lead-anime.glb`、`docs/tech/char-pipeline.md`、`docs/assets.md`、本檔。
