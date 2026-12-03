# 交接：角色卡通渲染（技術美術 #5）

> 接手者先讀本檔，再讀 `docs/tech/toon.md`（概念、參數、成本）與 `docs/art-direction.md` §角色（D-057）。
> 最後更新：2026-12-03（第二輪：SDF 臉部陰影、角色不吃 GTAO、馬尾骨鏈、頭頂光環、怪物共用介面、low 畫質修正）。

## 目標

D-057：所有角色改二次元卡通渲染（原神、鳴潮風），場景維持寫實 PBR。卡通角色要好看，而且站在寫實場景裡不突兀。
與角色美術 #6 共用 `lead-anime.glb` 合約（見 toon.md §3）。

## 擁有的檔案

- `apps/client/src/render/toon-material.ts`（材質、光照模型、描邊、ACES 補償、參數）
- `apps/client/src/render/toon-assets.ts`（glTF → 卡通幾何、貼圖槽、臉部橢球法線、描邊法線）
- `apps/client/src/render/toon-material.test.ts`（有／無後處理時的 MRT，防 low 畫質角色消失）
- `apps/client/src/render/toon-spring.ts`、`toon-spring.test.ts`（馬尾彈簧骨鏈）
- `apps/client/src/render/toon-tone.ts`、`toon-tone.test.ts`（ACES 正反算的 CPU 版與測試）
- `apps/client/src/render/toon-lookdev.ts`（只給 lookdev：靜態 VRM／glTF 樣本）
- `apps/client/src/render/character-skinned-assets.ts`（`?hero=` 選擇、卡通分支）、`character-skinned.ts`（掛描邊網格）、`character-model.ts`、`character-lod.ts`
- `apps/client/src/render/debug/lookdev.*`
- `apps/client/src/render/post.ts` 只有 `characterAo` 那幾行（總監第二輪授權，只為 AO；其餘是技術美術 #3 的）
- `docs/tech/toon.md`、本檔

## 已完成

- 檢查點 1：`?hero=anime` 載入 `lead-anime.glb` 並用卡通材質；`?hero=<名稱>&toon=1` 讓任何英雄改用卡通材質。預設與 `?hero=lead` 不變。
- 卡通材質：兩階明暗＋柔和交界、每頂點陰影色調、交界色（皮膚暖紅）、拉平天光、只收環境陰影（排除自陰影）、主光往相機偏、
  邊緣光、視線空間頭髮光環（鋸齒邊、偏冷）、金屬 matcap 亮帶、玉／皮革光澤、眼眉近乎不受光、反向外殼描邊（像素寬度＋上下限＋遠處淡出）、
  ACES 補償（角色本體不進 bloom）。
- 用角色美術 #6 的 `lead-anime.glb`（4 張貼圖、19.8k 面）驗證：遊戲內 `/?hero=anime` 待機、lookdev 特寫／全身／遊戲鏡頭、改版前後對照。
- 用 VRoid CC0 樣本（scratchpad，沒有進 repo）調臉、頭髮；用 lead.glb 調寫實資產走卡通的路徑。
- lookdev：`compare=1` 遇到沒有寫實路徑的卡通資產，左邊改放 `lead` 寫實版（`before=<檔名>` 可指定）；`measure=1` 量每個英雄的 draw、三角形、毫秒。
- 成本：LOD0 本體＋描邊＋陰影 3 次 draw，LOD1 2 次；low 畫質不建描邊。數字見 toon.md §9。
- 截圖：`screenshots/toon-portrait.png`、`toon-body.png`、`toon-game-plaza.png`（遊戲內）、`toon-before-after.png`（寫實 lead vs 卡通 lead-anime）、
  `toon-before-after-lead.png`（同一個 lead.glb 只換著色）；迭代過程在 `screenshots/toon/`。

- 第二輪（總監指派）：
  - **SDF 臉部陰影**（toon.md §10）：讀 `toon_face` 的 `occlusionTexture`＋`extras.faceSdfAxisU`，頭方向每幀從 Head 骨算進 `userData[HEAD_KEY]`；
    沒有門檻圖時維持舊臉光。#6 已經把 512² 門檻圖烘進 `lead-anime.glb`（貼圖共 5 張）。
  - **角色不吃 GTAO**（§14）：MRT `emissive.a` = 0 當遮罩，`post.ts` 加 `characterAo`（預設 0）；環境不變。
  - **馬尾骨鏈**（§13）：`hair_1..3` 存在時用 `SpringChain`，20／60／144 fps 結果一致（單元測試）。
  - **頭頂光環**：是第一版的寬 fresnel 邊緣光在平滑頭頂上的結果（不是描邊、不是資產），改成像素寬、帶底色色相的邊緣光（§4）。
  - **怪物共用介面**（§12）：純新增匯出，主角畫面逐像素不變（`screenshots/toon2/refactor-*.png`）。
  - **low 畫質角色消失**（緊急）：材質自帶 MRT 在沒有後處理時取代整個輸出；改成 `toonMRT()` 只在 `renderState.postMRT` 時建立，加了測試。
  - 截圖（`screenshots/toon2/`，不進 git）：`fin-portrait-±35-before/after` 與 `*-face-cmp`（before = 第二輪開始時 2945492 的程式、同一個 GLB）、
    `fin-ao-neck-cmp`（左 `post.characterAo=1` 舊樣、右新）、`fin-body-*`、`fin-ponytail-back-cmp`（左拿掉骨鏈、右骨鏈）、`fin-turn-after`、
    `fin-game-idle`、`fin-game-run`（對照 `fin-game-run-nochain`）、`tune-sdf-cmp-*`（`faceToCamera` 2.5／1.25／0.6）、`halo-*`、`low-game-fixed*`。

## 進行中

- 無（等總監審查第二輪）。

## 下一步

1. 監製回饋後再調：臉的亮度與暖度（`sunGain`、face `shade`）、光環位置（`ringHeight`）、描邊粗細（`outlinePixels`）、
   SDF 臉部陰影的面積（`faceToCamera`：1.25 柔和臉頰陰影、0.6 半臉）、馬尾的飄動量（`PONYTAIL.drag`、`stiffness`）。
2. SDF 陰影偏淡：臉的 shade（#F4C8C0）很淺。要更明顯請 #6 調深臉的 `extras.shade`，或調低 `faceToCamera`。
3. 馬尾碰撞（頭、肩）：目前只靠 `maxAngle` 擋。需要的話加一顆頭部球體碰撞。
4. 下巴在脖子上的陰影：建議 #6 直接畫在膚色貼圖；之後可考慮螢幕空間瀏海陰影。
5. 怪物、NPC 走 §12 的匯出介面（#7 的 `toon-creature.ts` 已經在用）；改介面要先跟 #7 對齊。

## 注意事項

- 截圖一律 `?backend=webgl2`；SwiftShader 很慢（1280×720 約每幀 2–4 秒），`scripts/screenshot.mjs` 的 30 秒逾時不夠，我用 scratchpad 的 `ta5/tools/shot.mjs`（逾時 240 秒）。
  一次最多開兩個瀏覽器。
- `freeze=1` 時，英雄載入後 lookdev 會先跑 `t` 秒（預設 1.5）的動作，否則會停在 T-pose。
- 描邊網格要設 `userData.castShadow = false`，否則 `contact-shadows.ts` 會把它打開投影。
- `renderer.info` 只在動畫迴圈裡重設；在迴圈外呼叫 `gfx.render()` 數 draw 會累加，所以 `measure=1` 在迴圈內輪流切換。
- 有 `toon_*` 材質名的資產一律走卡通（`buildHeroTemplate` 自動偵測），所以 `?hero=lead-anime` 也是卡通；這種資產沒有寫實路徑，lookdev 的對照與 `T` 鍵會改放 `lead` 寫實版。
- `lab/enemies.html` 的「hero LOD」計數器會把卡通近層算錯（近層外面多一層 `Group`），draw 數是對的。
- **卡通材質不要自己設 `mrtNode = mrt(...)`**，一律用 `toonMRT()`：沒有後處理（low 畫質）時材質 MRT 會取代整個片段輸出，WebGL2 報
  `GL_INVALID_OPERATION: Active draw buffers with missing fragment shader outputs`，角色整個不見。
- `HEAD_KEY` 的頭方向是「Head 骨世界旋轉 × 建立時的靜止旋轉反矩陣」：建立 `createSkinnedCultivator` 時 root 必須還沒轉向（目前如此）。
- 馬尾骨鏈的單元測試在 `toon-spring.test.ts`；調參後先跑它（`npx vitest run src/render/toon-spring.test.ts`），再用 lookdev `move=4`／`spin=` 看。
- 容器共用、記憶體有限：不要用 `vitest --root /`（曾被 OOM 砍掉）；截圖一次一個瀏覽器；只砍自己記下 PID 的程序，**不要用 pkill 比對字串**。
- 測試資產（合成 SDF、手加骨鏈）的產生器在 scratchpad `ta5/tools/r2test.mjs`，不進 repo。
