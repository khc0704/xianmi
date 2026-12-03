# 戰鬥特效（VFX）

> 負責：技術美術 #3。交接檔：`docs/handoff/ta-vfx.md`。美術方向：`docs/art-direction.md`（D-020，寫實光影的東方正面修仙；特效採 Path of Exile / Lost Ark 語言）。
> 程式碼裡只留最少註解；概念、調參與成本都寫在這份文件。

## 1. 概覽與檔案

`createVfx(scene, quality)` 消費模擬層的 `CombatEvent`，產生所有戰鬥特效。劍光拖尾**不在這裡**（技術美術 #2，角色內）。

| 檔案 | 內容 |
|---|---|
| `render/vfx.ts` | 契約：`createVfx`、`Vfx`、`VfxContext`（另有選用的 `stats()`） |
| `render/vfx-system.ts` | `VfxSystem`：事件分派、延遲觸發、跟隨實體、驚雷步軌跡、打斷推斷、預算 |
| `render/vfx-recipes.ts` | `Recipes`：每種效果由哪些基本元件組成（命中、落雷、法陣、死亡煙……） |
| `render/vfx-pool.ts` | `InstancePool`（環形實例池）、特效時鐘、billboard 相機基底 |
| `render/vfx-sprites.ts` | 粒子層兩種材質：**物質**（煙、碎石、殘影）與**發光**（火花、光屑、閃光、環、雷印、碎晶） |
| `render/vfx-strokes.ts` | 線段層：閃電、裂紋、焦痕、光痕（緞帶） |
| `render/vfx-ground.ts` | 地面貼花層：爆痕、衝擊環、掃擊、突刺、邪氣漩渦、地面光、焦痕、法陣 |
| `render/vfx-telegraph.ts` | 朱紅預警（圓 / 扇形 / 矩形，精確 SDF） |
| `render/vfx-style.ts` | 元素光色表、物質色、共用材質工廠 `createVfxMaterial` 與 `setOverAdd` |
| `lab/vfx.html` + `render/lab/vfx-lab.ts` | 實驗台（§9） |

## 2. 契約

```ts
interface Vfx {
  onEvents(events, ctx): void; // 每個模擬 tick 呼叫一次
  update(dt, ctx): void;       // 每幀；dt 已乘上卡肉（hitstop）縮放
  dispose(): void;
  stats?(): VfxStats;          // 選用：除錯 HUD 用的即時數量
}
```

- `ctx.positionOf(id)` 回傳**視覺**位置（y = 高度）；事件的 x / z 在地面。
- 新增的只有選用的 `stats()`（`sprites / strokes / decals / telegraphs / capacity / drawLayers`），不影響既有呼叫端。
- `facing` 慣例：方向 = (sin facing, cos facing)，facing 0 = +Z（與 `packages/shared/src/combat/geometry.ts` 相同）。

## 3. 事件 → 效果

| 事件 | 效果 |
|---|---|
| `hit` | 依重量（light < medium < heavy < burst）放大：白熱閃光、沿 dirX/dirZ 的方向光芒、billboard 衝擊環、火花、碎晶、光屑；heavy 以上加地面衝擊環＋焦痕。雷屬性 medium 以上加小電弧；土屬性加碎石與塵土。暴擊整體放大 1.2 倍、閃光更亮。敵方無屬性攻擊用邪氣紫光（`MIASMA_LIGHT`）。天雷引命中目標再補一道落雷。 |
| `skillStart` `thunder.dashSlash` | 起步爆痕＋閃光＋火花；位移期間每幀取樣施法者位置：每 ≥ 0.3 m 一段光痕＋兩段閃電＋地面焦痕線，每 1.25 m 一個殘影；結束時火花爆散。 |
| `skillStart` `thunder.heavenCall` | 蓄力：法陣（旋轉符文環＋六芒）、聚攏火花、施法者身上光。生效 tick（`activeFromTick`）時：中央大落雷＋環狀 4 道落雷（依密度）、爆痕、衝擊環、地面光、閃光、火花、塵土。 |
| `skillStart` 其他技能 | 依技能資料第一個 hitbox 的 `fromTick` 延遲觸發：扇形 → 地面掃擊（玩家劍招很淡；敵方較重＋塵土），矩形 → 突刺線，圓形 → 爆痕＋衝擊環（土 / 重擊加碎石、裂紋、閃光）。**不認得的技能 id** 也能用，元素與重量取自技能資料。`move.dodge` 留一個淡殘影。 |
| `thunderMark` | 只做**疊層瞬間的彈出閃光**（頭頂環＋閃電符＋層數點，0.45 s，跟隨目標）＋小火花；層數 0 不顯示。**常駐的繞行雷印歸技術美術 #2（角色內，`character-rig.ts`）**，特效層不畫常駐雷印。 |
| `thunderBurst` | 落雷＋地面放射裂紋網（發光後冷卻成焦痕）＋身上電弧＋爆痕＋環＋閃光＋火花。 |
| `stun` | 頭頂 4 顆繞行電火花＋2 顆光屑，跟隨目標，持續 `duration`。 |
| `poiseBreak` | 石屑飛濺、塵土、土色衝擊環、焦痕、閃光、光屑。 |
| `telegraph` | 朱紅地面預警，精確形狀，填色隨時間成長，到期閃一下後消失（§6）。 |
| `death` | 暗色邪煙柱帶餘燼（橘紅光點），0.55 s 後金色淨化光屑＋淨化環＋柔光，留焦痕。 |
| `evade` | 淡藍白殘影＋兩道閃避光痕。 |
| `spawn` | 地面邪氣漩渦（暗紫螺旋＋紫色光緣）＋上升邪氣絲＋向內聚攏的光屑。 |

## 4. 架構

### 圖層與 draw call

五個圖層，各是一個 `InstancedBufferGeometry` 的 `Mesh`，**每層一次 draw call**，特效總共最多 5 次：

| 圖層 | renderOrder | 每實例 float 數 | 內容 |
|---|---|---|---|
| 地面貼花 `DecalLayer` | 20 | 16 | 爆痕、環、掃擊、突刺、漩渦、地面光、焦痕、法陣 |
| 預警 `TelegraphLayer` | 21 | 12 | 圓 / 扇形 / 矩形 |
| 物質粒子 `SpriteLayer` | 30 | 28 | 煙、碎石、殘影 |
| 線段 `StrokeLayer` | 31 | 24 | 閃電、裂紋、焦痕線、光痕 |
| 發光粒子 `SpriteLayer` | 32 | 28 | 火花、光屑、閃光、環、雷印、碎晶 |

- 所有 Mesh 放在原點、`frustumCulled = false`，`positionNode` 直接算世界座標；不投影、不寫深度、`fog = false`、雙面（地面四邊形的捲繞朝下，單面會被背面剔除）。
- 某層全部過期時把 Mesh 設成不可見，所以安靜時不花 draw call。
- 不用 compute：所有運動都在頂點著色器裡解析計算（見下），WebGPU / WebGL2 同一份 TSL。

### 實例池（`vfx-pool.ts`）

- 每層一個 `InstancedInterleavedBuffer`（Float32Array），以 `instancedDynamicBufferAttribute` 拆成數個 vec4。
- `alloc(now, life)`：環形游標往前掃最多 24 格找已過期的格子，找不到就覆蓋最舊的。**事件處理中不配置任何物件**：每層有一個可重用的 `spec`，recipe 填好後 `emit`。
- 每格第 4 個 float 是出生時間；初始為 -1e6（已過期）。
- `flush`：只上傳本幀寫過的範圍（`buffer.updateRanges` 裡預先配置好的一個 range 物件），所以一般只傳幾百 bytes。上次的範圍若還沒被渲染器上傳（該層當幀隱藏，或兩次渲染之間 `update` 了多次，例如實驗台的檢查模式），會與這次的範圍合併，不會遺失。
- 跟隨實體（雷印、暈眩火花）用固定 96 格的 attachment 表，每幀把該格的原點改成實體位置（同樣只上傳該格）。

### 特效時鐘與解析運動

- 自己的時鐘 uniform，每幀以 `update(dt)` 推進（dt 已含卡肉），所以卡肉時特效一起停格。
- 粒子：彈道＋阻力＋重力的封閉解 `p = o + v·(1 − e^(−k·t))/k − ½·g·t²`，落地夾在 y = 0.04；另有繞行模式（暈眩）。拉伸沿螢幕空間速度方向（`1 + min(k·speed, 4)`）。
- 時間到了 `alive = 0`，頂點縮成一點，不產生片段。

## 5. 混合、發光與 bloom（依賴說明）

### 一次 draw call 同時有暗色物質與發光

`createVfxMaterial` 用 premultiplied「覆蓋＋加法」混合：`src·1 + dst·(1 − srcAlpha)`。著色器輸出

```
rgb = 物質色 · alpha + 發光
a   = alpha
```

- `alpha` 控制「蓋住背景的程度」（暗煙、焦痕、預警填色），`發光` 純加法。同一個 draw call 可以同時有暗煙與 HDR 光。
- `setOverAdd(material, matter, alpha, emission)` 是唯一出口：alpha 夾在 0..1、發光乘 `EMISSION_GAIN`（0.55）並夾在 ≥ 0。

### bloom（技術美術 #1 的 `post.ts`）

- bloom **只吃 MRT 的 `emissive` 附件**（threshold 0.05、strength 1.15、radius 0.55），`emissive` 附件的混合是 `MaterialBlending`，也就是跟各材質自己的混合一樣。
- 我們透過 `applyGlowMRT(material, glow, alpha)` 把**同一份發光**寫進 `emissive`（a = alpha）。因為混合相同，暗煙會蓋掉後方的 bloom，發光則疊加。
- `MeshBasicNodeMaterial` 沒有 `EmissiveColor`，不呼叫 `applyGlowMRT` 就完全不會 bloom。若 #1 改了 MRT 名稱或 `applyGlowMRT` 的簽名，這裡要跟著改。
- low 畫質沒有後處理：發光照樣加到畫面，只是沒有泛光。

### 亮度分級（在明亮草地上保住元素色）

明亮的地面上，加法的藍光會被綠色背景沖成白／青。經驗規則（數值為乘上 `EMISSION_GAIN` 之前）：

- **外光（元素色）是主體**：約 0.6–1.4。
- **白熱核心只在最內側**：約 0.3–1.8，且用 `pow(mask, 3)` 或很窄的 smoothstep 限制寬度。地面貼花的核心色是 `mix(glow, white, 0.5)`，不是純白。
- **暗色襯底**：閃電、法陣、衝擊環底下用 alpha 0.35–0.6 的深色元素色（`glow × 0.12`）先壓暗背景，再加發光，顏色才會飽和。
- 閃電外光用 `mix(glow, glow², 0.5)`（更飽和的元素色）。
- 煙：物質色很暗（`#24192f`），只有稀疏的雜訊點發餘燼光；整團發光會變成「紫色果凍」。

### 色表（`vfx-style.ts`）

| 名稱 | 外光 | 核心 |
|---|---|---|
| 無屬性（劍） | `#ffd08a` | `#fff8ea` |
| 雷 | `#7f9bff` | `#eef2ff` |
| 火 / 水 / 風 / 木 / 土 | `#ff6a1f` / `#4fd1ff` / `#9fe6c8` / `#62c95a` / `#d9a04a` | 各自淡色 |
| 邪氣 `MIASMA_LIGHT` | `#a35cff` | `#f0dcff` |
| 餘燼 `EMBER_LIGHT` | `#ff9a3c` | `#ffe2a8` |
| 淨化 `PURIFY_LIGHT` | `#ffe9a8` | `#fffdf2` |
| 殘影 `GHOST_LIGHT` | `#9fb4ff` | `#f4f7ff` |
| 預警 | `#ff3b2f` | `#ffd9c4`（外緣最亮 6 cm） |

## 6. 預警（`vfx-telegraph.ts`）

- 形狀直接用 `GroundShape`（與伺服器判定同一份資料）：圓、扇形（iq 的 `sdPie`）、矩形（`sdBox`）。`inside = clamp(0.5 − d / fwidth(d))`，所以**邊界剛好在 d = 0**。扇形角度 ≥ 2π 當成圓。
- 外緣 0.2 m 實色帶＋最外 6 cm 熱核心；全區有淡淡底色（看得出完整範圍）；**填色由內往外（矩形由後往前）隨 `elapsed / duration` 成長**，成長前緣有一條亮線。
- 到期（`duration`）時全區閃一下（0.09 s）再淡出（0.16 s）。同一施法者的新預警取代舊的；施法者被打斷時以 0.16 s 淡出（§7）。
- 每個預警一格，容量 32。

## 7. 打斷推斷

模擬層沒有「施法被打斷」事件。`applyCrowdControl`（`packages/shared/src/combat/hits.ts`）會清掉 telegraph，所以客戶端用同樣條件推斷：目標是施法者的 `hit`（`knockback > 0`）、`stun`、`poiseBreak`、`death` → 取消該施法者的預警、尚未觸發的延遲效果與驚雷步軌跡。同一施法者新的 `skillStart` 也會取代尚未觸發的延遲效果。**建議**：之後若模擬層加一個明確的 `castInterrupted` 事件，這段推斷可以刪掉。

## 8. 預算與畫質

- 場景落花約佔 `particleBudget` 的 30 %，特效最多用 70 %：`budget = max(120, round(particleBudget × 0.7))`。
- 容量：物質 25 %、發光 45 %、線段 30 %（下限 32 / 48 / 48）；貼花 24 / 48 / 96（low / medium / high）；預警 32。
- `density = clamp(budget / 560, 0.3, 1.6)`；每個 recipe 的數量 = `round(base × density × room)`，`room = clamp(剩餘容量 × 2, 0.2, 1)`，滿載時自動縮量而不是硬塞。

| 畫質 | particleBudget | 特效容量（粒子＋線段） | density |
|---|---|---|---|
| low | 200 | 146 | 0.3 |
| medium | 800 | 560 | 1.0 |
| high | 3000 | 2100 | 1.6 |

## 9. 實驗台

`/lab/vfx.html?backend=webgl2`（只在開發伺服器，不進遊戲 build）。用 `createRenderer`（真正的後處理與 bloom）＋ `buildScenery`（真正的草地世界），失敗時退回自帶的太陽＋天空＋平面草地。

| 參數 | 說明 |
|---|---|
| `fx=<名稱>` | 效果腳本：`basic`、`basic3`、`hit-light`、`hit-medium`、`hit-heavy`、`hit-burst`、`hit-crit`、`hit-enemy`、`hit-earth`、`hits`、`dash`、`heaven`、`mark`、`burst`、`stun`、`poise`、`tg-circle`、`tg-arc`、`tg-rect`、`death`、`evade`、`spawn`、`golem-burst`（三連斬引爆石魈雷印＋破防＋暈眩）、`golem-heaven`（天雷引引爆，同上）、`all`（預設，全部依序）、`stress`（混戰） |
| `t=<秒>` | **定格**：以固定 1/60 s 步長跑到腳本時間 t 後停住，結果可重現（截圖用）。定格後在 console 印出 `[vfx-lab] … draws=…` |
| `loop=0` | 不重播 |
| `vfx=0` | 不建立特效（量 draw call 基準） |
| `scene=plain` | 自帶的平面草地場景 |
| `at=x,z` | 實驗台中心（預設 0,0，遊戲出生點的石廣場） |
| `dist`、`pitch`、`fov` | 相機（預設 15.5 m、40°、38°，與遊戲 1280×720 戰鬥鏡頭相同；特寫用 `dist=10`） |
| `hud=0` | 隱藏 HUD |
| `quality=low\|medium\|high` | 畫質（`detectQuality` 的覆寫） |

按鍵：←/→ 換效果、Space 重播、L 切換重播、F 定格、H 隱藏 HUD。腳本以 30 Hz tick 送事件、事件內容依技能資料（`getSkill`、`placeShape` + `toGroundShape`）產生，所以時序與形狀跟模擬層一致。

截圖範例：

```bash
node scripts/screenshot.mjs "http://localhost:5173/lab/vfx.html?backend=webgl2&fx=heaven&t=0.5&dist=10" screenshots/heaven.png
```

### 亮度檢查（`check=1`）

`/lab/vfx.html?backend=webgl2&check=1[&fx=a,b]` 不開互動，逐一跑效果腳本（預設：除 `all`、`stress` 以外全部），每 `checkDt`（預設 1/30 s）取樣一次：同一幀先隱藏 `vfx-*` 各層渲染一次當基準，再顯示特效渲染一次，兩張都經完整後處理（bloom、ACES、調色），以 `renderer.readRenderTargetPixelsAsync` 讀回 128×72。

- `white`：特效讓多少比例的畫面**新變成**近白（亮度 ≥ 242）。上限 `maxWhite`（預設 0.06 = 6 %）。
- `lift`：整個畫面平均亮度被特效抬高多少（0–255）。上限 `maxLift`（預設 28）。
- console 每個效果印一行 `[vfx-check] ok|FAIL fx=… white=…%@t lift=…@t (scene mean …)`，最後 `[vfx-check] done N/M ok`。

用途：新效果或調亮度後跑一次，確認沒有效果會把大片畫面推成白。實驗台的角色是佔位幾何體，**不含**角色材質、雷印（`RuneOrbit`）與角色發光；那些要在遊戲裡驗（見 §11）。

不要在頁面裡用 `drawImage(canvas)` 讀 WebGPURenderer（WebGL2 後端）的畫布：常拿到上一幀或舊的內容。讀回請渲染進 `RenderTarget`（`RenderPipeline` 會畫進目前的 render target）。

## 10. 成本

- 特效 draw call：**最多 5**（每層一次，空的層隱藏）。不投影、不進陰影 pass。
- 混戰實測（`fx=stress`，9 小妖＋2 石魈，medium，WebGL2 軟體算繪）：特效層 5/5 全開，粒子 100–180、線段 8–40、貼花 4–12、預警 3–4；整幀 draw call 約 100–135，主要來自世界場景；關掉特效（`vfx=0`）同一幀少 5 次。
- 每幀 CPU：只推進時鐘、跟隨實體與軌跡取樣、上傳寫過的範圍；沒有逐粒子 CPU 迴圈。
- GPU：填充率主要在大範圍貼花（天雷引爆痕半徑 5.5 m）與閃光 billboard；low 畫質數量 × 0.3。

## 11. 坑

- **著色器裡的 NaN 會讓整個畫面變白**（bloom 會把 NaN／Inf 擴散到全螢幕）。已踩過：`pow(負數, y)`（GLSL / WGSL 都未定義；平方用 `x·x`）、`smoothstep(a, a, x)`（兩個邊界相等會除以 0）、`sin(π)` 微小負值再 `pow`。寫新形狀時要特別注意，`select` 也擋不住另一分支的 NaN。
- **整片白不一定是特效**：任何材質、任何 uniform 的 NaN／Inf／極大值進了 bloom 都會這樣。特徵是 bloom 低解析 mip 的方格（1280 寬時約 16 px 一格）、圓角白塊。二分法：遊戲 `?backend=webgl2`，Playwright 以假的 `requestAnimationFrame` 時間停在出事那幀，逐一把場景頂層物件的 `visible` 鎖成 false（`Object.defineProperty`，因為池每幀會改回來）再截圖比較方格分數。2026-12 的「戰鬥中整片白」就是這樣找到是石魈的雷印（`RuneOrbit` 彈簧在幀時間 ≥ 1/15 s 時發散），不是特效。
- 以幀時間 dt 積分的彈簧（顯式／半隱式 Euler）在低幀率會發散：`k` 大時一定要分步（每步 ≤ 1/60 s）或用封閉解。遊戲的幀 dt 最大 0.25 s（`SimClock.maxFrameDt`）。
- 地面四邊形捲繞朝下，材質一定要雙面。
- r187 的 WebGPURenderer 在有色調映射時先畫進 HalfFloat 目標，加法 HDR 會正確累加。
- 雲端容器的無頭 Chromium 只能跑 WebGL2；WebGPU 路徑只在真機驗證（程式碼是同一份 TSL）。
