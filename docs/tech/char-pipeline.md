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
2. 只保留 `body` 群組和四組睫毛。輔助幾何（`helper-*` 的緊身衣、裙、頭髮、牙齒、舌頭、生殖器）和 `joint-*` 立方體全部刪掉。
3. 眼球：用 `eyes/high-poly/high-poly.mhclo` 擬合。
   - 每個代理頂點 = Σ wᵢ·base[vᵢ] + 偏移 × 比例；比例由 `x/y/z_scale i j d` 算出（|base[i] − base[j]| / d）。
   - 角膜殼在原貼圖上是透明區（alpha = 0），我們不做透明，直接刪掉。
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
7. 皮膚貼圖（2048，最後輸出 1024）。
   - 把每個 UV 三角形柵格化，得到每個貼圖像素的 3D 位置，再用程式畫上這些項目：
     - 膚色和低頻斑駁。
     - 眼窩與兩頰。
     - 劍眉：內粗外細、微微上揚，帶毛流雜訊。
     - 唇色。
     - 頭髮：用來墊在真頭髮下面，也是過渡期的髮型。
   - 臉部定位點都取自骨架關節：`eye.L/R____head`、`oris01____tail`（口縫）、`neck01____head`。
   - 眼球貼圖縮小後放進圖集的空白區 `EYE_RECT = (0.75, 0.875, 0.125)`。睫毛的 UV 全部指到右上角的純色小方塊。這樣整個身體只有一個材質。
   - 用 Cycles CPU 在 T-pose 烘焙環境光遮蔽（距離 0.12 m、24 取樣、1024），以 `--ao`（預設 0.75）的強度乘進貼圖。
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

精確數值以 JSON 為準，不要寫死在程式裡；`lead.json` 一改它們就會變。

服裝 GLB（例如 `lead_outfit.glb`）的規則：

- 不蒙皮，和身體同一個空間；每個部件是一個以部件命名的物件。
- 材質：`outfit`（貼圖圖集）和 `hair`（alpha test）。只有名稱以 `outfit` 開頭的面才算遮擋物，會讓下面的身體面被刪掉。
- 以 Blender 的 `export_attributes=True` 匯出兩個每頂點屬性（底線開頭的自訂屬性在 Blender 5.3 匯出匯入都正常）：

  `_XM_BIND` 決定權重怎麼給：

  | 值 | 權重 |
  |---|---|
  | 0 | 複製最近身體表面的權重（DataTransfer、`POLYINTERP_NEAREST`） |
  | 1 / 2 / 3 / 4 | 布料骨 `robe_f` / `robe_b` / `skirt_l` / `skirt_r` 拿 `ramp`，其餘 (1 − ramp) 按最近身體表面的權重分配 |
  | 5 | `hair` 拿 `ramp`，Head 拿 1 − ramp |
  | 6 | 全部綁 Head |
  | 7 | 整個物件剛性綁到它最常見的主骨（護腕、肩甲等皮件，避免拉伸） |

  `_XM_RAMP` 範圍 0..1：0 = 跟身體走，1 = 完全跟布料骨。漸變曲線由服裝美術決定。
- 裙子分前、後、左、右片，兩腿之間不放幾何。
- 預算：整個角色約 20k 三角形。建議分配：身體剔除後 ≤ 8k、服裝 ≤ 9k、頭髮 ≤ 3k。

## 6. skin 步驟（`skin.py`）

1. 匯入靜止身體，焊接 glTF 在 UV 接縫拆開的頂點，清除自訂法線，再加上 5 根布料骨。
2. 有服裝時：
   - 先依 `_XM_BIND` 轉移權重，這時身體還完整。
   - 再剔除被遮住的身體面：從身體頂點沿法線往外射線，`--reach` 範圍內（預設 0.05 m）打到 `outfit` 面就算被遮住。三個頂點都被遮住的面刪掉，用來省面數、避免穿模。
3. 減面：COLLAPSE、X 軸對稱、三角化。頂點群組 `Head` 反轉後當保護權重（`--protect`，預設 8），所以臉幾乎不減。目標是 `--tris` 減掉服裝的面數。
4. 每個頂點最多 4 個影響骨並正規化，合併成一個網格後匯出。
   `joints.json` 帶 `rest_pose: true`，並把布料骨合併進 `joints`。

## 7. finish 與執行時

- `finish.mjs` 用 UAL 的骨名與區域旋轉重建骨架（手指和 leaf 骨不要），依骨名重新對應 `JOINTS_0`，再 `prune → dedup → textureCompress(webp) → meshopt(high)`。
  - 靜止姿勢模式（`rest_pose: true`）：區域位置 = 父骨世界旋轉⁻¹ ·（關節 − 父關節），區域旋轉照抄 UAL。所以靜止 = 綁定。
  - 擬合模式：見 §8。
- 遊戲以 `?hero=<name>` 載入 `characters/<name>.glb`（名稱限 `[a-z0-9_-]`）。動作仍然來自 `cultivator.glb`。
  - 身體：Head、頸、手和膚色區用貼圖（`surf.w = 2`）。其餘頂點沿用 `bodySurface` 塗成長袍並稍微膨脹。全部在同一個 draw call。
  - 過渡期服裝：在人體模型的骨架上建好程序化漢服，再依每根骨的位移搬到主角身上。Head 的部件改用頭頂當錨點，`spine_03` 的部件（領口、劍鞘）改用頸部。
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

- 臉是程序化貼圖，沒有法線貼圖。眼瞼略重，耳朵受邊緣光影響偏白。主角定案前再調一輪。
- 過渡期漢服是照人體模型的尺寸做的，穿在較高的主角身上略鬆。服裝美術的 `lead_outfit.glb` 完成後就取代它。
- 下一步：在 UAL 片段上檢查主角的腳步滑移（步幅已依腿長縮放）、飛行姿勢、30 位主角同屏的 CPU 成本。監製核可外觀後，把主角改成預設。
