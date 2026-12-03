# 角色管線（MakeHuman 身體 → UAL 骨架 → 遊戲）

負責人：技術美術 #2（生物）。決策：D-046（UAL 骨架與動作）、D-050（身體用 MakeHuman，服裝用 bpy 程式建模）。
程式在 `scripts/char-pipeline/`：Python 腳本給 bpy 執行，Node 腳本負責 gltf-transform。

## 1. 一鍵重建

```bash
XIANMI_TOOLS=<scratchpad> node scripts/char-pipeline/run.mjs lead [--outfit=<lead_outfit.glb>] [--tris=16000] [--texture=1024]
```

這個指令會依序做 fetch → body → skin → finish，最後寫出 `apps/client/public/assets/characters/lead.glb`，約 45 秒。
中間檔放在 `<XIANMI_TOOLS>/char-out/`（`lead-rest.glb`、`lead-rest.json`）和 `<XIANMI_TOOLS>/xianmi-skin-*/`。

| 指令 | 作用 |
|---|---|
| `tools` | 建立工具目錄（見 §2） |
| `fetch` | 依 `makehuman.json` 下載 MakeHuman 資料並逐檔驗 sha256；不符就中止 |
| `pin <design.json>…` | 把設計檔用到、但清單還沒有的形變目標下載下來，算 sha256 後寫回 `makehuman.json`。改設計前先跑這個，再把清單一起提交 |
| `body <design.json> <out-dir>` | 產生 UAL 靜止姿勢的身體（§4），也就是給服裝美術的介面（§5） |
| `skin <rest.glb> <rest.json> <out.glb> [--outfit=…]` | 合併服裝、轉移權重、剔除被遮住的身體面、減面，再交給 finish（§6） |
| `rig <in.glb> <out.glb>`、`standin …` | 舊的 D-047 路徑：任意人形網格自動擬合 UAL 骨架。保留給外部模型用（§8） |

## 2. 工具與安全

- 工具目錄是 `XIANMI_TOOLS`，沒設就用系統暫存目錄。專案本身不增加任何相依。
  - `xianmi-bpy-5.3.0/`：Python 3.13 venv，內含 `pip install bpy==5.3.0`（約 430 MB）。服裝美術共用同一份，只讀。
  - `xianmi-gltf-transform-4.5.1/`：`@gltf-transform/{core,extensions,functions}@4.5.1`、`meshoptimizer@1.3.0`、`sharp@0.35.6`。
  - `xianmi-makehuman-<commit 前 12 碼>/`：MakeHuman 資料快取。
- 下載和產生的檔案都視為不可信，各放在自己的目錄。腳本放在 repo，以路徑當參數傳入；Python 一律用 `-I` 執行。
  bpy 腳本自己把 `scripts/char-pipeline/` 加進 `sys.path`，好讓它能載入 `ual.py`。
- MakeHuman 一律從 `raw.githubusercontent.com/makehumancommunity/makehuman/<commit>/makehuman/data/` 取得。commit 和每個檔案的 sha256 都釘在 `makehuman.json`。
  資產是 CC0：檔頭寫明 "explicitly released as CC0"，repo 根目錄也有 `LICENSE.ASSETS.md`。
- bpy wheel 沒有 Draco 和 meshopt 的解碼器。匯入 Blender 的 GLB 不能壓縮，壓縮只在 finish 這一步做。

## 3. 座標與骨架

- glTF 軸向：+Y 向上，角色面向 +Z，角色左手在 +X，單位公尺，腳底 y = 0。
  Blender 內部座標換算為 (x, −z, y)，見 `ual.py` 的 `to_blender` / `to_gltf`。
- MakeHuman 的 `base.obj` 單位是分米，原點在胯部，軸向和 glTF 相同。
- 骨架用 UAL 的 22 根變形骨，手指不用（手指三角形在執行時會被丟掉），再加 5 根布料骨：
  - `robe_f`、`robe_b`：pelvis 的子骨，位置在腰的前後。
  - `skirt_l`、`skirt_r`：pelvis 的子骨，位置在髖關節。
  - `hair`：Head 的子骨，位置在後腦約綁髮處。

  布料骨在靜止時的世界旋轉為單位旋轉，由 `render/character-skinned.ts` 程序化驅動。
- `skeleton.mjs` 從 `cultivator.glb` 讀出 UAL 各關節的世界座標，給 body 步驟當重擺姿勢的目標。

## 4. body 步驟（`body.py`）

1. 形變目標：依設計檔（`lead.json`）的權重套用 `targets/*.target`（每行是 `頂點 dx dy dz`）。
   - 巨集目標的組合方式和 MakeHuman 相同：
     - 族裔目標 `asian-male-young` 決定性別與年齡的外形。
     - `universal-male-young-*muscle-*weight` 疊加肌肉與體重。
     - `height` / `proportions` 依肌肉比例拆權重。
   - `universal-male-young-averagemuscle-averageweight` 是空檔，代表「不改變」。
2. 只保留 `body` 群組和上睫毛。輔助幾何（`helper-*` 的緊身衣、裙、頭髮、牙齒、舌頭、生殖器）和 `joint-*` 立方體全部刪掉。
   - 每眼兩條睫毛帶，平均高度較高的是上睫毛。下睫毛不透明時看起來像一圈黑眼線，所以刪掉。
   - 上睫毛只保留內側 86%（`LASH_SPAN`），外側尾端會在四分之三側臉凸成黑鉤。
   - 睫毛頂點往最近的身體頂點拉 80%（`LASH_HUG`），變成貼著眼瞼的細眼線。
3. 眼球：用 `eyes/high-poly/high-poly.mhclo` 擬合。
   - 每個代理頂點 = Σ wᵢ·base[vᵢ] + 偏移 × 比例；比例由 `x/y/z_scale i j d` 算出（|base[i] − base[j]| / d）。
   - 角膜殼在原貼圖上是透明區（alpha = 0），我們不做透明，直接刪掉。
   - 套完臉部 target 後，眼球比眼瞼深約 5 mm，眼睛整圈發黑。所以眼球往前推 `EYE_PUSH` = 4 mm。
4. 縮放到設計身高，腳底對齊 y = 0。
5. 權重：MakeHuman 的 `default_weights.mhw`（163 骨，CC0）。每根 MH 骨沿父鏈往上找，直到碰到下表中的骨，再把權重加到對應的 UAL 骨。眼球全部綁到 Head。

   | UAL | MH 骨（含其所有子骨） |
   |---|---|
   | pelvis | root、spine05、spine04、pelvis.L/R |
   | spine_01 / 02 / 03 | spine03 / spine02 / spine01（胸部骨跟著 spine02） |
   | neck_01、Head | neck01–03；head（含臉、下巴、眼、舌） |
   | clavicle / upperarm / lowerarm / hand | clavicle（含 shoulder01）/ upperarm01–02 / lowerarm01–02 / wrist（含掌骨與手指） |
   | thigh / calf / foot / ball | upperleg01–02 / lowerleg01–02 / foot / toeN-1 |

   關節位置取 `default.mhskel` 的 `joints`（頂點群組的質心）。例如 pelvis ← `spine05____head`，hand ← `wrist.L____head`，手的方向取 `finger3-1.L____head`。
6. 重擺成 UAL 靜止姿勢（見下面「為什麼要重擺」）。
   - 先在 MH 關節位置建一副臨時骨架，讓網格隨它變形。
   - 依階層順序旋轉四肢：upperarm、lowerarm、hand、thigh、calf、foot。每根骨以自己的頭為軸，用最小旋轉把「到主要子關節的方向」對齊 UAL 的方向。
   - 把變形後的網格烘焙下來，重新對齊地面，再在新的關節位置建正式骨架。
   - 結果是 T-pose：雙臂水平、雙腿垂直，且靜止 = 綁定。
   - 脊椎、頸、頭、鎖骨保留 MakeHuman 的自然姿態。這些方向的差異只會讓下一個關節的位置偏移幾公分，不會讓任何部位的朝向錯誤。
7. 皮膚貼圖（2048，最後輸出 1024）。RGB 是顏色，**alpha 是粗糙度**。
   - 把每個 UV 三角形柵格化，得到每個貼圖像素的 3D 位置，再用程式畫上這些項目：
     - 膚色和很弱的低頻斑駁。風格是乾淨的寫實偏風格化，不做毛孔。
     - 血色：鼻頭、耳朵、兩頰。
     - T 字部位粗糙度較低（較油亮），唇較亮，頭髮區 0.48，口腔 0.8。
     - 劍眉：內端粗、往外直線上揚、尾端收尖，邊緣清楚，帶少量毛流雜訊。眉位比眼中心高約 1.7 cm。
     - 唇：唇色較飽和；上唇外緣一條稍亮的線，讓唇形清楚。
     - 口腔與唇縫：唇縫（`oris01____tail` 上方 2.1 mm，`LIP_SEAM`）和口腔內壁塗暗紅、粗糙。不然從下方看，唇縫會反射天空，像一條白線。
     - 頭髮：墊在真頭髮下面，也是沒有服裝時的髮型。髮際線是軟邊（中線往臉 6 mm 到往頭頂 8 mm），太陽穴處往下延伸。
   - 臉部定位點都取自骨架關節：`eye.L/R____head`、`oris01____tail`（下唇前緣，唇縫在它上方約 2–3 mm）、`neck01____head`。
   - 眼睛貼圖是程序生成的，只借用原貼圖兩個虹膜圓盤的位置：
     - 暖白色眼白。
     - 深暖棕色虹膜，帶放射紋和較淺的內圈。
     - 深色角膜緣，瞳孔約為虹膜半徑的 0.3。
     - 高光點：在眼球正前方偏上外的頂點畫一個白點。兩眼在同一側，alpha 0.02。shader 把 alpha < 0.035 當成自發光。
   - 眼睛放進圖集的空白區 `EYE_RECT = (0.75, 0.875, 0.125)`。睫毛的 UV 全部指到右上角的純色小方塊。這樣整個身體只有一個材質。
   - 環境光遮蔽：用 Cycles CPU 在 T-pose 烘焙（距離 0.12 m、24 取樣、1024），模糊兩次後再乘進貼圖。
     - 強度是 `--ao`（預設 0.75），但臉正面減半（`FACE_AO_RELIEF`），眼窩才不會變成黑圈。
     - 遮蔽色偏暖（`WARM_AO`）：紅色通道變暗較少。
     - 眼球用 0.45 的強度，正好是上眼瞼和眼角的淡陰影。
     - 烘焙時材質還沒接 alpha。接上的話，Cycles 會把低 alpha 區當半透明，遮蔽會被算淺。
   - 貼圖用 `images.new(..., alpha=True)` 建立，材質把 alpha 接到 BSDF。兩者缺一，Blender 匯出時就會丟掉 alpha 通道。`finish.mjs` 再把材質設回 `OPAQUE`。
8. 輸出 `<name>-rest.glb`（一個蒙皮網格 + UAL 骨架，未壓縮）和 `<name>-rest.json`，格式見 §5。

### 為什麼要重擺，而不是改綁定矩陣

動畫片段只存每根骨的區域旋轉，以 UAL 的靜止姿勢為基準。
如果網格在靜止時的肢體方向和 UAL 不同（MakeHuman 預設是 A-pose、雙腿張開），每個動作都會帶著這個角度差。
有兩種修法：

- **改綁定矩陣**（`finish.mjs` 的擬合模式）：用旋轉 Q 修正逆綁定矩陣。這等於讓蒙皮在每一格動態地把網格扭回 UAL 姿勢。
  好處是不用 Blender；壞處是蒙皮的扭曲每格都會出現，也無法事後修。
- **重擺後烘焙**（body 步驟）：在 Blender 裡做一次同樣的扭轉，把結果存下來。之後靜止 = 綁定，執行時不必做任何修正。
  服裝美術拿到的也是真正的 T-pose 身體，可以直接在上面建模。

MakeHuman 的拓樸乾淨、權重平滑，所以一次性的扭轉很穩定，我們選後者。
AI 或外部網格沒有乾淨的權重時，仍然走擬合模式（§8）。

## 5. 介面：給服裝美術的身體（輸出合約）

改設計時，下面的欄位與規則保持不變。

`<name>-rest.json`：

| 欄位 | 說明 |
|---|---|
| `design`、`height` | 設計名稱與身高（公尺） |
| `axes` | 固定是 `glTF (+Y up, faces +Z, left +X), metres` |
| `rest_pose` | 固定是 `UAL`（T-pose） |
| `joints` | 22 根 UAL 變形骨的世界座標 |
| `cloth` | 5 根布料骨（`robe_f`、`robe_b`、`skirt_l`、`skirt_r`、`hair`）的世界座標 |
| `vertices`、`triangles` | 減面前的身體統計 |
| `hairline` | 畫的髮帽邊緣中線上的 48 個點，繞頭一圈依角度分箱。真頭髮的髮帽或鬢髮要蓋過這條線約 1 cm |

精確數值以 JSON 為準，不要寫死在程式裡；`lead.json` 一改它們就會變。

服裝 GLB（例如 `lead_outfit.glb`）的規則：

- 不蒙皮，和身體同一個空間；每個部件是一個以部件命名的物件。
- 材質：`outfit`（貼圖圖集）和 `hair`（alpha test）。只有名稱以 `outfit` 開頭的面才算遮擋物，會讓下面的身體面被刪掉。
- 以 Blender 的 `export_attributes=True` 匯出兩個每頂點屬性（底線開頭的自訂屬性在 Blender 5.3 匯出匯入都正常）：

  `_XM_BIND` 決定權重怎麼給：

  | 值 | 權重 |
  |---|---|
  | 0 | 複製最近身體表面的權重（DataTransfer、`POLYINTERP_NEAREST`） |
  | 1 / 2 / 3 / 4 | 布料骨 `robe_f` / `robe_b` / `skirt_l` / `skirt_r` 拿 `ramp`，其餘 (1 − ramp) 按最近身體表面的權重分配。1 / 2 的兩側另外把一部分 ramp 分給同側的 `skirt_l/r`（見 §6） |
  | 5 | `hair` 拿 `ramp`，Head 拿 1 − ramp |
  | 6 | 全部綁 Head |
  | 7 | 整個物件剛性綁到它最常見的主骨（護腕、肩甲等皮件，避免拉伸） |

  `_XM_RAMP` 範圍 0..1：0 = 跟身體走，1 = 完全跟布料骨。漸變曲線由服裝美術決定。
- 裙子分前、後、左、右片，兩腿之間不放幾何。
- 預算：整個角色約 20k 三角形。建議分配：身體剔除後 ≤ 8k、服裝 ≤ 9k、頭髮 ≤ 3k。
  目前 `lead` 是 21.8k：身體 10.4k（臉受保護約 8k）、服裝 9.2k、頭髮 2.2k。預算是否調整待總監決定。

## 6. skin 步驟（`skin.py`）

1. 匯入靜止身體，焊接 glTF 在 UV 接縫拆開的頂點，清除自訂法線，再加上 5 根布料骨。
2. 有服裝時：
   - 先依 `_XM_BIND` 轉移權重，這時身體還完整。
   - 前後片（`_XM_BIND` 1 / 2）的兩側：依 |x| 從 0 到 0.11 m，按平方曲線最多把 90% 的 ramp 改給同側的 `skirt_l/r`（`LEG_SPREAD`、`LEG_SHARE`）。
     `skirt_*` 會跟大腿轉動的 60%，前後片只跟兩腿平均的 40%。所以腿外張時，衣襬兩側會跟著走，不會被腿穿出。
   - 再剔除被遮住的身體面：從身體頂點沿法線往外射線，`--reach` 範圍內（預設 0.05 m）打到 `outfit` 面就算被遮住。三個頂點都被遮住的面刪掉，用來省面數、避免穿模。
3. 減面，COLLAPSE、X 軸對稱、三角化，分兩段：
   1. 先只減雙手：權重群組 `hands`，不反轉，比例算到手剩 30%（`HAND_KEEP`）。
   2. 再減全身：`Head`、`neck_01`、雙手反轉後當保護權重（`--protect`，預設 8）。目標是 `--tris` 減掉服裝的面數。
   - 為什麼分兩段：臉受保護後目標常常達不到，沒保護的部位就會被減光。第一版就是這樣把雙手整個吃掉的。
4. 每個頂點最多 4 個影響骨並正規化，合併成一個網格後匯出。
   `joints.json` 帶 `rest_pose: true`，並把布料骨合併進 `joints`。

## 7. finish 與執行時

- `finish.mjs` 用 UAL 的骨名與區域旋轉重建骨架（手指和 leaf 骨不要），依骨名重新對應 `JOINTS_0`，再 `prune → dedup → textureCompress(webp) → meshopt(high)`。
  - 靜止姿勢模式（`rest_pose: true`）：區域位置 = 父骨世界旋轉⁻¹ ·（關節 − 父關節），區域旋轉照抄 UAL。所以靜止 = 綁定。
  - 擬合模式：見 §8。
- 遊戲以 `?hero=<name>` 載入 `characters/<name>.glb`（名稱限 `[a-z0-9_-]`）。動作仍然來自 `cultivator.glb`。
  - GLB 裡的每個 primitive 依材質名分組：`skin`（身體）、`outfit*`、`hair*`。合成一個 `SkinnedMesh`，用 geometry groups 對應材質陣列，每組一個 draw call。
  - 身體材質（`createHeroMaterial`）：
    - 顏色取貼圖 RGB，粗糙度取 alpha。alpha < 0.035 的地方當眼睛高光，輸出自發光。
    - 便宜的次表面散射：在明暗交界帶（N·L 約 −0.45 到 0）加一層「膚色 × 偏紅」的自發光，暗部也加一點常數，讓陰影偏暖，不會發灰。用 `context.ts` 的 `towardSun`。
    - 邊緣光降到 15%，耳朵就不會發白。
  - 服裝材質（`createGarmentMaterial`）：雙面；baseColor；normal map（沒有切線屬性時，three 用螢幕空間導數建 TBN）；ORM 的 R 乘進 albedo，G 是粗糙度，B 是金屬度。
    hair 另外用 alpha > 0.5 當 cutout，和溶解遮罩一起寫進 `maskNode`。
    受擊閃白、溶解和邊緣光都和身體共用 `createCreatureMaterial`。
  - 有服裝時，程序化漢服只保留劍和劍鞘（`weaponParts`）。
  - 沒有服裝時（過渡期）：
    - Head、頸、手和膚色區用貼圖（`surf.w = 2`）。
    - `spine_03` 和鎖骨在人體模型空間 NECK_Y − 0.03 以上的部分也用貼圖，讓接縫藏在領口底下。
    - 其餘頂點沿用 `bodySurface` 塗成長袍並稍微膨脹。
    - 程序化漢服建在人體模型的骨架上，再依每根骨的位移搬到主角身上。Head 的部件改用頭頂當錨點，`spine_03` 的部件（領口、劍鞘）改用頸部。
  - 動作：`pelvis.position` 軌道以「主角靜止位置 + 腿長比 × 相對位移」重算。步態的自然速度乘同一個比例（`stride`），背劍位置也一起平移（`backHilt`）。
- 布料骨若已在 GLB 裡就直接用，否則執行時補上（人體模型的路徑就是這樣）。

## 8. 外部 / AI 網格（D-047 留下的路徑）

`run.mjs rig` → `rig.py` 處理任意人形網格：

1. 以 PCA 找左右軸，用腳的位置判斷面向，再正規化。
2. 用橫截面擬合 UAL 關節。
3. 用 Blender 自動權重；失敗時改用體素代理（voxel remesh 0.009 H）再轉移回來。
4. 長袍區用髖到腿的混合權重。
5. 減面、縮貼圖。

它不重擺，由 `finish.mjs` 的擬合模式用旋轉 Q 修正綁定（見 §4 的比較）。`standin.py` 用 UAL2 自己的人體模型做成一個穿長袍的替身，用來測試這條路徑。

## 9. 已知限制與下一步

- 臉型只靠 MakeHuman 的滑桿（`lead.json`），已經接近極限。目前是乾淨的年輕男性，但還不到武俠男主角的帥氣。
  下一步可以做自訂臉型 target，或改走更風格化的手繪五官，待監製決定。
- 臉部設計意圖（`lead.json` 的臉部 target）：
  - 下顎較方、有稜角（`head-square`、`chin-bones`），下巴略長且前突。
  - 顴骨高、兩頰收瘦。
  - 鼻樑高直（`nose-greek`、`scale-depth`），鼻頭窄。
  - 丹鳳眼：外眼角上揚（`eye-corner1-up`，corner1 是外眼角、corner2 是內眼角），內眼角略下壓，眼睛稍大。
  - 嘴：較寬、唇薄、閉合，人中短。
  - 眉骨稍微前突、眉位稍低。
- 過渡期漢服是照人體模型的尺寸做的，穿在較高的主角身上略鬆。有 `--outfit` 時就不用它。
- 下一步：在 UAL 片段上檢查主角的腳步滑移（步幅已依腿長縮放）、飛行姿勢、30 位主角同屏的 CPU 成本。監製核可外觀後，把主角改成預設。

## 10. 服裝（技術美術 #4）

主角的服裝和配件都在無頭 Blender（bpy 5.3）裡用程式建模，輸出一個未蒙皮的 `lead_outfit.glb`，交給 §6 的 skin 步驟合併。不需要手動建模，也不用 AI 生成。

### 指令

```bash
node scripts/char-pipeline/garments/fetch-textures.mjs <tex-dir>
<bpy-python> -I scripts/char-pipeline/garments/build.py <lead-rest.glb> <lead-rest.json> <out>/lead_outfit.glb \
  --textures <tex-dir> [--preview <prefix> --views front,three_quarter,back,portrait,closeup,back_head --res 600x1000 --samples 24]
node scripts/char-pipeline/run.mjs skin <lead-rest.glb> <lead-rest.json> <out.glb> --outfit=<out>/lead_outfit.glb
```

- 不加 `--textures` 時只輸出純色，約 3 秒，用來調形狀。完整流程約 50 秒。
- `--only a,b` 只保留指定部件。
- stdout 的 JSON 報告每個部件的三角面數、`garments`、`head_gear`、`hair`，以及 `atlas_coverage`。

### 模組

| 檔案 | 內容 |
|---|---|
| `garments/build.py` | 主流程：建幾何 → UV → 著色 → AO → 輸出貼圖與 GLB、預覽 |
| `garments/fitting.py` | 讀 rest 身體（`Body`）、BVH 表面（`Surface`）、投射、推出、鬆弛 |
| `garments/piece.py` | `Piece` 資料結構、格網、鏡像、細分、綁定類別常數 |
| `garments/outfit.py` | 長袍下擺、內襯、外褂（軀幹與下擺）、腰封、褲、綁腿、袖、護腕 |
| `garments/accessories.py` | 交領、外褂領緣、肩甲、斜背帶、皮帶、玉珮、靴 |
| `garments/atlas.py` | UV 展開、打包、柵格化、縮圖與補邊 |
| `garments/shading.py` | 程序化花紋（雲紋、金邊、縫線、圓形背紋）加上 Poly Haven 材質取樣 |
| `garments/palette.json` | 每種表面的底色與粗糙度 |
| `garments/preview.py` | Cycles 預覽（暖色主光、冷色補光、輪廓光） |

### 建模規則

- 部件是格網：每列是一圈（或半圈）點。
  - 先在 rest 身體上量出半徑，再加上偏移、外擴和褶。
  - 左右對稱的部件只建左半（+X），由 `finish_geometry` 鏡像，中線上的點共用。
- 層次由內到外：褲／綁腿 → 長袍下擺與內襯 → 外褂下擺 → 腰封 → 皮帶、玉珮。
  - 長袍和外褂下擺用同一個褶場（`FOLD_K`、`FOLD_SEED`），也用同樣以絕對 z 計算的外擴。這樣兩層的褶同步，不會互相穿插。
  - 內襯也用同一個褶場，比長袍內縮約 5 mm。
- 肩甲的每一片都會從袖子表面推出 1.2–1.8 cm，免得手臂放下時袖子的蓬鬆處穿出肩甲。

### 四開衩袍與綁定類別

下擺做成四開衩：前、後中線各留一道細縫（`VENT`），兩側也開衩。

- 長袍和外褂的每一片下擺都綁 `SIDE_L`，鏡像後是 `SIDE_R`，所以每一半跟自己那條腿走。這樣跑步、翻滾時腿不會穿出前後片。
- 前後中縫後面各有一片窄內襯（`robe_lining_f`／`robe_lining_b`，寬 ±12°）。它們綁 `PANEL_F`／`PANEL_B`，在兩半分開時遮住褲子。
- 玉珮綁 `SIDE_R`（它在角色右側）。
- 其餘部件綁 `FOLLOW`。頭髮帽、鬢髮、銀冠、髮簪綁 `HEAD`，馬尾綁 `HAIR`。
- `_XM_RAMP` 是布料骨的影響度：從開衩上方 4 cm 處的 0 漸變到其下 32 cm 處的 1。

類別編號見 `piece.py`：0 FOLLOW、1 PANEL_F、2 PANEL_B、3 SIDE_L、4 SIDE_R、5 HAIR、6 HEAD、7 RIGID。

### 貼圖流程

1. UV：先用 `rectify_uv` 讓格網部件的每格是矩形；籠狀部件（外褂軀幹、靴）沿接縫做 CONFORMAL 展開。外褂軀幹另外有肩線接縫。
2. 打包：Blender `pack_islands`，CONCAVE、CARDINAL 旋轉、間距 0.002。利用率約 0.68。
3. 柵格化到 2048，每個 texel 記錄位置、法線、表面和部件。
4. 著色：先依表面取樣 Poly Haven 材質，再疊上各部件的花紋。裝飾用鏡像前的半邊（`V_tex`）計算，兩半共用 UV。
5. AO：每 4 texel 投 16 條射線，範圍 0.2 m，數值下限 0.35（`AO_FLOOR`）。
   - 鏡像部件只用對稱的遮擋物（鏡像部件加髮帽）來算，不然肩甲和斜背帶的陰影會被複製到另一側的袖子和外褂上。
   - 非鏡像部件用全部遮擋物。
6. 高度圖轉法線（OpenGL 慣例），再按覆蓋率加權縮到 1024，然後補邊。
7. 輸出 `lead_outfit_basecolor.png`（手動轉 sRGB）、`lead_outfit_normal.png`、`lead_outfit_orm.png`（R 是 AO，G 是粗糙度，B 是金屬度），以及 `lead_hair_basecolor.png`（RGBA）。
   finish 會轉成 WebP。

GLB 有兩個材質，都是雙面：

- `outfit`：baseColor、normal、ORM。
- `hair`：alpha MASK 0.5。

每個頂點帶 `_XM_BIND`、`_XM_RAMP` 兩個屬性。

### 預算

| 項目 | 三角面 | 上限 |
|---|---|---|
| 服裝 | 8,052 | 9k |
| 頭飾（銀冠、髮簪） | 452 | 含在 9k 內 |
| 頭髮 | 2,052 | 3k |
| 合併後的主角（LOD0） | 20,921（身體 10,365） | 總數待總監決定 |

貼圖：服裝 3 張 1024²，頭髮 1 張 1024²。

### 坑

- Workbench 在容器裡不能算圖（沒有 EGL），預覽一律用 Cycles CPU。
- 預覽匯入身體 GLB 時，只刪掉新匯入的小網格，不然會連小的服裝部件一起刪掉。
- 用 `?hero=<name>` 測試時，不要加 `freeze=1`：模板還沒載入就凍結了，結果會是 T-pose。
- 在 swiftshader 跑遊戲截圖要加 `quality=low` 和 `--wait=25000`。

## 11. 頭髮（技術美術 #4）

頭髮在 `hair/hair.py`，由 `garments/build.py` 一起輸出。部件有：

- **髮帽（`hair_cap`）**：24×10 的格網，貼著頭皮。
  - 第一列是固定 1.6 cm 寬的髮緣（`CAP_FRINGE`），貼圖用 V 0–0.15 畫髮根漸淡的短髮絲，所以髮際線是柔的，沒有硬邊。
- **掃髮卡（`hair_sweep_*`，13 片）**：從髮際線往後梳到髻，蓋掉髮帽上的格網感。
- **髻、銀冠、髮簪**。
  - 方向由 `bun_axes` 決定：前方是 FORWARD 投影到髻軸的垂直面。
  - 髮簪斜穿過髻，簪頭是一節帶銀和玉色環的管。
- **馬尾**：4 束，每束 3 片交叉的卡（各 11 列），中間有一根實心芯管。每束有自己的扭轉和波浪。
- **鬢髮（`hair_lock_*`）**：從中分的額角出發，沿臉頰垂到下巴以下，每側 3 片，貼著臉側。
- **太陽穴碎髮（`hair_wisp_*`）**：每側 2 片短卡。

### 髮際線協議（和技術美術 #2）

- `lead-rest.json` 的 `hairline` 是技術美術 #2 在頭皮貼圖上畫的髮際線。
- 在 |方位角| ≤ 約 100° 的範圍，髮帽邊緣沿用這條線再往下 1.1 cm（`CAP_OVERLAP`）。
- 耳後到後頸改用 `NAPE_KEYS`，在 100°–108° 之間平滑過渡。原因是畫的線在耳上翻過去，到 130° 才往下，耳後會露出頭皮。
- 每次輸出都會寫 `lead_hair_cap_edge.json`（48 點，glTF 座標），給技術美術 #2 在耳後重畫頭皮的髮色。

### 著色

- 髮色是暖黑 `#16100C`，不是灰。
- 底色貼圖裡畫了一條暖色光澤帶（`sheen`），在遊戲的一般光照下看起來像各向異性高光。
- 粗糙度 0.55。髮絲沿 V 方向。材質用 alpha test 0.5、雙面；如果用各向異性，旋轉設 π/2。

### LOD1

- 我在 scratchpad 測過：對最終蒙皮後的 GLB 做 gltf-transform `weld` + `simplify`（MeshoptSimplifier，ratio 0.5，error 0.01）+ `meshopt`，結果是 21.8k → 10.9k，外形完整。
- error 上限是重點：沒有它，平的下擺片會被收成幾個大三角形。
- 目前 skin 步驟用 Blender DECIMATE 產生 LOD1（`--lod 0.45`），在調台的姿勢表裡，遠處角色的下擺在 LOD1 會變成大三角旗。已請技術美術 #2 處理。
