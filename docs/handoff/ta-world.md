# 交接：水墨渲染、場景、佔位角色（技術美術 #1，M0）

> 最後更新：M0 交付（待審查）。接手者請先讀本檔，再讀 `docs/tech/ink-rendering.md`（技術與調參說明）。

## 目標

把 M0 的灰盒場景變成「一眼看去是活的水墨山水畫」，而不是「套了濾鏡的 3D 遊戲」。
依 `docs/art-direction.md`：紙為地、墨為形；墨分五色（焦/濃/重/淡/清）；遠山淡入紙中（留白）；色彩只作點綴（朱砂、藤黃、石青、花青、石綠、赭石）。

## 擁有的檔案

`apps/client/src/render/` 之下：

| 檔案 | 內容 |
|---|---|
| `renderer.ts` | `createRenderer`（契約）＋後處理開關 |
| `ink-post.ts` | `RenderPipeline` 水墨後處理（描邊、暈染、宣紙、暗角） |
| `materials.ts` | `createInkMaterial` 與共用 TSL 墨色函式（其他技術美術會引用） |
| `palette.ts` | 墨五色與顏料色（其他技術美術會引用） |
| `tsl-utils.ts` | `hash12` / `hash11`（其他技術美術會引用） |
| `context.ts` | 共用 uniform（太陽方向、風、焦點、紙色）與 `renderState` |
| `textures.ts` | 程序化貼圖：墨階、雜訊、宣紙 |
| `random.ts` | CPU 端亂數與雜訊 |
| `geometry.ts` | `paint` / `place` / `mergeGeometries` / `tube` 等幾何工具 |
| `layout.ts` | 場景佈局（崖緣、溪流、湖）的唯一來源 |
| `terrain.ts` | 地面、懸崖、遠山 |
| `flora.ts` | 松、竹、梅、石、草（instancing） |
| `atmosphere.ts` | 霧、雲霧片、落花 |
| `scenery.ts` | `buildScenery`（契約） |
| `characters.ts` | `createCultivator`（契約）＋御劍動畫 |
| `debug/lookdev.html`、`debug/lookdev.ts` | 調光台（不進正式建置） |

另有文件：`docs/tech/ink-rendering.md`（技術、共用 API、調參）、本交接檔。

**不可編輯**：`render/enemies.ts`、`render/enemy-*.ts`（技術美術 #2）、`render/vfx.ts`、`render/vfx-*.ts`（技術美術 #3）、`render/combat-anim.ts`（總監的契約）。

## 已完成

- 後處理鏈（WebGL2 已驗證；全 TSL，WebGPU 路徑理論上相同）：MRT 法線＋描邊權重、深度/法線描邊（筆壓粗細、飛白、遠景淡出）、墨暈、邊緣積墨、宣紙紋理、暗角淡入紙。
- 材質工廠 `createInkMaterial`：光照量化成墨五色、濕邊、筆觸雜訊、顏料點綴、淡入紙。低畫質（無後處理）單靠材質仍有水墨感。
- 場景：仙山之巔平台（半徑 25 m 內淨空）、溪流＋石步、西南湖、懸崖、四周雲海中的遠山層次、松/竹/梅/石/草、雲霧、落花（遵守 `particleBudget`）。
- 佔位修士：長袍、大袖、髮髻、背劍；呼吸、行走前傾、袍擺擺動；御劍起飛/降落動畫。
- Draw calls：約 19（角色 6）。

## 進行中

- 無。M0 交付完成，等總監審查。

## 本輪檢查點（M0 收尾）

- 飛行姿勢：左袖收到腰後、右手劍指在胸前（`characters.ts` 的 `sleeveL` / `sleeveR` 飛行角度）。
- 依新團隊規則移除說明性註解；技術與調參移到 `docs/tech/ink-rendering.md`（取代原計畫的 `render/README.md`）。
- 為了讓命名自我說明，改名：`renderState.mrt` → `renderState.writeOutlineBuffer`，`sunDirection` → `towardSun`（皆只在 render/ 內部使用）。
- 調光台：`scenery=0` 改為紙色背景；第 10 幀印出 `drawCalls` / `triangles`。
- 實測 draw calls 19（各畫質），三角形 202k / 167k / 142k（high / medium / low）。
- `pnpm typecheck`、`pnpm build` 通過。正式遊戲網址（預設、`&quality=low`、`--mobile`、飛行）已重拍，主控台無錯誤；HUD 顯示 25 draws（本模組 19 ＋ 怪物佔位 6）。

## 下一步

1. 等總監審查意見。
2. M1：修士戰鬥姿勢（`CombatAnimState`，`render/combat-anim.ts`）與劍光拖尾，皆在 `characters.ts`。
3. 可選：起飛中段劍的辨識度（目前飛越頭頂時偏小）、落花再明顯一點。

## 注意事項（坑）

- **`createRenderer` 必須在 `buildScenery` / `createCultivator` 之前呼叫**：它設定 `renderState.mrt`，材質據此決定要不要寫 MRT 法線。無後處理時設 `mrtNode` 會弄壞內部 sRGB 目標。
- 透明物件（雲霧、影子）的 `normal` 附件寫 alpha 0，且場景 MRT 的 `normal` 用 `MaterialBlending`；否則四邊形邊緣會被描邊。
- 只能從 `three/webgpu`、`three/tsl` 匯入；`three/addons` 的 BufferGeometryUtils 會引入裸 `three`，故 `geometry.ts` 自寫 `mergeGeometries`。
- `positionNode` 在 instancing 之後執行（已套用 instance 矩陣）。
- 遊戲鏡頭俯角 50°，畫面頂端在水平線下 30°：遠山放在平台之下（雲海中），只有走到北緣或飛行時才看得到。
- 開發伺服器：另一位工程師也在跑 Vite，需 `npx vite --port 5201 --strictPort --bypass-lock`。
- SwiftShader 很慢，無法在截圖中走遠；用 `debug/lookdev.html?backend=webgl2&cam=game&at=x,z` 取景。
- 截圖一律 `?backend=webgl2`（無頭 Chromium 無 WebGPU）。
- 場景沒有任何燈光：`MeshStandardMaterial` 等受光材質會全黑（目前怪物佔位即是）。其他模組請用 `createInkMaterial` 或自訂 NodeMaterial（見 `docs/tech/ink-rendering.md` §3）。
