# 素材清冊與管線

> 最後更新：2026-12-03。所有第三方素材都記在這裡；沒有登記的素材不准進 repo。

## 規則

1. **只用免費且可商用的素材**（監製：沒有美術預算）。首選 **CC0**（Poly Haven、ambientCG），不需署名也可修改；CC-BY 可用但必須在本表與遊戲內「製作名單」署名；**不用** CC-BY-NC、CC-BY-SA、「僅限個人使用」或授權不明的素材。
2. 每個素材登記：類型、檔案、作者、授權、來源網址。
3. 原始檔不進 repo，只放處理後的網頁版本（`apps/client/public/assets/`）。
4. 預算（M1）：整包素材 ≤ 30 MB；單一模型 ≤ 300 KB、約 1 萬面以內；地表材質 1K；模型貼圖 512。

## 處理管線（可重現）

- 材質：Poly Haven 1K JPG（diff / nor_gl / arm）→ WebP（品質 82 / 90 / 85）。`arm` = R 環境光遮蔽、G 粗糙度、B 金屬度，對應 three.js 的 `aoMap`、`roughnessMap`、`metalnessMap`。法線貼圖是 OpenGL 方向（+Y）。
- 模型：Poly Haven 1K glTF → `gltf-transform optimize <in>.gltf <out>.glb --texture-compress webp --texture-size 512 --compress meshopt --simplify true --simplify-ratio <約 1 萬面 / 原面數> --simplify-error 0.002`（`@gltf-transform/cli@4`，只在處理時用 npx 執行，不是專案相依）。
- 載入：`GLTFLoader` + `MeshoptDecoder`（three.js 內附 addon）。three 的 addon 會匯入裸 `three`，所以 `apps/client/vite.config.ts` 把 `three` 別名到 `three/webgpu`，避免載入兩份 three.js。
- 修士模型＋動作 `characters/cultivator.glb`：來源是 OpenGameArt 的兩個 Standard 壓縮包（`universal_animation_librarystandard.zip` 內 `Godot/AnimationLibrary_Godot_Standard.glb`，`universal_animation_library_2standard.zip` 內 `Unreal-Godot/UAL2_Standard.glb`）。在 scratchpad 建工具目錄 `npm i @gltf-transform/core@4.5.1 @gltf-transform/extensions@4.5.1 @gltf-transform/functions@4.5.1 meshoptimizer@1.3.0`（不是專案相依），再執行 `node scripts/build-cultivator-glb.mjs <工具目錄> <UAL1 glb> <UAL2 glb> apps/client/public/assets/characters/cultivator.glb`。腳本保留 UAL2 的人體模型與骨架，只留下 `character-skinned-assets.ts` 的 `CLIPS` 用到的動作（先找 UAL2、再找 UAL1），把 UAL1 的 `DEF-*` 骨名改成 UAL2 骨名，刪掉 `root` 位移（根部位移）、手指與 leaf 骨的軌道、以及整段等於靜止姿勢的軌道，再 `resample → prune → dedup → meshopt(high)`。輸出是決定性的（同樣輸入得到同樣位元組）。原本的 `ual1.glb` + `ual2.glb` 共 3.79 MB，衍生檔 294 KB。改 `CLIPS` 時要同步改腳本的清單並重跑。
- 草叢圖集 `textures/meadow_atlas/diff.webp`（1024² RGBA WebP，236 KB）：下載 Poly Haven 模型 `grass_medium_01`、`grass_bermuda_01`、`celandine_01` 的 1K JPG `diff` 與 `alpha`（`https://dl.polyhaven.org/file/ph-assets/Models/jpg/1k/<id>/<id>_{diff,alpha}_1k.jpg`）放進同一個資料夾，執行 `python3 scripts/build-meadow-atlas.py <資料夾> apps/client/public/assets/textures/meadow_atlas/diff.webp`（需要 Pillow、NumPy；只在處理時用）。上半部 4×4 格（256×128）是草叢，下半部 4×2 格（256×256）是花與葉；透明處的 RGB 以周圍顏色外擴，mipmap 不會出黑邊。格子座標與 `grass.ts` 的 `grassCellUV` / `accentCellUV` 對應，改裁切要同步。
- 主角 `characters/lead.glb`：`XIANMI_TOOLS=<scratchpad> node scripts/char-pipeline/run.mjs lead --outfit=<lead_outfit.glb> --cap-edge=<lead_hair_cap_edge.json>`。MakeHuman 資料從 GitHub raw 依 `makehuman.json` 的 commit 與 sha256 下載驗證；Blender 用 `pip install bpy==5.3.0`，都在工具目錄，不是專案相依。細節見 `docs/tech/char-pipeline.md`。
- 二次元主角 `characters/lead-anime.glb`：`XIANMI_TOOLS=<scratchpad> node scripts/char-pipeline/run.mjs lead-anime`。VRoid 素體依 `scripts/char-pipeline/vroid.json` 下載，壓縮包與 VRM 都驗 sha256，建置時再讀 VRM meta 確認 `licenseName` 是 `CC0`；細節見 `docs/tech/char-pipeline.md` §12。
- 天空光照：Poly Haven 1K `.hdr`，用於環境光（IBL），不直接當背景。
- 字體：SIL OFL 1.1 可用（可商用、可修改；改作須附授權全文與原著作權聲明，不得單獨販售字型）。HUD 子集字由 `node scripts/build-hud-font.mjs` 從 `@fontsource/lxgw-wenkai-tc` 的 700 分段產生，輸出到 `apps/client/src/ui/fonts/`（由 Vite 打包，不放 `public/`），授權全文 `OFL.txt` 放在同一目錄；細節見 `docs/tech/ui.md`。

## 候選素材（尚未匯入）

| 來源 | 內容 | 授權 | 取得方式 | 備註 |
|---|---|---|---|---|
| Quaternius Universal Base Characters | 6 個人形角色（可換髮型、膚色），與動作庫同骨架 | CC0 | OpenGameArt 沒有，官網連到外部空間 | 主角底模；目前先用動作庫內附的人體模型 |
| Sketchfab | 大量中式建築、樹木、道具 | 多為 CC-BY（須署名；禁用 NC） | 需要帳號（監製） | 品質不一，須統一風格篩選 |
| Mixamo | 大量動作（含劍術）、自動綁骨 | 可商用、免署名 | 需要 Adobe 帳號（監製） | 可替 AI 生成的角色綁骨 |

## 清冊

| 類型 | 素材 | 檔案（`apps/client/public/assets/`） | 作者 | 授權 | 來源 |
|---|---|---|---|---|---|
| 材質 | Leafy Grass | `textures/leafy_grass/{diff,nor,arm}.webp` | Charlotte Baglioni | CC0 | https://polyhaven.com/a/leafy_grass |
| 材質 | Aerial Grass Rock | `textures/aerial_grass_rock/{diff,nor,arm}.webp` | Rob Tuytel | CC0 | https://polyhaven.com/a/aerial_grass_rock |
| 材質 | Grass Path 2 | `textures/grass_path_2/{diff,nor,arm}.webp` | Rob Tuytel | CC0 | https://polyhaven.com/a/grass_path_2 |
| 材質 | Rocky Terrain 02 | `textures/rocky_terrain_02/{diff,nor,arm}.webp` | Amal Kumar | CC0 | https://polyhaven.com/a/rocky_terrain_02 |
| 材質 | Monastery Stone Floor | `textures/monastery_stone_floor/{diff,nor,arm}.webp` | Amal Kumar | CC0 | https://polyhaven.com/a/monastery_stone_floor |
| 材質 | Marble 01 | `textures/marble_01/{diff,nor,arm}.webp` | Rob Tuytel | CC0 | https://polyhaven.com/a/marble_01 |
| 材質 | Japanese Stone Wall | `textures/japanese_stone_wall/{diff,nor,arm}.webp` | Rico Cilliers, Charlotte Baglioni, Dario Barresi | CC0 | https://polyhaven.com/a/japanese_stone_wall |
| 材質 | Rock Face 03 | `textures/rock_face_03/{diff,nor,arm}.webp` | Dario Barresi, Rico Cilliers | CC0 | https://polyhaven.com/a/rock_face_03 |
| 材質 | Mossy Rock | `textures/mossy_rock/{diff,nor,arm}.webp` | Rob Tuytel | CC0 | https://polyhaven.com/a/mossy_rock |
| 材質 | Grey Roof Tiles 02 | `textures/grey_roof_tiles_02/{diff,nor,arm}.webp` | Rob Tuytel | CC0 | https://polyhaven.com/a/grey_roof_tiles_02 |
| 材質 | Dark Wooden Planks | `textures/dark_wooden_planks/{diff,nor,arm}.webp` | Amal Kumar | CC0 | https://polyhaven.com/a/dark_wooden_planks |
| 草叢圖集來源 | Grass Medium 01（模型附帶的 diffuse＋alpha 貼圖） | `textures/meadow_atlas/diff.webp`（與下兩列合成一張圖集） | Rob Tuytel（攝影）、Rico Cilliers（建模） | CC0 | https://polyhaven.com/a/grass_medium_01 |
| 草叢圖集來源 | Grass Bermuda 01（模型附帶的 diffuse＋alpha 貼圖） | `textures/meadow_atlas/diff.webp` | Rico Cilliers | CC0 | https://polyhaven.com/a/grass_bermuda_01 |
| 草叢圖集來源 | Celandine 01（模型附帶的 diffuse＋alpha 貼圖：花、葉） | `textures/meadow_atlas/diff.webp` | Rob Tuytel（攝影）、Rico Cilliers（建模） | CC0 | https://polyhaven.com/a/celandine_01 |
| 天空光照 | Kloofendal 48d Partly Cloudy (Pure Sky) | `hdri/kloofendal_48d_partly_cloudy_puresky_1k.hdr` | Greg Zaal, Jarod Guest | CC0 | https://polyhaven.com/a/kloofendal_48d_partly_cloudy_puresky |
| 天空光照 | Kloppenheim 06 (Pure Sky) | `hdri/kloppenheim_06_puresky_1k.hdr` | Greg Zaal, Jarod Guest | CC0 | https://polyhaven.com/a/kloppenheim_06_puresky |
| 模型 | Rock Moss Set 01 | `models/rock_moss_set_01.glb` | Kless Gyzen | CC0 | https://polyhaven.com/a/rock_moss_set_01 |
| 模型 | Rock Moss Set 02 | `models/rock_moss_set_02.glb` | Kless Gyzen | CC0 | https://polyhaven.com/a/rock_moss_set_02 |
| 模型 | Rock 07 | `models/rock_07.glb` | Jenelle van Heerden | CC0 | https://polyhaven.com/a/rock_07 |
| 模型 | Rock 09 | `models/rock_09.glb` | Jenelle van Heerden | CC0 | https://polyhaven.com/a/rock_09 |
| 模型 | Stone 01 | `models/stone_01.glb` | Dario Barresi, Rico Cilliers | CC0 | https://polyhaven.com/a/stone_01 |
| 模型 | Rock Face 01 | `models/rock_face_01.glb` | Dario Barresi | CC0 | https://polyhaven.com/a/rock_face_01 |
| 模型 | Shrub 03 | `models/shrub_03.glb` | Rico Cilliers | CC0 | https://polyhaven.com/a/shrub_03 |
| 模型 | Shrub 04 | `models/shrub_04.glb` | Rico Cilliers | CC0 | https://polyhaven.com/a/shrub_04 |
| 模型 | Fern 02 | `models/fern_02.glb` | Rob Tuytel, Rico Cilliers | CC0 | https://polyhaven.com/a/fern_02 |
| 模型 | Wooden Lantern 01 | `models/wooden_lantern_01.glb` | James Ray Cock | CC0 | https://polyhaven.com/a/wooden_lantern_01 |
| 模型 | Stone Fire Pit | `models/stone_fire_pit.glb` | Sebastian Platen | CC0 | https://polyhaven.com/a/stone_fire_pit |
| 模型 | Chinese Tea Table | `models/chinese_tea_table.glb` | Kirill Sannikov | CC0 | https://polyhaven.com/a/chinese_tea_table |
| 模型 | Chinese Stool | `models/chinese_stool.glb` | Kirill Sannikov | CC0 | https://polyhaven.com/a/chinese_stool |
| 模型 | Ceramic Vase 01 | `models/ceramic_vase_01.glb` | James Ray Cock | CC0 | https://polyhaven.com/a/ceramic_vase_01 |
| 模型 | Tree Stump 01 | `models/tree_stump_01.glb` | Rob Tuytel | CC0 | https://polyhaven.com/a/tree_stump_01 |
| 角色模型＋動作（衍生） | Universal Animation Library 1 + 2（Quaternius）衍生檔 | `characters/cultivator.glb`（UAL2 人體模型與骨架 + 修士用到的 20 個動作，UAL1 動作已改名對到 UAL2 骨架；294 KB，由 `scripts/build-cultivator-glb.mjs` 產生） | Quaternius | CC0 | https://opengameart.org/content/universal-animation-library 、 https://opengameart.org/content/universal-animation-library-2 |
| 字體 | LXGW WenKai TC Bold 的 HUD 子集（改名 Xianmi HUD Kai） | `apps/client/src/ui/fonts/xianmi-hud-kai-700.woff2`（授權 `apps/client/src/ui/fonts/OFL.txt`） | The LXGW WenKai Project Authors | SIL OFL 1.1 | https://github.com/lxgw/LxgwWenkaiTC |
| 角色模型 | UAL2 Female Mannequin（Quaternius） | `characters/mannequin_f.glb` | Quaternius | CC0 | https://opengameart.org/content/universal-animation-library-2 |
| 角色模型（衍生） | 主角 `lead`：MakeHuman 身體 + 程式建模的服裝與頭髮，UAL 骨架，LOD0 20,921 / LOD1 9,412 三角形，5 張 1024 WebP | `characters/lead.glb`（約 1.38 MB，由 `scripts/char-pipeline/run.mjs lead` 產生；見 `docs/tech/char-pipeline.md`） | MakeHuman 社群（身體）、本專案（服裝、頭髮、貼圖） | CC0（MakeHuman 資產） | 見下兩列 |
| 角色來源（MakeHuman） | 基礎網格 `3dobjs/base.obj`、形變目標 `targets/**/*.target`（`lead.json` 用到的）、骨架 `rigs/default.mhskel`、權重 `rigs/default_weights.mhw`；連同眼睛共 87 個檔，sha256 釘在 `scripts/char-pipeline/makehuman.json` | `characters/lead.glb`（身體幾何與權重，非獨立檔） | MakeHuman 社群 | CC0（檔頭 "explicitly released as CC0"、repo 的 `LICENSE.ASSETS.md`） | https://raw.githubusercontent.com/makehumancommunity/makehuman/a8bc2d54ff0ac92e78ff71431b1023eda42bf482/makehuman/data/ （commit a8bc2d54ff0ac92e78ff71431b1023eda42bf482） |
| 角色模型（衍生） | 二次元主角 `lead-anime`：VRoid 素體與臉 + 程式建模的漢服、頭髮、銀冠，UAL 骨架＋布料骨與馬尾骨鏈（31 根關節），LOD0 約 19.8k / LOD1 約 8.9k 三角形，5 張 WebP（≤1024，含 512² 臉部 SDF 陰影圖） | `characters/lead-anime.glb`（約 0.68 MB，由 `scripts/char-pipeline/run.mjs lead-anime` 產生；見 `docs/tech/char-pipeline.md` §12） | VRoid Project（身體、臉、眼睛、眉毛貼圖）、本專案（比例、表情、上色、服裝、頭髮） | CC0（VRoid 素體） | 見下一列 |
| 角色來源（VRoid） | `Base_Male.vrm`（VRoid Studio alpha 版樣板模型）；壓縮包 `base_male.zip` sha256 `8a6049236aae93a31392c56cf2606bd2d3a74711c156e34225616f1ab3cc91b8`，VRM sha256 `ab9af434a229283c192546486f9e6eb9cd855bf7d8d45b5037ac211938cb903c`，釘在 `scripts/char-pipeline/vroid.json`。授權證據：VRM meta `licenseName: "CC0"`、`commercialUssageName: "Allow"`、`allowedUserName: "Everyone"`、`author: "VRoidプロジェクト"`；OpenGameArt 頁面標示 License CC0、Author VRoid Project（hecko 上傳），說明這批模型是 VRoid 在 alpha 版明確以 CC0 釋出。只用 Base_Male；同頁的 HairSample_Male 下載評估過但沒有使用 | `characters/lead-anime.glb`（身體幾何、權重、臉與眼睛貼圖，非獨立檔） | VRoid Project（pixiv） | CC0 | https://opengameart.org/content/vroid-studio-cc0-models （檔案 https://opengameart.org/sites/default/files/base_male.zip） |
| 角色來源（MakeHuman） | 眼球代理 `eyes/high-poly/high-poly.mhclo` 與 `.obj`、`eyes/materials/brown_eye.png`（只取虹膜位置，眼睛貼圖本身是程式生成） | `characters/lead.glb`（非獨立檔） | MakeHuman 社群 | CC0 | https://raw.githubusercontent.com/makehumancommunity/makehuman/a8bc2d54ff0ac92e78ff71431b1023eda42bf482/makehuman/data/eyes/ |
| 材質（服裝貼圖來源） | Rough Linen | `characters/lead.glb`（烘進主角服裝貼圖集，非獨立檔） | colormass、Rico Cilliers | CC0 | https://polyhaven.com/a/rough_linen |
| 材質（服裝貼圖來源） | Crepe Satin | `characters/lead.glb`（烘進主角服裝貼圖集，非獨立檔） | colormass、Rico Cilliers | CC0 | https://polyhaven.com/a/crepe_satin |
| 材質（服裝貼圖來源） | Floral Jacquard | `characters/lead.glb`（烘進主角服裝貼圖集，非獨立檔） | colormass、Rico Cilliers | CC0 | https://polyhaven.com/a/floral_jacquard |
| 材質（服裝貼圖來源） | Brown Leather | `characters/lead.glb`（烘進主角服裝貼圖集，非獨立檔） | Rob Tuytel | CC0 | https://polyhaven.com/a/brown_leather |
| 材質（服裝貼圖來源） | Fabric Leather 02 | `characters/lead.glb`（烘進主角服裝貼圖集，非獨立檔） | Rob Tuytel | CC0 | https://polyhaven.com/a/fabric_leather_02 |
| 材質（服裝貼圖來源） | Hessian 380 | `characters/lead.glb`（烘進主角服裝貼圖集，非獨立檔） | colormass、Rico Cilliers | CC0 | https://polyhaven.com/a/hessian_380 |
