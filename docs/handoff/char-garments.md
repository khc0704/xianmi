# 交接：主角服裝、頭髮、配件（技術美術 #4）

## 目標

在無頭 Blender（bpy 5.3）用程式建模男主角（劍修）的服裝、頭髮與配件，貼合技術美術 #2 的 MakeHuman 身體（UAL T-pose），輸出一個未蒙皮的 `lead_outfit.glb`，交給技術美術 #2 的 skin 步驟合併並轉移權重（D-050）。

設計：白色交領右衽內衣、淡青瓷色長袍（前後片、高開衩）、深青無袖外褂（下擺、門襟、領緣有金色雲紋），寬袖收進深色皮護腕，深色織錦腰封加金邊、細皮帶、玉珮紅穗，左肩皮革青銅肩甲加斜背帶，深色褲、綁腿、軟靴，高髻銀冠髮簪、長馬尾、兩縷鬢髮。

## 已完成

- 幾何：全部部件已建好並貼合身體（`garments/outfit.py`、`garments/accessories.py`、`hair/hair.py`）。
- 貼圖：UV 展開與打包（`garments/atlas.py`）、程序化加 Poly Haven CC0 材質的著色（`garments/shading.py`）、AO 烘焙，輸出 1024² 的 baseColor／normal／ORM，以及 1024² 頭髮 RGBA。
- 匯出：`garments/build.py --textures` 輸出 GLB。內含兩個材質：`outfit`（雙面）和 `hair`（MASK、雙面），以及頂點屬性 `_XM_BIND`、`_XM_RAMP`。
- 中期 Cycles 預覽已交給總監（正面、四分之三、背面、上半身特寫、肖像）。

## 進行中

- 打磨：鬢髮貼臉、髮簪造型、袖子與下擺的褶、外褂背面、UV 利用率（目前 57%）。
- 接到技術美術 #2 的 `run.mjs skin --outfit=`，然後拍遊戲內截圖。

## 下一步

1. 鬢髮往臉側收（目前右側一縷離臉太遠）。
2. UV 打包利用率提高到 70% 以上。
3. 跑 skin 步驟，在調台用 `?backend=webgl2` 截圖：姿勢表、肖像、40° 遊戲鏡頭。
4. LOD1（約 50%）。
5. 撰寫 `docs/tech/char-pipeline.md` 的「服裝」「頭髮」兩節，並在 `docs/assets.md` 補資產登記。

## 指令

```bash
S=<scratchpad>
node scripts/char-pipeline/garments/fetch-textures.mjs $S/cg/tex
$S/xianmi-bpy-5.3.0/bin/python -I scripts/char-pipeline/garments/build.py \
  $S/char-out/lead-rest.glb $S/char-out/lead-rest.json <out>/lead_outfit.glb \
  --textures $S/cg/tex [--preview <prefix> --views front,three_quarter,back,closeup,portrait --res 600x1000 --samples 24]
```

- 不加 `--textures` 時，只輸出各表面的純色預覽，比較快，用來調形狀。
- `--only a,b` 只保留指定部件。
- 完整流程約 45 秒；加上 Cycles 預覽，每張約 20 秒。

## 坑

- Workbench 在容器裡不能算圖（沒有 EGL），預覽一律用 Cycles CPU。
- 左右對稱的部件只建半邊。`finish_geometry` 會先鏡像，再套不對稱的褶。
  - 貼圖用鏡像前的半邊（`V_tex`）算裝飾。
  - AO 用最終形狀算。
  - 兩半共用 UV。
- 長袍和外褂的下擺必須用同一個褶場（`FOLD_K`、`FOLD_SEED`），也要用同樣以絕對 z 計算的外擴，不然兩層會互相穿插。
- `save_png` 原樣寫入數值，所以 baseColor 要先手動轉成 sRGB。
- 法線貼圖用 OpenGL 慣例（+V 向上）。three.js 用導數建 TBN，能處理鏡像的 UV。
- 頭髮的髮絲沿 V 方向。材質要 alpha test 0.5、DoubleSide；如果用各向異性，旋轉設 π/2。
- 預覽時匯入身體 GLB，只刪掉新匯入的小網格，不然會把小的服裝部件（例如前襟）一起刪掉。

## 負責的檔案

- `scripts/char-pipeline/garments/**`
- `scripts/char-pipeline/hair/**`
- `docs/handoff/char-garments.md`
- `docs/tech/char-pipeline.md` 的「服裝」「頭髮」兩節
- `docs/assets.md`：只追加登記
