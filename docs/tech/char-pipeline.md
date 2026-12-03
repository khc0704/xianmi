# 角色管線（MakeHuman 身體 → UAL 骨架 → 遊戲）

負責人：技術美術 #2（生物）。決策：D-046（UAL 骨架與動作）、D-050（身體用 MakeHuman，服裝用 bpy 程式建模）。
程式在 `scripts/char-pipeline/`：Python 腳本給 bpy 執行，Node 腳本負責 gltf-transform。

## 1. 一鍵重建

```bash
XIANMI_TOOLS=<scratchpad> node scripts/char-pipeline/run.mjs lead [--outfit=<lead_outfit.glb>] [--cap-edge=<lead_hair_cap_edge.json>] [--tris=16000] [--texture=1024]
```

這個指令會依序做 fetch → body → skin → finish，最後寫出 `apps/client/public/assets/characters/lead.glb`，約 30 秒。
`--outfit` 和 `--cap-edge` 都是服裝美術的輸出（§10、§11）；`--cap-edge` 是髮帽下緣，body 會把它以上的頭皮塗成髮色（§4）。
中間檔放在 `<XIANMI_TOOLS>/char-out/`（`lead-rest.glb`、`lead-rest.json`）和 `<XIANMI_TOOLS>/xianmi-skin-*/`。

| 指令 | 作用 |
|---|---|
| `tools` | 建立工具目錄（見 §2） |
| `fetch` | 依 `makehuman.json` 下載 MakeHuman 資料並逐檔驗 sha256；不符就中止 |
| `pin <design.json>…` | 把設計檔用到、但清單還沒有的形變目標下載下來，算 sha256 後寫回 `makehuman.json`。改設計前先跑這個，再把清單一起提交 |
| `body <design.json> <out-dir> [--cap-edge=…]` | 產生 UAL 靜止姿勢的身體（§4），也就是給服裝美術的介面（§5） |
| `skin <rest.glb> <rest.json> <out.glb> [--outfit=…]` | 合併服裝、轉移權重、剔除被遮住的身體面、減面，再交給 finish 產生 LOD1 並壓縮（§6、§7） |
| `lead-anime [--tris=25000] [--texture=1024]` | 二次元主角：VRoid CC0 素體 → 動漫頭髮＋toon 外裝 → `lead-anime.glb`（§12） |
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
     - 髮帽下緣（`--cap-edge`，服裝美術給的 48 點，靜止空間）：重擺後算出頭部「放置空間 → 靜止空間」的平移，
       把貼圖像素搬到靜止空間，依方位角內插髮帽下緣高度。下緣以下 `SCALP_REACH`（8 mm）起、半徑不超出髮帽 8 mm 的頭皮都塗成髮色。
       耳朵比髮帽凸出，所以不會被塗到。沒有這一步，耳後到後頸會在髮帽的 alpha 邊緣下露出一條膚色頭皮。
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
  目前 `lead` 是 20.9k：身體 10.4k、服裝 8.1k、頭飾 0.45k、頭髮 2.05k。總監已接受 LOD0 約 22k，條件是要有 LOD1（§7）。

## 6. skin 步驟（`skin.py`）

1. 匯入靜止身體，焊接 glTF 在 UV 接縫拆開的頂點，清除自訂法線，再加上 5 根布料骨。
2. 有服裝時：
   - 先依 `_XM_BIND` 轉移權重，這時身體還完整。
   - 前後片（`_XM_BIND` 1 / 2）的兩側：依 |x| 從 0 到 0.11 m，按平方曲線最多把 90% 的 ramp 改給同側的 `skirt_l/r`（`LEG_SPREAD`、`LEG_SHARE`）。
     目前的服裝把所有下擺片都綁 3 / 4（左右兩片，前後中縫開衩），1 / 2 只剩中縫後面的窄內襯，所以這條規則只影響內襯。
   - 再剔除被遮住的身體面：從身體頂點沿法線往外射線，`--reach` 範圍內（預設 0.05 m）打到 `outfit` 面就算被遮住。三個頂點都被遮住的面刪掉，用來省面數、避免穿模。
3. 減面，COLLAPSE、X 軸對稱、三角化，分兩段：
   1. 先只減雙手：權重群組 `hands`，不反轉，比例算到手剩 30%（`HAND_KEEP`）。
   2. 再減全身：`Head`、`neck_01`、雙手反轉後當保護權重（`--protect`，預設 8）。目標是 `--tris` 減掉服裝的面數。
   - 為什麼分兩段：臉受保護後目標常常達不到，沒保護的部位就會被減光。第一版就是這樣把雙手整個吃掉的。
4. 每個頂點最多 4 個影響骨並正規化，合併成一個網格後匯出。LOD1 不在這裡做（Blender 的 COLLAPSE 會把平的下擺片收成大三角旗），改在 finish（§7）。
   `joints.json` 帶 `rest_pose: true`，並把布料骨合併進 `joints`。

## 7. finish 與執行時

- `finish.mjs` 用 UAL 的骨名與區域旋轉重建骨架（手指和 leaf 骨不要），依骨名重新對應 `JOINTS_0`，再 `prune → dedup → textureCompress(webp) → meshopt(high)`。
  - 靜止姿勢模式（`rest_pose: true`）：區域位置 = 父骨世界旋轉⁻¹ ·（關節 − 父關節），區域旋轉照抄 UAL。所以靜止 = 綁定。
  - 擬合模式：見 §8。
  - LOD1（`--lod`，預設 0.45，0 = 不做）：複製 `character` 的每個 primitive，用 meshoptimizer 的 simplify（gltf-transform `simplifyPrimitive`）
    減到 45%，誤差上限 0.01（相對於該 primitive 的尺寸）。UV 接縫和開放邊界由 meshopt 保住，所以下擺片的外形不會塌。
    新節點叫 `character_lod1`，和 `character` 共用骨架、材質和貼圖。`lead` 目前是 20,921 → 9,412 三角形，GLB 多約 0.1 MB。
  - meshopt 量化以網格為單位，所以兩個 LOD 各自拿到一份修正過反綁定矩陣的 skin。執行時每個網格用自己的 skin 反量化（`rig.dequant(mesh)`）。
- 遊戲以 `?hero=<name>` 載入 `characters/<name>.glb`（名稱限 `[a-z0-9_-]`）。動作仍然來自 `cultivator.glb`。
  - 依節點名稱分 LOD 層（`_lod<n>` 結尾；沒有就是 0）。每層的 primitive 依材質名分組：`skin`（身體）、`outfit*`、`hair*`。
  - **一個英雄 = 一個 draw call + 一個陰影 draw call**（另加劍光、符文特效）。
    - 每層合成一個 `SkinnedMesh`，只用一個材質（`createHeroMaterial`）。不合併貼圖圖集，雲紋才不會糊。
    - 每頂點的 `surf.w` 是群組：2 = 皮膚、3 = 服裝、4 = 頭髮（`HERO_GROUP`）；程序化的劍與劍鞘維持原本的值（≤ 1）。
    - shader 同時取樣三組貼圖，再用群組遮罩（`step` 夾出的 0/1）選擇。群組在三角形內是常數，不會在邊界混色。
    - 只有頭髮群組做 alpha test（alpha > 0.5），和溶解遮罩一起寫進 `maskNode`。全部雙面；背面法線由 three 自動翻轉。
  - 皮膚：
    - 顏色取貼圖 RGB，粗糙度取 alpha。alpha < 0.035 的地方當眼睛高光，輸出自發光。
    - 便宜的次表面散射：在明暗交界帶（N·L 約 −0.45 到 0）加一層「膚色 × 偏紅」的自發光，暗部也加一點常數，讓陰影偏暖，不會發灰。用 `context.ts` 的 `towardSun`。
    - 邊緣光降到 15%，耳朵就不會發白。
  - 服裝與頭髮：
    - baseColor；normal map 只在服裝群組套用（沒有切線屬性時，three 用螢幕空間導數建 TBN），其他群組用幾何法線。
    - ORM：R 是 AO，G 是粗糙度，B 是金屬度。AO 只用 35% 乘進 albedo 當縫隙暗部（`CAVITY`），完整的 AO 給 `aoNode`，只壓間接光。
      第一版把 AO 以 80% 乘進 albedo，肩甲下深色皮革疊上烘焙 AO 就變成黑塊；直射光本來就有陰影貼圖處理。
    - 低彩度的金屬（銀冠、銀飾）乘上暖色 `WARM_SILVER`，粗糙度加 0.12。不然它們反射天空，在遊戲裡偏藍。
    - 邊緣光 40%。受擊閃白、溶解和邊緣光都和身體共用 `createCreatureMaterial`。
  - 有服裝時，程序化漢服只保留劍和劍鞘（`weaponParts`）。LOD1 也帶一份。
  - 沒有服裝時（過渡期）：
    - Head、頸、手和膚色區用貼圖（`surf.w = 2`）。
    - `spine_03` 和鎖骨在人體模型空間 NECK_Y − 0.03 以上的部分也用貼圖，讓接縫藏在領口底下。
    - 其餘頂點沿用 `bodySurface` 塗成長袍並稍微膨脹。
    - 程序化漢服建在人體模型的骨架上，再依每根骨的位移搬到主角身上。Head 的部件改用頭頂當錨點，`spine_03` 的部件（領口、劍鞘）改用頸部。
  - 動作：`pelvis.position` 軌道以「主角靜止位置 + 腿長比 × 相對位移」重算。步態的自然速度乘同一個比例（`stride`），背劍位置也一起平移（`backHilt`）。
- LOD 切換（`character-lod.ts`，`HeroLod` 繼承 three 的 `LOD`，渲染器在每次投影時呼叫 `update(camera)`）：
  - 只看透視相機。陰影相機（正交）不切換，所以陰影永遠和主畫面同一層，身上不會出現 LOD 不同造成的自陰影痘痕。
  - 依螢幕大小而不是公尺：英雄投影高度 < 畫面高度的 8.5%（`farFraction`）就用 LOD1，遲滯 10%。
    遊戲相機離玩家 16–20 m（桌機）、手機直式 27–34 m，固定「15 m 以外」會讓玩家自己幾乎一直是 LOD1。
    在桌機 FOV 38° 下，8.5% 約等於 32 m。
  - 人群：上一幀畫面內（球體對視錐）超過 12 位英雄時，只有最近的 4 位留在 LOD0（已在 LOD0 的放寬到前 6 位，避免來回跳）。
  - 調台加 `?lod=<比例>` 可以改 `farFraction`；`lod=9` 強制 LOD1，`lod=0` 只剩人群規則。
- 布料骨若已在 GLB 裡就直接用，否則執行時補上（人體模型的路徑就是這樣）。
- 布料跟隨（`ClothTuning`，模板決定）：
  - 程序化漢服：`skirt_*` 跟大腿轉動的 60%（上限 0.8 rad），大角度時把裙片往骨軸收 35%（`tuck`）。
  - 服裝：`skirt_*` 跟 92%（上限 1.7 rad），大腿往前抬（膝蓋往前，相對靜止方向的前向分量增加）時再提高到 95%（上限 1.9 rad），不收裙片。
    下擺片現在分左右、前後開衩，跟腿走才不會被大腿穿出；之前在弓步和抬膝時，黑色褲管會從青色外褂中間穿出來，看起來像黑斑。
  - 前後片（`robe_f/b`）仍跟兩腿平均的 40%。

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
- 腳步滑移（在瀏覽器裡驅動模板，取 `ball_l/r` 在支撐期的水平速度，再加上遊戲的地面速度 6 m/s × speed01）：
  | speed01 | 地速 | 主角平均滑移 | 人體模型平均滑移 |
  |---|---|---|---|
  | 0.15 | 0.9 m/s | 0.10 m/s | 0.20 m/s |
  | 0.3 | 1.8 m/s | 0.07 m/s | 0.15 m/s |
  | 0.6 | 3.6 m/s | 0.13 m/s | 0.09 m/s |
  | 1 | 6 m/s | 0.21 m/s | 0.13 m/s |
  全速時約 3.6%，肉眼看不出來，不另外修。
- 30 位英雄同屏（調台 `mode=crowd&n=30&hero=lead&measure=1`，雲端容器的 SwiftShader）：動作更新每幀 1.19 ms（每位 0.040 ms），
  同樣 30 位人體模型修士是 1.31 ms，差異在雜訊內（CPU 成本在 mixer，不在網格）。102 個 draw call（每位約 3.4：本體、陰影、符文特效，揮劍時加劍光），
  LOD0 6 位、LOD1 24 位，約 75 萬三角形（含陰影；人體模型修士是 56 萬）。
- 監製核可外觀後，把主角改成預設（目前仍在 `?hero=lead` 後面）。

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

類別編號見 `piece.py`：0 FOLLOW、1 PANEL_F、2 PANEL_B、3 SIDE_L、4 SIDE_R、5 HAIR、6 HEAD、7 RIGID、8 SKIRT_BLEND（只有二次元版用，見 §12）。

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
| 合併後的主角（LOD1） | 9,412 | |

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

- LOD1 由 finish 步驟產生（見 §7）：對每個 primitive 做 meshopt simplify，ratio 0.45，error 0.01。`lead` 從 20,921 減到 9,412 三角形，下擺完整。
- 改服裝時要注意 error 上限：沒有它，平的下擺片會被收成幾個大三角形（之前用 Blender DECIMATE 時就是這樣）。
- 姿勢表有 18 個角色，超過擁擠門檻 12，所以只有最近的 4 個用 LOD0。要檢查 LOD1，看姿勢表就可以。

### 一鍵重建

```bash
node scripts/char-pipeline/run.mjs lead --outfit=<lead_outfit.glb> --cap-edge=<lead_hair_cap_edge.json>
```

`--cap-edge` 會讓 `body.py` 依髮帽邊緣，把耳後到後頸的頭皮畫成髮色。

## 12. 二次元主角 `lead-anime`（角色美術 #6，D-057）

```bash
XIANMI_TOOLS=<scratchpad> node scripts/char-pipeline/run.mjs lead-anime [--tris=25000] [--texture=1024]
```

依序 fetch（VRoid）→ `anime/body.py` → `anime/dress.py` → `anime/assemble.py` → `finish.mjs`，寫出
`apps/client/public/assets/characters/lead-anime.glb`，約 1.5 分鐘；中間檔留在 `<XIANMI_TOOLS>/xianmi-anime-*/`。
設計參數全部在 `lead-anime.json`。寫實版 `lead` 的流程不受影響。

### 素體來源（`vroid.json`）

- OpenGameArt「VRoid Studio CC0 models」的 `base_male.zip` → `Base_Male.vrm`。壓縮包與 VRM 都釘 sha256，下載到
  `<XIANMI_TOOLS>/xianmi-vroid-<zip sha256 前 12 碼>/`（自己的空目錄），用 `python3 -I -m zipfile` 解開。
- `body.py` 每次都讀 VRM meta，`licenseName` 不是 `CC0` 就中止（pixiv 自訂授權不能用）。授權證據見 `docs/assets.md`。

### body（`anime/body.py`）

- 匯入 VRM（`bone_heuristic='TEMPERANCE'`），只留 `Body` 與 `Face`；丟掉 VRoid 的頭髮、衣服、嘴內、`EyeExtra`。
- 表情烘進基底：`expression` 是 glTF morph target 索引 → 權重。總監要「沉著自信」：8 號 BRW_Angry 0.3（眉平、眉尾微揚）、
  10 號 BRW_Surprised 0.1、18 號 EYE_Angry 0.2（眼睛不要瞇）、34 號 MTH_Fun 0.3（嘴角一點笑意）。名稱在 VRM GLB 的
  `meshes[].primitives[0].extras.targetNames`；Blender 裡叫 `target_N`。
- 眼睛：在眼白的 UV 上逐像素還原 3D 位置，沿臉的前方射線找虹膜、高光層並取樣，合成一張不透明的眼睛貼圖
  （`toon_eye` 不用 alpha）；虹膜用亮度做漸層對應（`colors.iris`，琥珀色）。
- 臉部貼圖：去掉下唇的白色高光點、把嘴線改成 `colors.mouth`、壓低眼周的紅暈。
- 頭部圖集（1024²）：上方是縮成 1024×約 730 的臉，下方是左右眼（0.5 倍）、眉毛、睫毛、眼線（0.75 倍，染成
  `colors.brow` / `colors.lash`），以天際線演算法打包。眉毛類只取「有畫到東西」的三角形的範圍；完全透明的三角形
  UV 收到一個保留的透明像素。`toon_face`、`toon_eye`、`toon_brow` 共用這一張。
- 比例（`proportions`）：腿 1.1、肩 1.4（鎖骨方向拉長）、胸 1.05、頭 0.98、手 0.9（以手腕為中心縮放）；結果約 7.5 頭身、身高 1.84 m。
- 手指放鬆（`hands`）：VRoid 的 T 姿勢手指是張開伸直的，UAL 沒有手指骨，所以在烘焙前先擺好：食指、無名指、小指的
  第一節往中指收攏一半（`spread` 0.5），三節各彎 14°／20°／14°，乘上各指係數（拇指 0.4、食指 0.8、中指 1、無名指 1.15、
  小指 1.3）。彎曲軸是「指向 × 掌心朝下」，所以左右手共用同一套參數。握劍點（`SWORD_GRIP`，手腕往前 8.5 cm）仍落在掌心到指根之間。
- 皮膚平塗（`skin_flat`）：VRoid 的皮膚貼圖帶有烘焙的肌肉明暗與細紋。和中位膚色差異在 `lum`／`sat`（0.16）以內的像素
  換成遮罩內大半徑模糊（貼圖寬的 1.6%），只保留 30% 的低頻漸層（`keep`）；嘴線、鼻線、眼周等差異大的像素不動。
  身體貼圖沒有線條要保留，容差放寬 2.5 倍（`body_tolerance`）。
- 權重 J_Bip_* → UAL 22 根（手指、腳趾併到手、腳），用 `ual.repose` 擺到 UAL 靜止姿勢。

### dress（`anime/dress.py`、`anime/toon.py`、`anime/tresses.py`）

- 版型沿用 `garments/`（§10）。動漫身材較窄，所以：袖子 `sleeve_volume` 0.4（`outfit.build` 的參數，寫實版是 1）、
  肩甲改用相對上臂的 `PAULDRON` 參數並全部用深色皮革＋銅邊（`accessories.build` 的 `lames` 參數）。
- 內袍下襬：`robe.flare` [0.04, 0.07, 0.08]（寫實版 `ROBE_FLARE` 是 [0.07, 0.12, 0.13]）。窄下襬蓋住褲管，站姿是一條長直的輪廓，不再像喇叭褲。
- `robe.binds` 用 `piece.py` 的常數名指定綁定類別：內袍前片、後片、前後兩條開衩襯布、外褂後片全部 `SKIRT_BLEND`
  （寫實版依序是 SIDE_L、SIDE_L、PANEL_F、PANEL_B、SIDE_L）。外褂前片維持 `SIDE_L`／`SIDE_R`。權重規則見下方 assemble。
- `ToonShader` 繼承寫實版 `Shader`，只換底層：布料、皮革是 `palette` 的平塗色；金屬用法線分出亮、暗兩階；
  玉有一點高光；腰封是深藍底配金色小菱紋。跑各部件上色函式時，`flat_noise()` 把 `shading` 的雜訊函式暫時換成常數，
  所以寫實版的雲紋、滾邊、鉚釘等圖案都直接變成平塗。
- 描線：圖集上每個布片的邊（UV 島邊緣，排除鏡射片的中線）畫 `outfit_line_px` 寬的深色線；雲紋帶內緣也畫線。
  線色是底色乘冷色調再壓暗，不是純黑。
- AO 只做淡淡的色偏（`outfit_ao`，最多 22%），不把光影畫進底色。
- 頭髮：透鏡截面的封閉髮束（上面凸、下面平一點、兩側收尖）。髮帽 → 8 束貼頭的後梳髮束（寬、浮高低，頭頂不碎）→
  瀏海（含一縷垂到眼前的）→ 每側 3 縷鬢髮（前、後、耳前）→ 髮髻 → 8 束馬尾（綁 `hair` 布料骨，`_XM_RAMP` 從髮根漸增）。
  髮色貼圖是深藍黑的程序化髮絲。
- 銀冠（髮箍＋圓弧前板＋0.1 m 頭簪＋玉珠）做成外裝部件（`toon_metal` / `toon_jade`，走外裝圖集），綁 HEAD。
- 輸出 `anchors.json`：`hair` 布料骨移到馬尾綁點；`hair_1..3` 放在馬尾中心線（`tresses.ponytail` 寫入的 `sk.tail`）上
  `hair_chain`（[0.25, 0.5, 0.75]）弧長比例的位置；`hair_spine` 是中心線本身，給 assemble 分權重用。

### assemble（`anime/assemble.py`）

- 權重、剔除被衣服遮住的身體面（頭、臉不剔）、超過 `--tris` 才減面（保護頭部）。
- `_XM_OUTLINE`：同位置頂點的法線平均後，轉成 glTF 軸寫入（VEC3）。
- `COLOR_0.r`：描線寬度。皮膚 1、臉 0.8、頭髮 0.9、布 1、金屬 0.7、玉 0.6、眼睛與眉毛 0；眼睛 2–4 cm、嘴 1.2–2.7 cm
  內漸弱到 0，避免反向外殼在眼窩、嘴角穿出。
- 臉部法線：從頭部截面量出的橢球（中心在眼睛上方 1 cm）算法線，下巴以下 2–5.5 cm 漸變回原法線，接脖子不留縫。
- 頭髮法線：髮帽與頭頂髮束的法線換成「臉部橢球＋`hair_shell`」的橢球法線（`hair_normal_blend` 1.0，從橢球中心下方 7 cm
  漸入、髮冠高度以上漸出），讓 toon 的光環在頭頂連成一條帶，而不是每束各一段。
- 接觸陰影直接畫進底色（toon 材質沒有投影）：把貼圖像素還原成 3D 位置，朝固定光向射 9 條錐狀光線（BVH），
  遮蔽量模糊（`contact_shadow.feather`，貼圖寬的 0.6%）後，在線性色彩空間乘上「去飽和一半的 `extras.shade` 色」
  （`contact_shadow.desaturate` 0.5）。直接在 sRGB 值上乘 #F0C0BA 會變成飽和的橘紅色（runtime 的陰影色還會再乘一次），
  所以不要那樣做。選取範圍用平滑權重而不是硬遮罩，邊緣自然淡出。瀏海 → 額頭（光向 (0,−1,1.1)、射程 4.5 cm、強度 0.75），
  臉與頭髮 → 脖子（光向 (0,−0.6,1)、射程 8 cm、強度 0.5，從下巴往下 3–8.5 cm 淡出、左右 4.5–7.5 cm 淡出）。
  修改過的圖要換成新的打包影像（`paint.to_image`）才會被匯出。
- 材質 `extras.shade`（陰影色，乘在底色上）：`colors.skin_shade` #E8C4C0（#F0C0BA 稍微去飽和，脖子陰影不那麼橘）、`colors.face_shade` #F4C8C0 與 `shade.*`。
- `finish.mjs` 讓 `toon_brow`、`toon_hair` 維持 `MASK`（0.5），其他材質一律 `OPAQUE`。

#### 下襬權重（`skin.garment_weights` 的 `SKIRT_BLEND`）

總監第二輪：跑步時內袍前片整片甩出、露襯裡；3/4 背面從外褂後開衩看到褲子。做法：

- 每一半跟自己那條腿：`_XM_RAMP` 以下，x 在 ±`BLEND_WIDTH`（7 cm）內用 smoothstep 混合 `skirt_l`／`skirt_r`，中線平滑過渡。
- `robe.skirt_share` 0.7：只有 70% 跟腿，其餘依朝向分給 `robe_f`／`robe_b`（朝向 = 頂點相對兩髖中點的水平方向，
  `back = smooth(facing + 0.5)`）。runtime 的 `skirt_*` 跟大腿 0.92，長袍全跟會整片甩到前面；七成時前腳那半片蓋過膝蓋垂下，
  外褂後片也帶到 `robe_b` 的跑步後擺。
- `robe.calf_share` 0.6：膝蓋以下（往下 20 cm 漸入）朝後的頂點把 60% 給 `calf_l`／`calf_r`（同樣左右混合）。待機姿勢後腳膝蓋
  微彎，小腿會從只跟大腿的後片穿出；跑步時後擺會被腳跟帶起。膝下朝後的部分不再給 `robe_b`，改給 `skirt_*`。
- 中縫：`SKIRT_BLEND` 頂點先把身體轉來的 `thigh_*` 併進 `skirt_*`，再在 |x| < `SEAM_WIDTH`（4 cm）內和左右鏡射後的權重平均，
  縫兩側頂點權重一致（實測縫上成對頂點最大差 0.019），外褂後開衩與內袍中縫在任何姿勢都不會被拉開。
- 以上組合讓縫附近每個頂點最多 4 根骨。超過 4 根時 skin 會丟掉最小的，左右兩邊丟的骨不一樣，縫就會被拉開（第一次就是這樣）。
- 襯布與前後片用同一套權重函數（只看位置），開衩永遠閉合，不會閃出襯裡。
- `garment_weights` 新參數都有預設值（`arm=None`、`skirt_share=1`、`calf_share=0`），寫實版沒有 `SKIRT_BLEND`，權重不變。

#### 馬尾骨鏈

- `hair_1 → hair_2 → hair_3` 依序掛在 `hair` 下（`finish.mjs` 的 `CLOTH_PARENT`），靜止世界旋轉是單位四元數（和其他布料骨一樣）。
- 權重：原本給 `hair` 的頂點投影到馬尾中心線求弧長比例 s，以 knots [0, 0.25, 0.5, 0.75] 的平滑帽函數把 `hair` 的份額分給
  `[hair, hair_1, hair_2, hair_3]`；共 1,080 個頂點，髮尾 100% 在 `hair_3`。
- runtime 還沒驅動時這三根骨只是跟著 `hair`，不會壞；技術美術 #5 會把它們當彈簧鏈。

#### 臉部 SDF 陰影圖

- 合約（和技術美術 #5 相同）：`toon_face` 的 `occlusionTexture`（R 通道，512²，TEXCOORD_0）是門檻圖。φ ∈ [0°, 180°] 是太陽
  水平方向相對頭部前方、往角色左側（glTF 靜止 +X）量的角度；texel 在 φ/180 ≤ t 時受光。光從右側來時取鏡射
  u' = 2·axisU − u，`material.extras.faceSdfAxisU` = 0.5。
- UV 對稱檢查（`mirror_axis`）：臉網格在 x 方向偏了 −0.52 mm，以 (xmax + xmin)/2 為鏡射中心；UV 縫上同一位置有多個 loop，
  取 UV 最接近的那個配對。1,945 個頂點中 1,942 對，u 誤差最大 0.0004、v 誤差最大 0.001，鏡射軸 u = 0.5。
- 烘焙（`face_sdf`，參數在 `face_sdf`）：把 `toon_face` 的貼圖像素還原成 3D 位置，用臉部橢球的法線求每個 texel 剛好轉暗的角度
  φ_lit = atan2(左, 前) + arccos(`terminator` / R) + `bow`·((z − 眼嘴中點)/0.07)²，交界線在臉頰上彎成弧形，額頭與下巴先暗。
  再和解析的鼻影三角取最小值（`nose`：從鼻尖往遠側伸 1.1 cm、高 1.8 cm，φ 30° 開始長、80° 長滿）。等價於「每個 texel 取最大受光 φ」，
  但目標是風格化的橢球而不是原網格的 Lambert，所以不會斑駁。t = φ/180，遮罩內模糊（`blur`，貼圖寬 0.4%）讓門檻單調平滑，
  再往外擴 6 px，避免 mip 混到遮罩外。
- 結果：0–30° 幾乎全亮；45–60° 遠側臉頰出現一條乾淨弧線、鼻下出現小三角影；90° 一半；120–150° 只剩近側臉頰；眼窩與眉毛
  不畫進 SDF，永遠可讀。左右鏡射的角度互相吻合。預覽表：`screenshots/anime-face-sdf-sheet.png`。
- 以 near-lossless WebP 存（14.8 KB，往返最大誤差 1/255），算第 5 張貼圖。`textureCompress` 的 `pattern` 只有在名稱與 URI
  都不符時才排除，所以 SDF 貼圖給 URI `toon_face_sdf.png`：主壓縮跳過它，另一道 nearLossless 壓它。

### 預算與現況

- LOD0 19,843 面（身體 5,139、衣服 8,052、頭飾 492、頭髮 6,160），LOD1 8,920；檔案 682,620 位元組（約 0.68 MB）；31 根關節
  （UAL 22 + skirt_l/r、robe_f/b、hair、hair_1..3）；5 張貼圖（skin 512²、head 1024²、outfit 1024²、hair 512×1024、face SDF 512²），
  符合技術美術 #5 的上限（最多 6 張）。

### 坑

- `python -I` 不會把腳本目錄放進 `sys.path`，每支腳本自己加。模組名不能和 `garments/`、`hair/` 撞名
  （所以叫 `tresses.py`、`dress.py`）。
- VRoid 臉的網格只有頭的前半；量頭的大小要用頭部的身體截面，不能用臉的外框。
- glTF 匯出不會轉換自訂屬性的座標軸：`_XM_OUTLINE` 要自己先轉成 glTF 軸。
- 用 `pixels` 改過的 Blender 影像匯出時仍是原本打包的位元組；要建新影像重新接到材質。
- 肖像上皮膚的細小顆粒主要不是貼圖：後處理的 GTAO（`post.ts`，半解析度、沒有降噪）在下巴、脖子這類深度變化處
  會留下抖動狀雜點；`?quality=low`（關掉 AO）就沒有。
- 3/4 角度脖子在下巴下方的暖橘帶主要是 runtime：頭部投影在脖子上的陰影，加上 skin 群組的明暗交界暖色
  （`TOON_LOOK.skin.bleed` 1，用陰影色的色相）。畫進底色的接觸陰影現在只有約 10% 的暗化。
- 頭髮光環的形狀（上緣平、下緣鋸齒）由總監在 shader 端處理；資產端只負責讓法線連續（橢球法線）。
- 頭頂輪廓的「半透明灰弧」：輪廓內側那條灰帶是 runtime 的 rim（lookdev `k.rim=0` 就消失），頭髮貼圖沒有 alpha（RGB），
  不是髮帽的透明度。頭冠右側天空上那片淡灰弧則和 rim、描線（`k.outlinePixels=0`）、AO（`quality=low`）都無關，
  同一畫面換成寫實版 `lead` 也有，是背景，不是這個資產。

