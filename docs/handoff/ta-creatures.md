# 交接：所有生物（技術美術 #2）— 主角修士、怪物、戰鬥姿勢、劍光

> 接手者先讀本檔，再讀 `docs/tech/creatures.md`（概念、調參、成本、調台參數、坑）。美術方向見 `docs/art-direction.md`（D-020：寫實光影的東方正面修仙，水墨已取消）。

## 目標

- 怪物（妖邪）：比明亮世界暗、帶邪氣，眼睛與要害發光。小墨妖 → 暗影小妖；石魈 → 長青苔的青灰岩石、發光裂紋（隨 hp 增長）、崩解死亡。雷印符文（雷色 `#7f9bff`）、受擊閃白、溶解死亡。
- 主角修士：寫實比例的仙俠劍客，白／天青長袍金邊、髮冠；劍在背上、戰鬥時入手、御劍時在腳下。
- 戰鬥姿勢由 `CombatAnimState`（`render/combat-anim.ts`）驅動，技能時序取自 `packages/shared/src/combat/skills.ts`。
- 劍光：白色核心、`#7f9bff` 外緣的發光緞帶，可被 bloom，物件池化、依畫質分級。
- 效能：手機上同屏 ~40 隻小妖；每種怪物共用幾何與材質。

## 擁有的檔案

- `apps/client/src/render/enemies.ts`（契約 `createEnemyVisual`、`disposeEnemyAssets`）、`enemy-inkling.ts`、`enemy-golem.ts`
- `apps/client/src/render/characters.ts`（契約 `createCultivator`、`CharacterVisual`、`CharacterAnimState`；新增可選 `disposeCharacterAssets`）
- `render/character-model.ts`、`character-pose.ts`、`character-trail.ts`、`character-rig.ts`、`character-geometry.ts`、`character-material.ts`
- `apps/client/lab/enemies.html`、`apps/client/src/render/lab/enemies-lab.ts`（調台：自帶暫時日光／天光／地面，renderer＋post 用遊戲的 `createRenderer`）
- `docs/tech/creatures.md`、本檔

不可編輯：`render/combat-anim.ts`（總監契約）、技術美術 #1 的世界檔案（renderer、post、scenery、lighting、sky、materials、palette …）、#3 的 `vfx*`。

## 已完成（M1）

- 共用模組：骨架（兩層姿勢、技能階段進度、雷印軌道）、程序幾何、PBR 材質工廠（每物件 `userData` uniform：閃白／溶解／裂紋／發光，不複製材質）、影子＋雷印特效網格。
- 暗影小妖（15 骨）：深紫黑皮、猩紅眼／嘴／核心、脈動血脈；全套動作＋溶解死亡。只在 high 投射真實陰影。
- 石魈（12 骨）：青苔巨石、熔岩裂紋隨 hp 擴散；砸地（舉臂）／橫掃（扭腰）蓄力、暈眩、倒地 2.5 s、崩解死亡。
- 修士（19 骨）：新模型、劍三種位置（背／手／腳下）＋拔劍、收劍、起飛弧線；姿勢由 `character-pose.ts`（三段普攻、驚雷步、天雷引、閃避、受擊、暈眩、倒地、死亡）。
- 劍光：環形緩衝、世界座標、弧線內插、emissive bloom、依 `renderState.tier` 分級。
- 移除所有對技術美術 #1 水墨輔助檔（materials／palette／geometry／textures／random）的依賴，也刪掉舊的 `enemy-material.ts`。
- 驗收：client 型別檢查（我的檔案）通過、`pnpm build` 通過、遊戲 `index.html` 載入無 page error。
- 成本：小妖、石魈無陰影各 2 個 draw call；40 小妖＋1 石魈（medium）實測 83 個 draw call。

## 進行中（M1 後續，總監指示，硬性截止 00:50 UTC）

- [x] 固定鏡頭（D-029：俯角 52°、偏航 0）下的可讀性：調台預設俯角改 52°、`face=` 參數可整排轉向；修士頭部放大 1.12 倍、髮髻與金冠加大、天青肩甲＋金邊、天青領披＋金領環、劍身加寬、拔劍時劍身微光；小妖背刺與角尖發紅光（從背後／上方也看得到要害）。
- [x] 小妖 LOD：5.3 k → 3.4 k 三角形（`limb` 新增 `cap` 參數，小零件降分段）。調台 `measure=1` 會印出每種生物的三角形數。
- [x] 石魈四肢改成較大塊的合併岩體：每段肢體一個 `boulderMass`（拉長、錐收、中段鼓起、雜訊凹凸，段間重疊），肩石＋指節石；苔蘚只留在朝上的面。石魈 3114 三角形。
- [x] 遊戲內截圖確認（`index.html?backend=webgl2`，預設距離）：修士拔劍的淡藍劍身、金冠、天青肩領、背後劍鞘可辨；石魈的大塊肢體、苔蘚與熔岩臉／核心可辨；小妖的猩紅發光點可辨。
- [x] 量測（`measure=1`）：小妖 3404、石魈 3114、修士 8902 三角形；40 小妖＋1 石魈（medium，有陰影）83 個 draw call、約 14.4 萬三角形。`pnpm build` 通過，我的檔案型別檢查無錯誤。

## 進行中：修士改用 Quaternius 蒙皮模型＋動作庫（2026-12-03，總監指示）

目標：`createCultivator()` 契約不變，改用 Quaternius UAL 的人體模型＋動作（AnimationMixer，D-046），由 CombatAnimState 驅動；穿上原本的袍子、領、肩、髮冠、劍；非同步載入，載入前／失敗時用程序化修士。

- [x] 檔案拆分：`characters.ts`（契約＋包裝：先放程序化、載入後換成蒙皮版）、`character-procedural.ts`（原程序化修士）、`character-skinned-assets.ts`（載入 GLB、反量化、重建幾何、加骨、整理動作）、`character-skinned-dress.ts`（衣飾幾何）、`character-skinned.ts`（每個實例：SkeletonUtils.clone、mixer、狀態機、劍、劍光）。
- [x] 一個 SkinnedMesh＝一個 draw call：人體＋所有衣飾＋劍都合併進同一份幾何；劍是額外的 `sword` 骨（每幀設定矩陣：背上／右手／腳下），另加 `robe_f`、`robe_b`、`hair` 三根程序化擺動骨。
- [x] 手指三角形全部丟掉（原模型 13.7 k 面中 9.5 k 是手指），換成拳頭橢球；動作也丟掉手指與末端骨的軌道、以及等於靜止姿勢的常數軌道。
- [x] 技能時間對齊：每個技能是「動作時間 → 動畫時間」的分段線性對應，命中幀（手速峰值，離線量測）對到 `activeFromTick`；卡肉時 actionTime 凍結、dt＝0，動畫一起停。
- [x] 調台：`mode=poses`（18 個固定姿勢）、`mode=grip`（握劍方向比較）、`drawn=1`、預設鏡頭改成遊戲的俯角 40°、FOV 38°；`measure=1` 等蒙皮模型載入後才量。
- [x] 只出貨一個衍生檔 `characters/cultivator.glb`（294 KB，原 `ual1.glb`＋`ual2.glb` 3.79 MB 已刪）：`scripts/build-cultivator-glb.mjs` 離線把 UAL1 動作改名到 UAL2 骨架、只留 20 個用到的動作、去掉根部位移／手指／常數軌道、meshopt 壓縮；指令與來源見 `docs/assets.md`。執行期不再改名。原檔的人體網格掛在 Armature 底下，`buildTemplate` 會把它拔掉（否則多兩個 draw call）。
- [x] 翻滾時裙襬翻成圓錐（審查意見 1）：加 `skirt_l`／`skirt_r` 兩根代理骨（跟大腿轉動，但有角度上限、會依骨盆朝向收窄），下襬權重全部放在代理骨與 `robe_f`／`robe_b` 上。
- [x] 步伐：Idle／Walk／Jog 依實際速度（`speed01 × 6 m/s`）混合，播放速率＝實際速度 ÷ 動作原生速度（Walk 0.97、Jog 5.9 m/s，限制 0.5–1.5 倍）；御劍用合成的 `Fly` 動作（上半身 NinjaJump_Idle、下半身 Sword_Idle）。
- [x] 效能：調台 `mode=crowd&n=30&measure=1`：30 個修士更新 1.47 ms／幀（每個 0.049 ms，無頭 Chromium、CPU 被其他截圖分走）；每個修士 3.3–3.6 個 draw call（本體、地面影子＋符文、出招時劍光），9298 三角形。
- [x] 遊戲內確認蒙皮修士會載入並取代程序化版本（`screenshots/ta2-game-idle*.png`）。
- [ ] 遊戲內每招截圖（腳本 scratchpad `ingame-moves.mjs`，用 Playwright clock 逐幀推進；要用關掉 HMR 的開發伺服器，否則別人改檔會讓頁面重載）。
- [ ] `creatures.md` §5 改寫成蒙皮修士的概念。

## 進行中：AI 角色的綁骨管線（D-047，總監指示）

輸入：沒有骨架的 GLB（單一網格、PBR 貼圖、大致 A-pose、比例與朝向不定）。輸出：綁在 UAL 骨架上的遊戲用 SkinnedMesh GLB，沿用現有動作、劍骨與技能時序。腳本放 `scripts/char-pipeline/`（bpy 用 Python、gltf-transform 用 Node），文件 `docs/tech/char-pipeline.md`。先用替身（UAL 人體模型改姿勢與比例、加長袍，輸出成無骨架網格）開發。

## 下一步（建議）

1. 在真實遊戲鏡頭下目視調整姿勢數值（`character-pose.ts` 的 MOTIONS 仍是第一版）；可考慮加手肘彎曲讓揮劍更自然。
2. 若低階手機仍吃緊：小妖距離 LOD（遠處用端蓋 1 環、無爪的第二組幾何），見 creatures.md §9。
3. 修士臉部細節（目前只有眉）與外袍分層；袍子正面中線在近距離有一條偏暗的接縫，遠距離看不出來。
4. 石魈可選：用 `public/assets/textures` 的 CC0 岩石貼圖做三平面細節（目前全程序化，已足夠）。
5. 技術美術 #1 的世界燈光穩定後，調台可改用遊戲的燈光與天空（`?world=1` 之類），刪掉調台自帶的燈光。

## 注意事項（坑）

- `skinIndex` 必須是 `Uint32Array`：WebGL2 後端只對 32 位元整數陣列用 `vertexAttribIPointer`，Uint16 會被當 float 綁到 `uvec4` 輸入。
- `userData(key, 'vec4')` 讀的是「正在畫的物件」的 `userData[key]`；物件第一次被畫之前一定要先設好，否則 uniform 值為 undefined。
- SkinnedMesh 要手動給 `boundingSphere`，否則第一次剔除時會用 CPU 蒙皮整個網格來算。
- TSL `pow(x, 2)` 在 x < 0 時於 GLSL 為 NaN，會讓 bloom 把整個畫面洗白；平方用 `x.mul(x)`。
- 截圖一律 `?backend=webgl2`；平行截圖太多時畫面可能還沒渲染（整片淡藍背景），一次兩張、`--wait` ≥ 5 s。開發伺服器 `cd apps/client && npx vite --port 5203 --strictPort --bypass-lock`（背景）。
