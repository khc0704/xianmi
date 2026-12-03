# 生物渲染：主角修士、怪物、戰鬥姿勢、劍光

> 負責：技術美術 #2。交接檔：`docs/handoff/ta-creatures.md`。美術方向：`docs/art-direction.md`（D-020，寫實光影的東方正面修仙）。
> 怪物卡通外觀（D-057：角色二次元、場景寫實；怪物是「妖邪」）：技術美術 #7，交接檔 `docs/handoff/ta-creatures-toon.md`，見 §4「怪物卡通材質」、§6、§7、§9。
> 光照模型、描邊、ACES 補償本身是技術美術 #5 的 `toon-material.ts`，概念在 `docs/tech/toon.md`。
> 程式碼裡只留最少註解；概念、調參與成本都寫在這份文件。

## 1. 概覽與檔案

| 檔案 | 內容 |
|---|---|
| `render/characters.ts` | 契約：`CharacterAnimState`、`CharacterVisual`、`createCultivator()`；修士的動畫控制（姿勢 → 骨架、拔劍／背劍／御劍、劍光） |
| `render/character-model.ts` | 修士模型（骨架定義、身體、劍、劍鞘、材質） |
| `render/character-pose.ts` | 修士姿勢通道、各技能關鍵姿勢、受擊／暈眩／倒地／死亡（原為技術美術 #1 所寫） |
| `render/character-trail.ts` | 劍光緞帶（物件池、依畫質分級） |
| `render/character-rig.ts` | 所有生物共用：SkinnedMesh 骨架、姿勢分層、技能階段進度、雷印軌道 |
| `render/character-geometry.ts` | 程序幾何零件、每頂點 PBR 資料、骨骼權重、合併 |
| `render/character-material.ts` | PBR 材質工廠（程序化修士）、每物件資料 key、溶解 `creatureDissolve`、表面輸入 `surfaceInput`（PBR 與卡通共用）、程序雜訊貼圖、影子＋雷印特效網格 |
| `render/toon-creature.ts` | 怪物卡通材質（本體、描邊）、外觀節點 `lookNodes` / `mixLook`、描邊外殼與描邊預算（技術美術 #7） |
| `render/enemies.ts` | 契約：`createEnemyVisual(kind)`、`disposeEnemyAssets()` |
| `render/enemy-inkling.ts` | 小墨妖 → 暗影小妖（卡通） |
| `render/enemy-golem.ts` | 石魈（卡通） |
| `lab/enemies.html` + `render/lab/enemies-lab.ts` | 調台（見 §10） |

每個生物都是：`root`（game/ 設定位置與朝向，腳在原點、面向 +Z）底下一個 **SkinnedMesh**（共用幾何與材質、每隻自己的 Skeleton），加一個**透明特效網格**（接地影子＋三枚雷印）。修士多一把劍（一般 Mesh）與劍光緞帶。

## 2. 幾何（`character-geometry.ts`）

- 身體由程序零件（橢球 `ellipsoid`、錐形膠囊 `limb`、曲線管 `tube`、岩塊 `rock`、旋轉體）組成，每個零件先 `paint` / `paintBy` 寫入表面資料，再 `skinRigid` / `skinBy` / `blend` 寫入骨骼權重，最後 `mergeParts` 合併成**一個 indexed geometry**（每種生物一次 draw call）。
- 頂點屬性：`color`（線性反照率）、`surf` = (粗糙度, 金屬度, 發光遮罩, aux)。`aux` 是每種生物自訂的通道（石魈：可長青苔；修士：布料）。
- `skinIndex` 一律 `Uint32Array`（見 §11）。
- 岩塊 `rock` 是 icosahedron 加位置雜訊、非 indexed，所以是平面法線的切面石頭。
- **`tube` 三角形繞向修正**（技術美術 #7，2026-12-03）：側面三角形原本是 `(a, c, a+1)(a+1, c, c+1)`，正面朝內，背面剔除後畫出來的是管子內壁：
  法線反向（亮面在背光側）、受擊閃白與邊緣光幾乎看不到。改為 `(a, a+1, c)(a+1, c+1, c)`。
  影響所有用 `tube` 的零件：小妖的角、爪、尾巴，程序化修士與 `character-skinned-dress.ts` 的管狀零件（緞帶、髮尾）；
  `trees.ts` 用的是 `geometry.ts` 自己的 tube，不受影響。已驗證 `?hero=mannequin` 與調台在 medium、low。

## 3. 骨架與動畫時序（`character-rig.ts`、`character-pose.ts`）

### 共用骨架 `Rig`

- 每骨 9 個浮點（旋轉 xyz、位移 xyz、縮放 xyz），兩層：
  - `rot / move / scale`：目標姿勢，`apply(dt, rate)` 以指數阻尼逼近（rate 1/s，`Infinity` 直接到位）。
  - `shakeRot / shakeMove`：不平滑的抖動層（暈眩抖動、蓄力顫抖、落地震動）。
- 每幀流程：`rig.clear()` → 疊加各層姿勢 → `rig.apply(dt, rate)`。不同動作用不同 rate（揮擊 40–45 很「脆」、收勢 6–9 很「重」）。
- `skillProgress(skillId, phase, actionTime, fallback)`：從 shared `getSkill(id)` 的 `activeFromTick`、`recoveryFromTick`、`durationTicks`（30 Hz）算出 windup／active／recovery 與段內進度 0..1。**不認得的技能 id 用 fallback 時序**，姿勢只看階段，所以新技能也會動。
- `readAnim()` 容忍只有 `speed01/flying` 的 `CharacterAnimState`（當作 idle/move）。

### 怪物姿勢

怪物直接在骨骼上寫姿勢（見 §6、§7）。

### 修士姿勢通道（`character-pose.ts`）

- 19 個純量通道：身體 `lift / lean / tilt / turn / slide`（以腳為支點）、軀幹 `twist / bend / sway`、左右臂 `armL/R X/Y/Z`（肩部 Euler XYZ，手臂自然下垂時為 0）、`wristPitch / wristRoll`（劍相對手的角度）、`robeBack / robeSide / flutter`（衣擺）。
- 劍的方向約定：手部座標先繞 Y 轉 `wristRoll`，再繞 X 轉 `wristPitch`，劍沿 +Y。`wristPitch ≈ 1.9` 時劍向前；`≈ 3.1` 時劍沿手臂延伸（突刺、天雷引舉劍）。
- `locomotionPose`：待機、奔跑（前傾 0.24、後擺 0.3）、御劍、拔劍後的戰鬥站姿（STANCE）與持劍奔跑（CARRY）、低血量駝背。
- `skillPose`：每個技能有 windup／strike／follow（天雷引另有 coil），時間點直接取自 `skills.ts`：

| 技能 | 總長 | active（tick） | 動作 |
|---|---|---|---|
| `sword.basic1` 斬 | 16 | 4–5 | 右側蓄勢 → 由右向左橫斬 |
| `sword.basic2` 斬 | 16 | 4–5 | 反手 → 由左向右斬回 |
| `sword.basic3` 突刺 | 24 | 6–8 | 收劍於腰 → 前衝突刺 |
| `thunder.dashSlash` 驚雷步 | 21 | 3–9 | 低身前傾 → 衝刺橫斬 |
| `thunder.heavenCall` 天雷引 | 33 | 9–10 | 蓄勢 → 舉劍向天 → recovery 下劈（劍光在 recovery） |
| `move.dodge` 閃避 | 12 | — | 前撲 |

  區段：entry →（coil）→ windup（outCubic 蓄勢）→ strike（outQuart 爆發，驚雷步用 smooth）→ follow（收勢）→ settle（即時的 locomotion 姿勢）。
- `reactionPose`：hitstun（50 ms 後仰再指數回復，每次受擊左右交替）、stunned（搖晃）、knockdown（0.3 s 倒地＋回彈，仰躺）、dead（跪下 → 側倒）。
- `entryBlendTime`：切入新動作時從上一幀姿勢混合的時間（施法 0、受擊 0.04 s、其他 0.2 s）。

### 修士骨架對應（`characters.ts` 的 `applyPose`）

`BODY`（腳部支點）吃 lift/lean/turn/tilt/slide；`SPINE`、`CHEST` 各分一半 twist/bend/sway；頭部反向補償一部分讓臉朝前；手臂直接吃肩部 Euler；腿：奔跑擺動、`lift < 0` 時屈膝、死亡跪姿、前傾時弓步、御劍時前後站；`ROBE_B` / `ROBE_F` 吃衣擺通道，`HAIR` 吃後擺與飄動。

## 4. 材質與每物件資料（`character-material.ts`）

### 共用 PBR 材質 `createCreatureMaterial`

- `MeshStandardNodeMaterial`；反照率、粗糙度、金屬度來自頂點屬性，再經每種生物的 `surface` hook 加程序細節（triplanar 取樣，座標用 bind pose，所以紋理黏在蒙皮上不會滑動）。
- 程序貼圖 `creatureNoiseTexture()`：256² 可平鋪 RGBA，R 大尺度 fbm、G 中尺度、B 細紋、A Worley 細胞邊緣距離（10 格）。
- `emissiveNode` 會寫入 post 的 `emissive` MRT，所以眼睛、要害、裂紋、雷印、劍光都會 bloom。
- 輪廓光：Fresnel 邊緣自發光（美術原則「角色有輪廓光」）。
- 溶解死亡：`maskNode = keep > dissolve`（雜訊＋由上而下），溶解前緣有餘燼色細邊。

### 怪物卡通材質（`toon-creature.ts`，技術美術 #7）

小妖與石魈的本體改用卡通光照，跟主角同一套（#5 的 `ToonNodeMaterial`、`ToonLightingModel`、`surfaceShading`；兩階明暗、陰面色調、拉平天光、邊緣光、風格化高光、ACES 補償、場景日光與陰影都繼承）。
`createCreatureMaterial`（PBR）只剩程序化修士在用。

- **每種怪物一個 `surface(i)`**：輸入 `surfaceInput()`（bind pose 的位置／法線、頂點 `color` / `surf`、`creatureFx`、`creatureGlow`、個體種子），
  回傳 `{ albedo, emissive, look, line?, outlineWidth? }`。`look` 是 #5 的 `ToonLook`：`a` = (交界位置 edge, 交界寬 soft, 邊緣光 rim, 不受光 unlit)、
  `b` = (頭髮光環 0, metal, gloss, 交界色滲 bleed)、`shade` = 陰面乘色。`lookNodes()` 把 `CreatureLook`（shade 用 sRGB）轉成節點，`mixLook()` 依遮罩混合（皮／骨／苔／晶／發光）。
- **卡通的亮面是「整面全亮」**（沒有 N·L 衰減）：同一個反照率會比 PBR 亮很多，怪物底色要比寫實版暗一截才有份量；陰面色偏冷紫，讓暗部保持邪氣而不是髒灰。
- **自陰影**：`receivedShadowPositionNode` 沿太陽方向偏移 `selfShadowDepth × selfShadow`。石魈 `selfShadow = 5`：切面巨石大，偏移不夠時手臂、胸口在腿上投出碎斑、切面上 PCF 斑駁；小妖 0.6。
- **自發光**（進 bloom MRT，由 `ToonNodeMaterial` 處理）＝ `surface.emissive × creatureGlow.x` ＋ 受擊閃白（暖白 × 1.4 × `creatureFx.x`）＋ 溶解餘燼 ＋ 可選的 `aura`。
  卡通亮面已經很亮，所以閃白只加自發光、不再混反照率。
- **`aura`**：fresnel 帶（`1 − N·V` 從 `edge` 起 0.2 寬），乘 `creatureGlow.y` 與 `gain`，是自發光、會 bloom。#5 的邊緣光是「底色往白」，在紫黑皮上只是一圈灰白；小妖的猩紅邪氣邊靠 aura。
- **溶解**：`creatureDissolve(height, scale)` 與 PBR 共用（`maskNode` ＋ 前緣餘燼）；描邊用同一個遮罩，所以一起溶掉。
- **描邊** `CreatureToonOutline`：反向外殼，#5 的 `outlineExtrusion`（像素寬度＋上下限＋遠處淡出）再乘 `creatureOutline.x`（預算淡入淡出）與每頂點寬度
  （發光部位 0.4，避免黑邊吃掉發光點）；顏色 `outlineShading(line)`，`line` 預設 `outlineColor(頂點色)`。`mrtNode = toonMRT(vec3(0))`：描邊不進 bloom，沒有後處理時不設 MRT。
- **外殼** `attachCreatureOutline(rig, geometry, material, elite)`：一個與本體共用骨架的 `SkinnedMesh`（`bind(body.skeleton, body.bindMatrix)`），
  複製 `creatureFx`／`creatureGlow` 的 `Vector4` 參考（閃白、溶解、發光同步）；`userData.castShadow = false`。
  石魈是切面法線，外殼法線要先用 `smoothHullGeometry()` 平均同位置頂點，否則外殼在切面邊緣裂開。low 畫質不建外殼。
- **描邊預算** `OUTLINE_BUDGET`（`nearest: 10`、`elites: true`、`fadeFrames: 6`）：外殼掛在 `CreatureOutline`（`LOD` 子類）底下，renderer 投影時會對每個 LOD 呼叫
  `update(camera)`（與 `HeroLod` 同一招，不需要遊戲迴圈呼叫）。用上一次主相機 pass 排序過的距離當門檻：沒描邊的要進最近 N 名才開，已描邊的要掉到第 N+2 名之外才關
  （遲滯，避免名次邊界上兩隻輪流閃）。菁英（石魈）一律描；畫面外、超過 `outlineFadeFar` 的不描。開關以 6 幀漸變描邊寬度，不會跳。只認透視相機（陰影相機不影響）。
  為什麼是「最近 10 隻＋石魈」：見 §9 的量測。

### 每物件資料：不複製材質

共用材質用 TSL `userData(key, 'vec4')` 讀「正在畫的物件」的 `object.userData[key]`（ReferenceNode，每次 draw 更新一個 uniform）。所以每隻生物不需要材質副本，也只有一份編譯好的 pipeline。

| key | 內容 |
|---|---|
| `creatureFx` | (受擊閃白, 溶解進度, 裂紋量, 個體種子) |
| `creatureGlow` | (發光增益, 輪廓光增益（卡通：aura 增益）, -, -) |
| `creatureOutline` | 描邊外殼：(描邊寬度淡入淡出 0..1, -, -, -)，由描邊預算每幀寫入 |
| `creatureRuneScale` | 特效網格：(雷印 0..2 縮放, 影子透明度) |
| `creatureRuneAngle` | 特效網格：(雷印 0..2 軌道角, 新增雷印時的閃光) |

### 受擊閃白（hit flash）

`creatureFx.x`（0..1，由 game/ 的 `hitFlash` 給）：反照率往暖白混 55%，再加 1.4 倍暖白自發光。成本：每 draw 一個 vec4 uniform 更新，**沒有額外 pass、沒有材質複製、沒有 shader 變體**。修士的劍同樣吃閃白。

### 特效網格（影子＋雷印）

一個透明 `MeshBasicNodeMaterial`、一次 draw：一個接地的柔和影子方塊＋三個雷印方塊（vertex node 在 view space 展開成 billboard）。雷印貼圖是 CPU 產生的 SDF：圓相環＋☳（震卦），R 筆畫、G 深色描邊（亮地面上也看得清）、B 雷色光暈。新增雷印時彈簧彈出並閃光，數量改變時重新均分角度。

彈出彈簧（`RuneOrbit`，k = 420、阻尼 16）以 ≤ 1/60 s 分步積分，縮放夾在 [0, 1.6]。2026-12-03 曾在戰鬥中整片白：原本直接用幀 dt 做半隱式 Euler，dt ≥ 1/15 s（低幀率、無頭截圖、卡頓一幀；遊戲幀 dt 最多 0.25 s）就發散，雷印方塊變成蓋滿螢幕的發光片，再溢位成 Inf/NaN，bloom 擴散成全白。測試：`character-rig.test.ts`。

## 5. 主角修士（`character-model.ts`、`characters.ts`）

> 目前遊戲裡有三種修士外觀，由載入情況決定：
> 1. 程序化修士（本節以下內容，`character-procedural.ts`）：GLB 載入前或失敗時的備用。
> 2. Quaternius UAL 人體模型 + 程序化漢服（`character-skinned*.ts`，D-046）：目前的預設。
> 3. 主角 `lead`（MakeHuman 身體 + 技術美術 #4 的服裝與頭髮，D-050）：`?hero=lead`，監製核可後改成預設。
>    整條管線、單一材質、LOD、布料跟隨、量測都寫在 `docs/tech/char-pipeline.md` §4–§9。
> 2 和 3 共用 `character-skinned.ts` 的狀態機、劍（背／手／腳下）、劍光和雷印；差別只在模板（幾何、材質、`ClothTuning`、LOD）。

- 寫實比例 ~1.83 m（含髮冠）：白袍、天青領口與袖口、金邊（交領、腰帶、衣襬、袖口金環）、玉扣、黑髮高髻＋金冠＋玉簪、髮帶。19 根骨頭（含前後衣擺、髮尾）。
- **劍**（共用材質的一般 Mesh）三種位置，以矩陣混合：
  - 背上：插在斜背的劍鞘裡，劍柄在右肩上方（`BACK_SOCKET`，胸骨座標）。
  - 手中：右手骨 × `HAND_SOCKET` × wristRoll × wristPitch。
  - 腳下（御劍）：平放、放大 1.7 倍、略低於腳底。
  - 拔劍 0.12 s（背 → 手沿肩上弧線）；8 s 沒有戰鬥動作就收劍（0.3 s）；起飛時劍沿頭頂弧線旋轉飛到腳下。
- 劍身自發光：雷系技能蓄勢時升到 ~3.8（雷色），一般揮劍隨劍光筆壓微亮，御劍時 0.7。
- 影子：真實陰影（medium/high）＋接地影子（離地時淡出）。雷印在頭頂上方（PvP 時玩家也會被標記）。
- `disposeCharacterAssets()`：釋放共用資源（新增的可選匯出）。
- **固定鏡頭可讀性（D-029：俯角 ~52°、yaw 0、預設距離 ~16.6 m，720p 下修士在畫面上只有約 75–110 px 高）**：頭部與頭髮以 `HEAD_PIVOT` 為中心放大 1.12；髮髻與金冠加大、玉簪、天青髮帶加長；天青肩甲（下緣金邊）、金色領環與天青披領，讓「白袍＋天青肩領＋金冠」從上方一眼可辨。劍身加寬（根部半徑 0.034）、護手加大，拔劍時自發光至少 0.5，在 bloom 下成一條淡藍亮線；劍鞘同步加粗，背面也看得到斜背的劍。底面幾乎看不到，不做細節。

## 6. 暗影小妖（`enemy-inkling.ts`）

- ~0.9 m 駝背小妖，15 根骨頭。**卡通配色**（技術美術 #7）：紫黑皮 `#251b33`、腹 `#3d2c52`、角 `#4a3b58`、骨色爪 `#e6dccb` / `#b7a8c4`；
  **發光要害**：猩紅眼、嘴、胸口核心（`#ff2a14` × 4），背刺與角尖猩紅光點。
- 血脈：稀疏、銳利的 Worley 邊緣線（`fwidth` 反鋸齒，只在大尺度雜訊 > 0.56 的區塊出現），反照率 `#8a1026`、自發光 `#ff1e10` 脈動 × 0.9；不要畫滿全身，會變成一團洋紅。
- 外觀：皮 gloss 0.08、rim 0.3、陰面 `#9284c4`（冷紫）；骨 gloss 0.6；發光部位 unlit。猩紅 `aura`（`#ff2440`、gain 0.35、從 `1 − N·V = 0.6` 起），讓小妖在亮地面上有一圈邪氣邊。
- 動作：待機呼吸＋頭部四顧＋尾巴擺動；奔跑（步幅 0.55 m，對應 AI 速度 ≈ 3.7 m/s）；咬擊 windup 蹲伏張嘴、手臂後收、顫抖、發光升高 → active 撲出閉嘴 → recovery 晃動；受擊後仰；暈眩 26 Hz 抖動＋閃爍；倒地仰躺；死亡前撲倒地、0.15 s 起 0.85 s 溶解（客戶端死亡保留 1.4 s）。
- 低面數（40 隻同屏）：`limb` 端蓋 2 環、小橢球 6×4、核心 8×6、爪 `tube` 4×3、角 6×6、尾 6×8，共 ~3.4 k 三角形。背刺與角尖用 `glowingTip` 漆上猩紅自發光（`#ff3a24`），從上方與背後也能看到發光點。
- 只有 high 畫質投射真實陰影（40 隻時省下一個 shadow pass draw call），其他畫質靠接地影子。

## 7. 石魈（`enemy-golem.ts`）

- ~3 m 菁英：長青苔的青灰巨石（切面石塊、苔蘚長在朝上的面），背上暗色晶刺，胸口核心與眼睛為熔岩橘光（`#ff5a1c`）。12 根骨頭，大猩猩比例（長臂、拳頭近地）。
- **肢體是大塊巨石**：每段肢體（上臂、前臂＋拳、大腿、小腿＋腳）是一個 `boulderMass(a, b, r0, r1, seed)`：二十面體細分 2 次，沿 a→b 拉長、兩端錐收、中段鼓起（`h^0.45`），再以 `noise3` 推出凹凸，並與相鄰段重疊 0.08–0.16，避免「一串珠子」的外形。肩上加一塊暗色肩石、拳背一塊指節石。
- **卡通配色**（技術美術 #7）：青灰石 `#4f5b69`、暗石 `#3a4350`、紫黑晶刺 `#2e2440`、眼 `#ffb36b`、核心 `#ffc27a`（自發光 `#ff5a1c` × 4，脈動）。
  每個切面用法線雜湊（`fract(sin(dot(n, …)))`）取一個值：明度 ±7%，讓切面像一塊塊手繪的平塗色。石 gloss 0.4（切面上俐落的卡通高光）、rim 0.3、陰面 `#8f96c4`。
- **苔蘚整片長在朝上的切面**：`step(0.66, n.y + (切面值 − 0.5) × 0.3)`，顏色 `#2f5426`–`#41682c` 依切面值；用 step 不用 smoothstep，切面要嘛有苔要嘛沒有，像平塗。
- **裂紋隨血量增長**：`creatureFx.z` = 1 − hp01（阻尼平滑，蓄力時額外 +0.35）。裂紋是 Worley 細胞邊緣（~33 cm 一格，`fwidth` 反鋸齒的銳利線），
  由「大尺度雜訊＋距胸口核心的距離」決定哪裡先裂：前緣 `0.95 − 0.75 × damage`，前緣之前 0.3 的範圍先出現暗色細縫（`#1e1416`），前緣之內才發熔岩橘光
  （(1, 0.32, 0.08) × (0.8 − 0.2 × damage)，閃爍）。線寬 0.06 + 0.035 × damage。低血量時裂紋遍布全身，所以單條亮度反而隨 damage 降低：
  否則 bloom 會把整隻染成粉橘，青灰石的辨識度消失。滿血幾乎無裂紋，0.45 時胸口周圍與部分肢體發光，0.1 時全身裂開；蓄力（+0.35）時最亮，是刻意的預警。
- 動作：沉重步伐（落腳下沉、胸口震動、身體左右擺）；`golem.slam` windup 雙臂高舉、上身後仰、顫抖漸強 → active 雙拳砸地 → recovery 緩慢起身；`golem.sweep` windup 扭腰向後、右臂外展 → active 橫掃 → recovery 順勢收；不認得的技能 id 用通用蓄力／揮擊。暈眩：屈膝駝背、頭低垂、緩慢搖晃、核心閃爍；倒地（2.5 s）：0.42 s 仰倒＋撞擊回彈，最後 0.65 s 撐起；死亡：0–0.4 s 跪倒，之後頭、前臂、上臂各自掉落（骨骼位移讓石塊分離＝崩解），0.35 s 起溶解，1.3 s 內結束。

## 8. 劍光（`character-trail.ts`）

- 世界座標緞帶：每幀取劍身 32%–93% 為一條「刀片」，與上一個樣本連成兩個三角形；快速揮劍時以胸口為圓心做弧線內插（每 7° 一個子步）。
- 物件池：環形緩衝，不配置記憶體；網格 `matrixWorldAutoUpdate = false`（世界矩陣保持單位），掛在 `root` 底下即可。單一 draw call，只有有樣本時才畫。
- 外觀：白熱核心（靠近劍尖軌跡的細線）＋ `#7f9bff` 外緣，`emissiveNode` 進 bloom；雷系技能更亮並閃爍。壽命 0.22 s。
- 筆壓來自 `skillStroke`（入筆 → 重壓 → 出筆）；天雷引的劍光在 recovery 的下劈。
- 依畫質（建立時讀 `renderState.tier`）：high 72 樣本、5 子步；medium 48、3；low 28、2。

## 9. 成本

實測（調台 `?measure=1`，WebGL2）：

| 生物 | 有陰影（medium/high） | 無陰影（low） |
|---|---|---|
| 暗影小妖 | 2（high 為 3：多一個 shadow pass） | 2：身體 + 特效網格 |
| 石魈 | 3：身體 + 陰影 + 特效網格 | 2 |
| 修士 | 5–6：身體、劍各一次 + 各自陰影 + 特效網格 +（揮劍時）劍光 | 3–4 |

- 40 隻小妖 + 1 隻石魈（medium，有陰影）：實測 83 個 draw call（2.02／隻）、約 14.4 萬三角形（含陰影 pass）。
- 三角形（`measure=1` 的 `triangles per kind`）：小妖 3404、石魈 3114、修士 8902（身體＋劍＋特效網格）。40 隻小妖約 13.6 萬，中階手機可承受；若還要省，下一步是距離 LOD（遠處小妖改用端蓋 1 環、無爪的版本）。
- 每隻 SkinnedMesh 有自己的骨骼矩陣上傳（小妖 15、石魈 12、修士 19 根骨頭）。CPU 每隻每幀：姿勢 + 骨骼矩陣，約 0.01–0.02 ms。
- 溶解的 `maskNode` 一直編進 shader（避免第一次死亡時才編譯造成卡頓），代價是這些像素不能提早深度剔除。

### 卡通怪物與描邊（技術美術 #7，2026-12-03）

每隻 draw call：小妖 = 本體 + 特效網格（+ high 陰影）+（在描邊預算內時）外殼；石魈 = 本體 + 陰影 + 特效網格 + 外殼。外殼與本體同三角形數（小妖 3404、石魈 3114）。

調台遊戲鏡頭（`mode=swarm&n=40&golems=1&dist=16.3&fov=38&measure=1&frames=20&freeze=1`，40 隻小妖 + 1 隻石魈，1280×720、medium、有陰影、WebGL2／SwiftShader）：

| 情況 | 總 draw | 平均幀時間（兩輪，ms） |
|---|---|---|
| 無怪物 | 16 | 326.7 / 345.0 |
| 卡通、無描邊 | 92 | 432.5 / 431.6 |
| 卡通、全部描邊 | 131（+39 外殼） | 480.8 / 459.1 |
| 卡通、預算（最近 10 隻 + 石魈） | 105（+13，穩定時 +11） | 466.6 / 430.8 |

- 改版前（PBR，同鏡頭、不凍結、`frames=10`）：無怪物 281.6 / 301.7，有怪物 405.0 / 443.3（怪物 76 draw）→ 怪物增量 ≈ +134 ms。
  卡通同條件不凍結：無怪物 320.8 / 313.3、無描邊 435.0 / 379.2 → ≈ +90 ms；凍結 ≈ +96 ms。卡通本體比 PBR 便宜，與 #5 的主角量測一致。
- 全部描邊：+39 draw、+~38 ms；預算：+~17 ms。SwiftShader 是 CPU 光柵化，只能看相對值，雜訊約 ±20 ms。
- 結論：最近 10 隻＋石魈一律描。遊戲鏡頭下小妖只有幾十像素高，遠處那群加描邊只是多一圈暗邊、看不出差別；近處（正在打的那幾隻）有描邊才跟主角同一個畫風。
  low 畫質完全不建外殼（與主角一致）。

## 10. 調台

`/lab/enemies.html?backend=webgl2`（截圖一律加 `backend=webgl2`）。自帶暫時的日光、天光（漸層環境貼圖）、霧與地面；renderer 與 post（bloom、調色）用遊戲的 `createRenderer`。

| 參數 | 說明 |
|---|---|
| `mode=grid`（預設） | 上排石魈：待機／移動、橫掃（hp .7）、砸地（hp .45）、受擊／暈眩／倒地（hp .2）、死亡；下排小妖：待機（雷印 0→3）、移動、咬擊、受擊閃白、暈眩、倒地、死亡 |
| `mode=hero` | 修士姿勢表：待機（收劍）、奔跑、三段普攻、御劍、驚雷步、天雷引、閃避、受擊（雷印 2）、暈眩／倒地、死亡 |
| `mode=swarm&n=40&golems=1` | 效能測試 |
| `kind=inkling|stoneGolem|cultivator` | 單一生物；`action=`、`skill=`、`at=`（固定 actionTime）、`marks=`、`hp=`、`flash=`、`speed=`、`flying=1`、`alt=`、`yaw=`（度） |
| `t=` | 預跑秒數（不加 `at` 時 actionTime = t，劍光有歷史） |
| `freeze=1` | 預跑後凍結（截圖用） |
| `pitch=`、`dist=`、`fov=` | 鏡頭（預設與遊戲相同：俯角 52°、yaw 0、FOV 40°；距離 grid 20 m、hero 16.6 m（遊戲桌機預設）、swarm 26 m、單一生物依體型 4–9 m） |
| `face=` | 所有生物額外轉向（度），例如 `face=180` 看背面 |
| `bloom=0`、`shadows=0`、`exposure=`、`labels=0` | 渲染開關 |
| `measure=1` | 第 8、9 幀量測生物的 draw call 與三角形，並列出每種生物的三角形數，寫到 console |
| `measure=1&frames=<N>` | 依序量「無怪物／卡通無描邊／全部描邊／描邊預算」每段 N 幀的平均幀時間與 draw call（每段先丟 8 幀、跑兩輪），console 印 `[enemies-lab] frame ms …`；量 swarm 時建議加 `freeze=1` |
| `outlines=<N>` | 覆蓋描邊預算 `OUTLINE_BUDGET.nearest`（`0` = 只有石魈有描邊） |

## 11. 坑

- `skinIndex` 必須是 `Uint32Array`：WebGL2 後端只對 32 位元整數陣列用 `vertexAttribIPointer`，Uint16 會被當 float 綁到 `uvec4` 輸入。
- `userData(key, 'vec4')` 讀的是正在畫的物件的 `userData[key]`；物件第一次被畫之前一定要先設好。
- SkinnedMesh 要手動給 `boundingSphere`，否則第一次剔除會用 CPU 蒙皮整個網格。建 Skeleton 前先 `updateMatrixWorld(true)`，在單位姿勢下 bind。
- TSL 的 `pow(x, 2)` 在 GLSL 中 x < 0 時是未定義（NaN）；NaN 進到 bloom 會擴散成整個畫面發白。平方請用 `x.mul(x)`。
- 用幀 dt 積分的彈簧／阻尼一定要分步（每步 ≤ 1/60 s）或用封閉解（`damp`、相機的 `Spring`）；幀 dt 最大 0.25 s，顯式積分在低幀率會發散（雷印就踩過，見 §4）。
- `MeshBasicNodeMaterial` 執行時支援 `emissiveNode`（`NodeMaterial.setupLighting`），但型別定義沒有，需要型別斷言。
- 無頭瀏覽器在多個平行截圖時很慢，畫面可能還沒開始渲染（整片背景色、HUD 空白）。一次最多跑兩張，`--wait` 給 5 s 以上。
- 卡通材質的 `mrtNode` 一律經 `toonMRT()`：沒有後處理（low、`bloom=0`）時材質自帶的 MRT 會取代整個片段輸出，WebGL2 報
  `Active draw buffers with missing fragment shader outputs`，整隻怪物消失。
- 描邊外殼要設 `userData.castShadow = false`，否則 `contact-shadows.ts` 會把它打開投影。
- 描邊預算靠 renderer 在投影時呼叫 `LOD.update(camera)`：外殼必須在 `CreatureOutline` 底下；同一個相機一幀內第二次看到同一個 LOD 就當作新的 pass 開始。
- 切面網格（石魈）的外殼不能直接用本體法線，否則外殼沿切面邊緣裂開，看起來像描邊斷掉：用 `smoothHullGeometry()`。
