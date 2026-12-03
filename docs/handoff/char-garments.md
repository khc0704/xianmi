# 交接：主角服裝、頭髮、配件（技術美術 #4）

## 目標

在無頭 Blender（bpy 5.3）用程式建模男主角（劍修）的服裝、頭髮與配件，貼合技術美術 #2 的 MakeHuman 身體（UAL T-pose），輸出一個未蒙皮的 `lead_outfit.glb`，交給技術美術 #2 的 skin 步驟合併並轉移權重（D-050）。

設計：

- 白色交領右衽內衣、淡青瓷色長袍、深青無袖外褂（下擺、門襟、領緣有金色雲紋，背後有雲紋圓章）。
- 寬袖，袖口收束，收進深色皮護腕。
- 深色織錦腰封加金邊、細皮帶、玉珮紅穗。
- 左肩皮革青銅肩甲加斜背帶。
- 深色褲、綁腿、軟靴。
- 高髻銀冠髮簪、長馬尾、中分鬢髮貼臉。

完整技術說明見 `docs/tech/char-pipeline.md` §10（服裝）、§11（頭髮）。

## 已完成

- **幾何**：全部部件已建好，並貼合最新的 rest 身體（含臉部修正後的頭型、較寬的頸）。
- **四開衩袍**：長袍和外褂的下擺全部綁 `SIDE_L`／`SIDE_R`，前後中線有細縫。
  - 長袍前後中縫後面各加一片內襯（`robe_lining_f`／`robe_lining_b`，綁 `PANEL_F`／`PANEL_B`），idle 時不再露出褲腿。
- **頭髮重做**：
  - 柔和髮際線，髮緣有固定寬度的短髮絲。
  - 掃髮卡、中分鬢髮沿臉頰垂到下巴以下、太陽穴碎髮。
  - 馬尾 4 束，有扭轉和波浪。
  - 帶簪頭的斜插髮簪。
  - 暖黑髮色加光澤帶。
- **袖子**：腋下垂墜、袖口前收褶、袖口布邊加金線。
- **外褂背面**：雲紋圓章、後開衩金邊。
- **貼圖**：
  - UV 利用率從 57% 提到約 68%（`rectify_uv`、肩線接縫、間距 0.002）。
  - AO 下限 0.35。
  - 鏡像部件只用對稱遮擋物烘 AO（修好右袖頂上的黑斑）。
  - 肩甲皮革調亮到約 sRGB 72/50/34。
- **肩甲**：每片從袖子表面推出 1.2–1.8 cm，手臂放下時袖子不再穿出。
- **減面**：服裝加頭飾 9,228 → 8,504，頭髮 2,244 → 2,052。
- **整合驗證**：
  - skin 步驟合併後 LOD0 共 20,921 面。
  - 已在調台和遊戲內截圖驗證：idle、run、姿勢表，以及 run 和 idle 的近拍。
- **文件**：`docs/tech/char-pipeline.md` §10、§11，以及 `docs/assets.md` 的 6 筆 Poly Haven 登記。

## 進行中

無。

## 下一步

已由技術美術 #2 處理：
- LOD1 改用 meshopt simplify（error 0.01），下擺完整。
- 跑步膝蓋穿出：英雄服裝的 skirt 跟隨係數改為 0.92–0.95。
- 耳後頭皮：`body.py --cap-edge` 會依我的髮帽邊緣畫上髮色。
- 銀冠偏藍：在 shader 給低彩度金屬加暖色調。

還沒處理：
1. **三角面總預算**：角色預算 16k，目前 LOD0 是 20.9k。要再減，需要總監決定砍哪裡（身體在服裝下已剔除 10,229 面）。
2. **UV 利用率**約 68%，略低於 70%。下一步可以把小配件（玉珮、靴）的島縮放比例調低。

完整重建：`node scripts/char-pipeline/run.mjs lead --outfit=<lead_outfit.glb> --cap-edge=<lead_hair_cap_edge.json>`。

## 指令

```bash
S=<scratchpad>
node scripts/char-pipeline/garments/fetch-textures.mjs $S/cg/tex
$S/xianmi-bpy-5.3.0/bin/python -I scripts/char-pipeline/garments/build.py \
  $S/char-out/lead-rest.glb $S/char-out/lead-rest.json $S/char-out/lead_outfit.glb \
  --textures $S/cg/tex [--preview <prefix> --views front,three_quarter,back,portrait,closeup,back_head --res 600x1000 --samples 24]
node scripts/char-pipeline/run.mjs skin $S/char-out/lead-rest.glb $S/char-out/lead-rest.json <out>/lead-dressed.glb --outfit=$S/char-out/lead_outfit.glb
```

- 不加 `--textures` 時，只輸出各表面的純色預覽，約 3 秒，用來調形狀。
- `--only a,b` 只保留指定部件。
- 完整流程約 50 秒；加上 Cycles 預覽，每張約 20 秒。
- 在調台看：用 vite 另開一個 `publicDir` 指向含 `assets/characters/lead-dressed.glb` 的資料夾，再開 `/lab/enemies.html?backend=webgl2&kind=cultivator&hero=lead-dressed&action=idle&face=180&dist=3.2&ty=0.8&pitch=12`。
  - `face` 轉角色，`mode=poses` 看 18 個姿勢。
  - 載入要等 6–12 秒。

## 坑

- Workbench 在容器裡不能算圖（沒有 EGL），預覽一律用 Cycles CPU。
- 左右對稱的部件只建半邊。`finish_geometry` 會先鏡像，再套不對稱的褶。
  - 貼圖用鏡像前的半邊（`V_tex`）算裝飾。
  - AO 用最終形狀算，而且只用對稱遮擋物，因為兩半共用 UV。
- 長袍、內襯和外褂的下擺必須用同一個褶場（`FOLD_K`、`FOLD_SEED`），也要用同樣以絕對 z 計算的外擴，不然會互相穿插。
- `rectify_uv` 要在 `grid()` 之後、`orient`／`flip` 之前呼叫。
- `save_png` 原樣寫入數值，所以 baseColor 要先手動轉成 sRGB。
- 法線貼圖用 OpenGL 慣例（+V 向上）。three.js 用導數建 TBN，能處理鏡像的 UV。
- 頭髮的髮絲沿 V 方向。材質要 alpha test 0.5、DoubleSide。
- 預覽時匯入身體 GLB，只刪掉新匯入的小網格，不然會把小的服裝部件（例如前襟）一起刪掉。
- 調台不要加 `freeze=1`（模板還沒載入就凍結，會是 T-pose）。在 swiftshader 跑遊戲截圖要加 `quality=low` 和 `--wait=25000`。
- 姿勢表有 18 個角色，超過擁擠門檻 12，所以只有最近的 4 個用 LOD0，其餘是 LOD1（由 finish 產生）。

## 負責的檔案

- `scripts/char-pipeline/garments/**`
- `scripts/char-pipeline/hair/**`
- `docs/handoff/char-garments.md`
- `docs/tech/char-pipeline.md` 的 §10「服裝」、§11「頭髮」
- `docs/assets.md`：只追加登記
