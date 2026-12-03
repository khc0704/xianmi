# 交接：二次元男主角 `lead-anime`（角色美術 #6）

> 最後更新：2026-12-03（第一階段：外觀樣本進行中）

## 目標

依 D-057 把主角改成二次元（原神／鳴潮）風格：VRoid CC0 素體＋程序化動漫頭髮＋重新上色的漢服外裝，輸出
`apps/client/public/assets/characters/lead-anime.glb`，與 `lead.glb` 同骨架、同靜止姿勢、同座標，給技術美術 #5 的 toon 材質使用
（契約見任務說明與 `docs/tech/char-pipeline.md`「二次元主角」一節）。第一階段只做外觀樣本，做完就停下回報。

## 已完成

- 素體：OpenGameArt「VRoid Studio CC0 models」的 `Base_Male.vrm`（VRM meta `licenseName: CC0`，每次建置都檢查）。
  `anime/body.py` 把它轉成 UAL 靜止姿勢：烘焙表情（眉 8 號 0.55、眼 18 號 0.75）、比例（腿 1.1、肩 1.4、胸 1.05、頭 0.98）、
  眼睛合成（眼白＋虹膜＋高光射線取樣成單張不透明貼圖，虹膜改琥珀色漸層）、臉部貼圖清理（下唇白點、嘴線、眼周紅暈）、
  臉＋眼＋眉＋睫毛＋眼線合成一張 1024² 頭部圖集（天際線打包），權重 J_Bip → UAL。約 7.5 頭身。
- 頭髮：`anime/tresses.py` 程序化透鏡截面髮束（髮帽、後梳髮束、瀏海、鬢髮、髮髻、馬尾）＋銀髮冠＋玉頭簪（後兩者走外裝圖集）。
- 外裝：`anime/dress.py` 重用 `garments/` 版型（pauldron 改用 `PAULDRON` 相對上臂參數），`anime/toon.py` 的 `ToonShader`
  把寫實材質換成平塗色＋金色雲紋＋描線（布片邊緣、雲紋邊）＋淡 AO 色偏。
- 組裝：`anime/assemble.py` 權重、遮蔽剔除（頭部不剔）、`_XM_OUTLINE`（焊接平均法線，glTF 軸）、`COLOR_0.r` 描線寬
  （眼、眉 0；眼周、嘴附近漸弱）、臉部橢球法線、`extras.shade`。`finish.mjs` 讓 `toon_brow`／`toon_hair` 保持 MASK 0.5。
- 目前輸出：LOD0 19,826 面、LOD1 8,910 面、約 0.68 MB、4 張貼圖（skin 512²、head 1024²、outfit 1024²、hair 512×1024）。

## 進行中

- 外觀修正：肩甲位置（改用上臂相對參數）、肩寬（shoulder 1.4）、袖子太膨、領口穿插、髮冠太小、頭簪太長。
- `run.mjs lead-anime` 一鍵重建、`docs/tech/char-pipeline.md` 新節、`docs/assets.md` 登記。

## 下一步

1. 看 lookdev（`/src/render/debug/lookdev.html?backend=webgl2&hero=anime&frame=portrait|body|game&freeze=1&yaw=…`）逐項修。
2. 遊戲內 `/?hero=anime&backend=webgl2` 待機、跑步截圖；與寫實版並排（`&compare=1`）。
3. 第一階段截圖放 `screenshots/`（deviceScaleFactor 2），回報總監。

## 注意事項

- 下載檔不可信：VRoid 壓縮包放在 scratchpad 自己的空資料夾，Python 一律 `-I`；`-I` 不會把腳本目錄加進 `sys.path`，
  所以每個腳本自己 `sys.path.insert`。`anime/hair` 不能叫 `hair.py`（會跟 `hair/hair.py` 撞名），所以叫 `tresses.py`；
  外裝驅動也不能叫 `outfit.py`（撞 `garments/outfit.py`），所以叫 `dress.py`。
- VRM 0.x 面向 glTF −Z（Blender +Y）；匯入要 `bone_heuristic='TEMPERANCE'`，骨軸看 `bone.matrix_local.to_3x3().col[i]`。
- `ToonShader` 用 `flat_noise()` 暫時把 `shading` 的雜訊函式換成常數，讓寫實版各部件的上色函式直接變平塗；寫實版不受影響。
- 技術美術 #5 的限制：整個 GLB 最多 6 張不同的 baseColor 貼圖；`extras.shade` 是乘在底色上的陰影色。
- swiftshader 截圖很慢（640×720@2x 約 1 分鐘），一次只開一個瀏覽器；`shot` 的 screenshot timeout 要拉長。

## 擁有的檔案

`scripts/char-pipeline/**`（含 `anime/`、`garments/`、`hair/`）、`scripts/char-pipeline/lead-anime.json`、`scripts/char-pipeline/vroid.json`、
`apps/client/public/assets/characters/lead-anime.glb`、`docs/tech/char-pipeline.md`、`docs/assets.md`、本檔。
