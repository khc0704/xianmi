# 角色卡通渲染（二次元角色放進寫實場景）

> 負責：技術美術 #5。交接狀態見 `docs/handoff/ta-toon.md`。方向：D-057（角色二次元、場景寫實），D-055（ACES）。
> 程式：`apps/client/src/render/toon-material.ts`（材質、光照、描邊、ACES 補償、參數）、`toon-assets.ts`（glTF → 卡通幾何）、
> `toon-tone.ts`（ACES 正反算的 CPU 版與測試）、`toon-spring.ts`（馬尾彈簧骨鏈）、`toon-lookdev.ts`（只給 lookdev 的靜態樣本載入）。
> 怪物、NPC 共用光照模型的介面見 §12。

## 1. 原則

- 角色**不走 PBR**，但光從場景來：太陽的顏色、強度與陰影貼圖，加上半球天光，都直接讀場景的燈；時段變化會自然反映到角色上。
- 明暗只分兩階，交界柔和可調；陰影面 = 底色 × 陰影色調（膚色偏暖粉、布偏冷紫藍、髮偏深冷），永遠不會變灰或變黑。
- 角色的顏色要乾淨飽和：ACES 會把亮部壓灰、讓飽和色偏色。這裡在材質裡預先補償，場景的 ACES 不用動（§6）。
- 一個英雄只用**一個材質**：每個頂點用 `toon` 屬性記群組、貼圖槽、透明裁切、描邊寬，所以 LOD0 = 本體 1 + 描邊 1 + 陰影 1 次 draw。

## 2. 整合

| URL | 結果 |
|---|---|
| 不帶參數、`/?hero=anime` | 載入 `assets/characters/lead-anime.glb`，用卡通材質（`DEFAULT_HERO`；監製確認二次元主角後設為預設，D-058） |
| `/?hero=<檔名>&toon=1` | 任何英雄 GLB 改用卡通材質，例如 `?hero=lead&toon=1` |
| `/?hero=lead`、`/?hero=mannequin` | 舊的寫實 `lead.glb`／程序化修士，只留作對照 |

有任何 `toon_*` 材質名的 GLB 一律走卡通（`buildHeroTemplate` 自動偵測），所以 `?hero=lead-anime` 不帶 `toon=1` 也一樣。

`character-skinned-assets.ts` 的 `loadCultivatorTemplate(choice)` 依 `{file, toon}` 分別快取。卡通分支走 `toonBody()`：
沿用 `lead.glb` 的骨架重定向、劍與劍鞘（併進同一個幾何，群組 metal／jade／leather），再交給 `buildToonBody()`。
`character-skinned.ts` 在 LOD0 多建一個描邊 `SkinnedMesh`（共用骨架與 bind matrix），跟本體放進同一個 `Group` 當 `HeroLod` 的近層。
描邊網格 `castShadow = false`，並設 `userData.castShadow = false`（不然 `contact-shadows.ts` 會把它打開）。

## 3. 素材合約怎麼讀（與角色美術 #6 共用）

| 合約 | 載入時怎麼用 |
|---|---|
| 材質名 `toon_<群組>[_後綴]`，群組：skin、face、eye、brow、hair、cloth、leather、metal、jade | 決定群組；其他名稱的 primitive 跳過並警告。舊資產 `skin`→skin、`outfit`→cloth、`hair`→hair |
| baseColorTexture | 依來源影像＋包覆＋flipY 去重複。**整個 GLB 最多 6 張不同貼圖**（`MAX_TOON_TEXTURES`，超過直接丟錯），一次 draw 會把全部取樣一遍，再依頂點的槽號選。臉、眼、眉、嘴請合成一張圖集 |
| `material.extras.shade = '#rrggbb'` | 陰影面的**乘數**（sRGB hex，轉成線性後乘在底色上）。沒給就用群組預設（§7）。#E8B4B4 這種偏紅的值乘上去，陰影會很紅；想要柔一點用 #F0C0BA 左右 |
| `_XM_OUTLINE`（VEC3） | 描邊外擴方向，用 normal matrix 轉到靜止姿勢。沒有就在載入時把同位置頂點的法線焊接平均 |
| `COLOR_0.r` | 描邊寬度倍數（0 = 不描）。沒有就用群組預設：eye／brow 0、face 0.8、hair 0.9、其他 1 |
| alphaMode MASK／BLEND、或群組是 hair／brow | alpha 0.5 裁切（本體與描邊都裁） |
| `toon_face` 的法線 | 直接用（合約要求從橢球轉移）。舊資產沒有 `toon_face` 時，Head 權重為主的皮膚當臉，並在載入時用 bbox 擬合橢球重算法線 |
| 頭髮法線 | 往描邊法線方向平滑 60%（`TOON_HAIR_SMOOTHING`），讓髮束的明暗成塊，不會一條一條碎掉 |
| `material.color` | 乘在底色上（每頂點 `color`） |
| LOD1 | 沒有描邊資料也行；LOD1 不建描邊 |
| `toon_face` 的 `occlusionTexture`（R 通道，256–512²，TEXCOORD_0）＋ `material.extras.faceSdfAxisU` | 臉部陰影門檻圖（§10）。**算進 6 張貼圖上限**（lead-anime 用 5 張）。沒有貼圖就維持橢球法線＋往相機偏的臉光；有貼圖沒給 `faceSdfAxisU` 會警告並當 0.5 |
| 骨頭 `hair_1 → hair_2 → hair_3`（`hair` 底下，靜止姿勢的世界旋轉 = 單位） | 馬尾彈簧骨鏈（§13）。三根缺任何一根就不模擬，馬尾照舊只跟著 `hair` 走 |

## 4. 光照模型（`ToonLightingModel` → `surfaceShading`）

three r187 的 `LightsNode` 會對每盞直射光呼叫 `direct()`。第一盞 `DirectionalLight` 當太陽：拿 `lightNode.baseColorNode`
（未乘陰影的顏色 × 強度）和 `shadowNode`（陰影貼圖可見度），其他燈用半蘭伯特加上去。半球光經 `context.irradiance` 進 `indirect()`。

- **天光**：`material.normalNode` 在 `ambientFlatten`（0.75）的比例下往上方向拉平，所以半球光幾乎是一個平的顏色，不會在臉上照出立體感。
- **主光方向**：真實太陽方向加上「朝相機的水平向量 × `keyToCamera`（0.55）」再正規化。鏡頭固定在南方往北看，太陽在西北偏後，
  照真實方向的話角色正面幾乎都在陰影裡；往相機偏，正面就保持亮面，背光側仍有陰影。臉用 `faceToCamera`（1.25），偏更多
  （有沒有 SDF 臉部陰影都一樣，§10）。
- **兩階明暗**：`lit = smoothstep(edge − soft, edge + soft, N·key) × smoothstep(0.2, 0.8, 陰影可見度)`；
  `tone = mix(shade, 1, lit)`。陰影貼圖只決定「在不在影子裡」，不會在角色身上畫出鋸齒。
  臉有 SDF 門檻圖時，臉群組的 `smoothstep(N·key)` 換成門檻圖的結果（§10），其餘（投影、交界色、陰影色調）不變。
- **自陰影**：`receivedShadowPositionNode = positionWorld + towardSun × selfShadowDepth`（0.6 m），等於只對角色加大深度偏移：
  牌坊、樹的陰影照常落在角色身上，但角色自己的手臂、頭髮不會在身上投出低解析度的斑塊。
- **亮度**：`level = 太陽照度 × mix(shadowFloor, 1, 可見度) + 天光照度`。`shadowFloor`（0.45）讓站在建築陰影裡的角色仍然看得清楚。
- **交界色**（`bleed` × `terminatorTint`）：明暗交界那一窄條乘上飽和化的陰影色相；皮膚是暖紅的透光感，布料很淡。
- **邊緣光**：輪廓內側固定**螢幕像素寬**的一圈。`N·V ÷ fwidth(N·V)` 約等於這個像素離輪廓幾個像素，小於 `rimPixels`
  （1080p 下 3 px，隨畫面高度縮放）就亮；偏向亮側與朝上的面（天空那一側）。顏色 = 底色的色相（除以最大通道）往白偏 30%
  × (0.75 太陽 + 1.5 天光)。40° 俯視下會勾出肩、頭頂、手臂外緣，讓角色跟石地板分開。
  第一版用 `smoothstep(rimEdge, rimEdge + 0.14, 1 − N·V)`：寬度跟著曲率走，頭頂這種平滑的大弧面會整片亮起來，
  又往白偏，特寫時就是頭頂一道灰白的「光環」（`screenshots/anime-sample-portrait.png`；`k.rim=0` 就消失，不是描邊也不是資產）。
  改成像素寬、帶底色色相之後，特寫和遊戲鏡頭的邊都只剩細細一條（`screenshots/toon2/halo-*.png`）。
- **頭髮光環**：用**視線空間**法線的 y（不是光的半向量），所以光環跟著鏡頭，永遠在頭頂偏前方。中心高度 `ringHeight`（0.42），
  寬約 0.07。髮束繞頭的角度取高頻、小幅（±0.035）雜訊，只讓邊緣有細碎的髮絲感：幅度一旦大於帶寬，光環就會碎成灰色閃電紋（總監審查時退回過）。
  顏色是底色往藍 `(0.42, 0.58, 1)` 偏 62%：深藍黑髮上讀起來是髮色的亮部，不會發灰。
  雜訊只推下緣（髮絲齒，幅度 ±0.05），上緣保持平直：整條帶一起被推移時，近看像一條波浪線而不是光環。
- **金屬**：視線空間法線 y 做 matcap 式亮帶（上亮下暗）＋一條銳利的高光（`smoothstep(0.93, 0.955, N·H)`）；
  **玉／皮革**：`gloss` 給柔和的寬高光與少量銳利高光，玉的交界更柔（edge −0.15、soft 0.16）並帶一點自發光感（unlit 0.1）。
- **眼、眉**：`unlit` 0.88／0.85，幾乎不受光，陰影裡也保持畫好的高光；眉毛、睫毛靠 alpha 裁切，描邊寬 0。
- **劍光、受擊白閃、消散**：沿用 `character-material.ts` 的 `FX_KEY`／`GLOW_KEY` 慣例，自發光走 `emissive`（MRT 進 bloom）。

## 5. 描邊（inverted hull）

第二次 draw，`BackSide`，頂點沿描邊法線外擴（蒙皮之後的 `normalLocal`，所以跟著骨架動）：

```
pixel = viewZ × 2 / (P[1][1] × 1080)       // 1080p 下一個像素在該深度的世界寬度
width = clamp(pixel × outlinePixels, outlineMin, outlineMax) × 頂點寬度 × 遠處淡出
```

`outlinePixels` 1.5（1080p 約 1.5 px，720p 約 1 px）、`outlineMin` 1.1 mm（特寫時不會太細）、`outlineMax` 12 mm（遠處不會變粗）。
`outlineFadeFar` 30 m：24–30 m 間寬度淡到 0，再 discard。顏色 = `max(底色² × outlineDarken, 底色 × 0.06)` × 光照，
也就是底色壓暗並稍微加飽和，不是黑線。**low 畫質、LOD1 不建描邊網格。**

## 6. ACES 處理（D-055）

場景走 ACES Filmic（three 的近似：`x × 曝光 / 0.6` → M_in → RRT/ODT 擬合 → M_out）。ACES 會把亮的飽和色往白推、
讓膚色偏黃、讓布料的淡色褪成灰。角色材質在輸出前做 `acesCompensate`：

1. 取光照後的亮度 `y`，算 `yd = rrt(y × 曝光)`：目標顯示亮度跟著 ACES 的灰階曲線走，所以角色和場景的明暗一致。
2. 色相保持：`d = radiance × yd / y`；若最大通道超過 `toneLimit`（0.78），往灰色拉而不是削掉單一通道。
3. 反算：`M_out⁻¹ → RRT⁻¹（二次式解）→ M_in⁻¹ → ÷ 曝光`，輸出的場景線性值經過 ACES 之後就等於目標顯示色。

`toneLimit` 0.78 的顯示值反算回場景線性約 1.07，低於 `post.ts` 的 `highlightKnee` 1.1，所以**角色本體不會進 bloom**，
只有刻意的自發光（劍光、雷印、受擊白閃）會。`toneKeep`（1）可在 lookdev 調成 0 看沒補償的樣子。
補償只在 `renderer.toneMapping === ACESFilmicToneMapping` 時編進 shader；曝光讀 `toneMappingExposure`。
後處理的調色（暖高光、S 曲線、暗角）在 ACES 之後對整個畫面做，角色也吃到，這是刻意的：角色要跟場景同一個調色。
CPU 版在 `toon-tone.ts`，`toon-tone.test.ts` 驗證反函數、往返誤差 < 2e-3、色相保持。

## 7. 參數

`TOON_KNOBS`（uniform，lookdev 用 `k.<名稱>=值` 調）：

| 參數 | 預設 | 作用 |
|---|---|---|
| sunGain | 0.9 | 太陽照度倍數 |
| ambientGain | 1.15 | 天光照度倍數 |
| ambientFlatten | 0.75 | 天光法線往上拉平的比例 |
| keyToCamera / faceToCamera | 0.55 / 1.25 | 主光往相機偏的量（身體／臉） |
| shadowFloor | 0.45 | 在投影裡時太陽光留下的比例 |
| selfShadowDepth | 0.6 | 角色接收陰影時往太陽偏移的距離（m） |
| rim / rimPixels | 0.55 / 3 | 邊緣光強度／寬度（1080p 像素） |
| hairRing / ringHeight | 0.35 / 0.42 | 光環強度／視線空間高度 |
| terminatorTint | 0.6 | 交界色總量 |
| faceSdfSoft | 0.015 | SDF 臉部陰影交界的柔和度（φ/180 的單位） |
| toneKeep / toneLimit | 1 / 0.78 | ACES 補償比例／最大顯示亮度 |
| outlinePixels / outlineMin / outlineMax | 1.5 / 0.0011 / 0.012 | 描邊寬（1080p 像素）與上下限（m） |
| outlineFadeFar / outlineDarken | 30 / 0.42 | 描邊淡出距離（m）／壓暗量 |

群組外觀 `TOON_LOOK`（lookdev 用 `g.<群組>.<欄位>=值`，例如 `g.cloth.shade=%23c0c0e0`）：

| 群組 | edge | soft | rim | unlit | ring | metal | gloss | bleed | 描邊 | 陰影色 |
|---|---|---|---|---|---|---|---|---|---|---|
| skin | −0.02 | 0.07 | 0.75 | 0 | 0 | 0 | 0 | 0.6 | 1 | #efc6c0 |
| face | −0.12 | 0.11 | 0.35 | 0.1 | 0 | 0 | 0 | 0.8 | 0.8 | #f3d0ca |
| eye | 0 | 0.2 | 0 | 0.88 | 0 | 0 | 0 | 0 | 0 | #e6e0ee |
| brow | 0 | 0.2 | 0 | 0.85 | 0 | 0 | 0 | 0 | 0 | #d8d0e0 |
| hair | 0.02 | 0.06 | 1 | 0 | 1 | 0 | 0 | 0.5 | 0.9 | #9a9cc4 |
| cloth | 0.02 | 0.06 | 0.85 | 0 | 0 | 0 | 0 | 0.3 | 1 | #bebee0 |
| leather | 0.02 | 0.06 | 0.75 | 0 | 0 | 0 | 0.35 | 0.3 | 1 | #a7a2be |
| metal | 0.08 | 0.05 | 1 | 0 | 0 | 1 | 0 | 0 | 0.8 | #9494b4 |
| jade | −0.15 | 0.16 | 0.6 | 0.1 | 0 | 0 | 1 | 0.4 | 0.7 | #bcd6dc |
| weapon | 0.05 | 0.06 | 0.7 | 0 | 0 | 0 | 0.2 | 0.2 | 0.8 | #a6aac8 |

## 8. Lookdev（角色實驗室）

`/src/render/debug/lookdev.html?backend=webgl2&hero=anime&freeze=1&frame=portrait`

| 參數 | 說明 |
|---|---|
| `frame=portrait\|body\|game\|flight` | 半身特寫（約 1 m、FOV 22）／全身（4.4 m、FOV 30）／遊戲鏡頭（俯角 40°、FOV 38、16.3 m）／飛行（×1.35）。鍵盤 1／2／3 切換 |
| `yaw=<度>` | 角色轉向 |
| `compare=1`（`gap=`、`before=<檔名>`） | 左寫實、右卡通。卡通專用資產（沒有寫實路徑）左邊改放 `lead` 寫實版，也就是「改版前後」 |
| `T` 鍵 | 同一個檔案切換卡通／寫實（非 compare 時） |
| `O` 鍵 | 開關描邊 |
| `k.<參數>=`、`g.<群組>.<欄位>=` | 即時調參，見 §7 |
| `vrm=<url>` | 靜態載入 VRoid／glTF 樣本（不蒙皮，依 VRoid 材質名分群組、自動分批到每批 ≤ 6 張貼圖），用來調臉與頭髮 |
| `measure=1`（`warmup=`、`frames=`） | 依序「無英雄／變體 0／變體 1」各渲染數幀，console 印出每個英雄的 draw call、三角形、毫秒差 |
| `freeze=1`、`t=<秒>` | 停住動作；載入後先跑 `t` 秒（預設 1.5）讓姿勢進待機 |
| `move=<m/s>` | 角色左右來回跑（振幅 1.5 m，朝移動方向轉身，跑步動作依速度），看馬尾骨鏈。`freeze=1&move=4&t=1.18` 停在中間全速往左跑 |
| `spin=<度/秒>` | 原地持續轉身（看轉身時的馬尾、臉部陰影跟著頭轉） |
| `post.<參數>=` | 改後處理 uniform（`post.ts` 的 `PostKnobs`），例如 `post.characterAo=1` 讓角色照舊吃 GTAO（§14） |

`window.__lookdev.knobs` 可在 console 直接改 uniform。

## 9. 成本

| | draw | 三角形（lead-anime LOD0 19.8k＋劍） |
|---|---|---|
| 卡通 LOD0 | 本體 1 ＋ 描邊 1 ＋ 陰影 1 | 3 × 21.6k = 64.8k |
| 卡通 LOD1 | 本體 1 ＋ 陰影 1 | 2 × LOD1 |
| 寫實 LOD0（對照） | 本體 1 ＋ 陰影 1 | 2 × 21.6k = 43.2k |

（`measure=1` 量到的英雄差值：卡通 5 次 draw、寫實 4 次；兩邊多出的 2 次是共用的小東西，例如接觸陰影，合計 10 個三角形。）
30 人群（`lab/enemies.html?mode=crowd&n=30&measure=1&hero=lead`）：卡通 106 次 draw，寫實 100 次，差的 6 次 = 6 個近景英雄的描邊；遠景 24 個都沒有描邊。

幀時間（SwiftShader，CPU 光柵化，只能看相對值）：全身鏡頭 640×360 下，卡通英雄 +1.2 ms、寫實英雄 +4.3 ms。
卡通的片段著色沒有 IBL／PMREM 取樣、沒有法線貼圖，比寫實便宜；多出來的是描邊那一次頂點蒙皮（像素很少）。
6 張貼圖全取樣再選是固定成本，資產用的貼圖越少越便宜（lead-anime 用 4 張底色＋1 張 SDF）。

第二輪（SDF 臉部陰影、像素寬邊緣光、角色不吃 AO、馬尾骨鏈）之後，`measure=1`（全身鏡頭）前後都是：卡通英雄 5 次 draw、
61,615 個三角形（lead-anime 目前的版本），**draw 與三角形完全不變**。每項的成本：

| 項目 | GPU | CPU |
|---|---|---|
| SDF 臉部陰影 | 本體片段多 1 次貼圖取樣＋1 個 acos；貼圖數 +1 | 每個英雄每幀 1 次四元數乘法（頭方向） |
| 像素寬邊緣光 | 多 1 個 `fwidth`（螢幕導數）與幾個算術 | — |
| 角色不吃 GTAO | 後處理合成多 1 個 mix（`emissive` 本來就讀了），沒有新 pass | — |
| 馬尾骨鏈 | 0（骨頭本來就在蒙皮裡） | 3 根骨頭 × 最多 6 子步的向量運算＋3 次 `updateMatrixWorld` |

（容器裡 SwiftShader 的毫秒數這次被其他工作干擾，空場景同一設定前後差 3 倍，所以不列；以上是結構上的增量。）

## 10. 臉部陰影（SDF 門檻圖）

沒有門檻圖時，臉用橢球法線＋往相機偏的主光（`faceToCamera`）：臉幾乎永遠全亮、沒有斑塊，但也沒有鼻側、顴骨的造型陰影。
有門檻圖時改成原神式的 SDF 臉部陰影：

- **合約**（§3）：`toon_face` 的 `occlusionTexture` 的 R 通道（TEXCOORD_0）存門檻 `t`。φ ∈ [0°, 180°] 是太陽相對頭前方的水平角，
  **往角色左手邊（glTF 靜止姿勢的 +X）量**；`φ / 180 ≤ t` 的像素是亮的。光從右手邊來時，取樣鏡像位置 `u' = 2 · axisU − u`
  （`extras.faceSdfAxisU` = 臉的左右對稱軸），所以左右對稱的臉只要一張圖。眼白、眼睛一律亮的區域畫 1。
- **頭的方向**：`character-skinned.ts` 每幀用 Head 骨的世界旋轉 × 靜止姿勢旋轉的反矩陣，算出頭的前方與左方，
  水平分量寫進 `userData[HEAD_KEY]`（Vector4 `(前.x, 前.z, 左.x, 左.z)`，本體、遠景、描邊共用同一個物件），shader 當物件 uniform 讀。
  所以低頭、轉頭、翻滾時陰影跟著頭走，不是跟著身體。
- **shader**（`faceSdfCel`）：主光（已經往相機偏過的 key 方向）投影到水平面，`φ = acos(dir · 前)`，`dir · 左 < 0` 時用鏡像 UV；
  `lit = smoothstep(φ − faceSdfSoft, φ + faceSdfSoft, t)`。光幾乎正上方（水平分量 0.05–0.2）時淡回全亮，避免方向不穩時閃爍。
  結果只替換臉群組的 N·L 交界，投影（建築、樹的影子）、交界色、陰影色調都照舊。
- **主光偏向**：跟沒有 SDF 時同一個臉的主光（`faceToCamera` 1.25），SDF 只換掉明暗的形狀，不換光的方向。
  遊戲鏡頭在南方往北看、太陽在西北偏後，偏過之後主光大約從鏡頭左前方來：`yaw=35`（臉轉向畫面右側）時遠側臉頰到鼻側是一塊柔和的陰影，
  `yaw=-35`（朝著光）時全亮。調低 `faceToCamera` 陰影面積變大（0.6 約是沿鼻樑切一半的原神式半臉）；
  調高變小（2.5 幾乎只剩遠側臉緣）。比較圖：`screenshots/toon2/tune-sdf-cmp-*.png`。
- **沒有門檻圖**（舊資產、VRM 樣本）：維持 `faceToCamera` 的舊做法，不會變暗。
- **成本**：本體 shader 多一次貼圖取樣（所有群組都會取樣，結果只用在臉上；比加分支便宜），貼圖數 +1（上限 6，見 §3）。
  CPU 每個英雄每幀一次四元數乘法。draw 數不變。

測試用的合成門檻圖（從臉頂點的水平角度烘出來）在 scratchpad 的 `ta5/tools/r2test.mjs`，只用來驗證管線，不進 repo；
正式的圖由角色美術 #6 烘在 `lead-anime.glb` 裡（512²，axisU 0.5）。

## 11. 已知限制

- 沒有角色自陰影（下巴在脖子上的陰影、瀏海在額頭上的陰影）：陰影貼圖在 medium 約 4 cm／texel，投上去只會是斑塊。建議資產把下巴陰影畫在膚色貼圖上；
  之後可以考慮螢幕空間的瀏海陰影。臉頰、鼻側的造型陰影由 SDF 門檻圖負責（§10）。
- SDF 臉部陰影的深淺取決於臉的陰影色（lead-anime 的 `extras.shade` #F4C8C0 很淡），所以陰影讀起來很輕；要更明顯就把臉的 shade 調深
  （角色美術 #6 的資產值），或把 `faceToCamera` 調低讓 φ 變大（陰影面積變大）。
- 馬尾骨鏈沒有碰撞（頭、肩、背）。
- 淺色頭髮（白、銀）上的光環看不出來：亮度已經接近 `toneLimit`。
- `lab/enemies.html` 的「hero LOD」計數器數的是名為 `BODY_NAME` 的網格是否可見；卡通的近層外面多包一層 `Group`，所以那個數字會把隱藏的近層也算進去（draw call 數字是對的）。

## 12. 程式介面（怪物、NPC 共用光照模型）

`toon-material.ts` 匯出以下介面，給技術美術 #7 的 `toon-creature.ts` 這類「自己的底色、自己的外觀，但同一套卡通光照」的材質用。
主角的群組材質（`createToonMaterial`）本身也是用這些組起來的。

| 匯出 | 用途 |
|---|---|
| `ToonNodeMaterial` | 抽象基底：開燈、套 ACES 補償（§6）、處理 `emissiveNode`（自發光不吃補償、進 bloom），`mrtNode = toonMRT(emissive)`。子類別實作 `shading()` 回傳 `{ model }` |
| `ToonLightingModel(shading, base)` | three r187 `LightingModel`：第一盞平行光當太陽，取 `SunSample { color, dir, vis }` 交給 `shading(sun, irradiance)`；其他燈用半蘭伯特加上去 |
| `type Shading`、`type SunSample` | 上面兩者的型別 |
| `surfaceShading(base, sun, irradiance, look = groupLook())` | §4 的完整表面光照（兩階明暗、交界色、光環、金屬／光澤、像素寬邊緣光）。`base` = 線性底色 |
| `interface ToonLook { a, b, shade, keyToCamera, cel? }` | 一種外觀：`a` = (edge, soft, rim, unlit)、`b` = (ring, metal, gloss, bleed)、`shade` = 陰影面乘數（線性）、`keyToCamera` = 主光往相機偏的量；`cel(key, ndl)` 可替換明暗交界（臉部 SDF 就是這樣接的） |
| `groupLook(faceSdf?)` | 主角的每頂點群組外觀（`toon`／`shade` 屬性＋`TOON_LOOK` uniform）。怪物自己組 `ToonLook`（例如 `vec4(...)` 常數或自己的 uniform） |
| `flatAmbientNormal()` | 拉平天光用的 `normalNode`（§4） |
| `toonShadowPosition()` | 只收環境陰影的 `receivedShadowPositionNode`（§4 自陰影） |
| `toonMRT(glow)` | 後處理 MRT 的 `emissive`（alpha 0 = 不吃 GTAO，§14）。**只在 `renderState.postMRT` 時回傳 MRT，否則 null**：沒有後處理時，材質自己的 MRT 會取代整個片段輸出，什麼都畫不出來（low 畫質曾經整個角色消失） |
| `outlineExtrusion(scale)` | 描邊外擴：`{ position, shown }`，`position` 給 `positionNode`，`shown`（淡出後的寬度 varying）給 `maskNode` 剔除 |
| `outlineColor(base)`、`outlineShading(line)` | 描邊顏色（底色壓暗加飽和）與平光照 |
| `HEAD_KEY`、`FaceSdf` | 臉部 SDF 用的頭方向 userData 鍵與門檻圖描述（§10） |
| `TOON_KNOBS`、`TOON_LOOK`、`setGroupLook` | 全域參數與主角群組外觀（§7） |

新材質的骨架（怪物版見 `toon-creature.ts`）：

```ts
class MyToon extends ToonNodeMaterial {
  constructor() {
    super();
    this.normalNode = flatAmbientNormal();
    this.receivedShadowPositionNode = toonShadowPosition();
  }
  protected override shading() {
    return { model: new ToonLightingModel((sun, irr) => surfaceShading(albedo, sun, irr, myLook), albedo) };
  }
}
```

`toon-material.test.ts` 鎖住「沒有後處理時 `mrtNode` 是 null、有後處理時不是」，防止 low 畫質再出現看不見的角色。

## 13. 馬尾彈簧骨鏈（`toon-spring.ts`）

`hair_1 → hair_2 → hair_3`（§3）存在時，`character-skinned.ts` 建一條 `SpringChain`，在動畫、`hair` 骨都更新完之後
（`rig.updateMatrixWorld` 之後、掛劍之前）每幀 `update(dt)`。缺任何一根就是 `null`，什麼都不做。

- **模型**：每根骨頭的「尾端」（下一根骨頭的位置；最後一根用自己的長度）是一個世界空間的質點。目標 = 這根骨頭在靜止姿勢下尾端的位置
  （所以跑步、衝刺、飛行、轉身時 `hair` 和身體的動作都會傳進來）。
  `a = k²(目標 − p) − 2ζk(v − 目標速度) − drag · v − gravity · ŷ`。
  drag 是對世界速度的空氣阻力：跑步時尾端往後飄 `≈ drag · 速度 / k²`；ζ 只阻尼相對目標的晃動，停下來不會一直擺。
- **積分**：子步最長 1/120 s；子步之間目標與骨頭根部從上一幀線性內插，每個子步都做長度約束（PBD 速度修正 `v += Δp / h`）。
  這樣 20、60、144 fps 的結果差不到 3 cm（`toon-spring.test.ts`）。
- **限制**：每根偏離靜止方向最多 `maxAngle`（1 rad）；尾端離目標超過 1.5 m（傳送、重生）直接重設；`dt` 最多算 0.1 s。
- **寫回**：把「靜止方向 → 模擬方向」的世界旋轉換回父骨空間乘在靜止旋轉上，再更新這根骨頭的矩陣，下一根就從新位置開始。

`PONYTAIL` 參數：

| 參數 | 值 | 作用 |
|---|---|---|
| stiffness / tipStiffness | 9 / 0.75 | 角頻率（1/s）；越往尾端越軟（尾端 = 9 × 0.75） |
| damping | 0.7 | 相對目標的阻尼比 |
| drag | 2.5 | 空氣阻力（1/s），決定跑步時往後飄多少 |
| gravity | 1.5 | 在作者擺好的下垂形狀之外多加的重力（m/s²） |
| maxAngle | 1 | 每根最大偏轉（rad） |

量測（單元測試的 0.6 m 三節鏈）：5.9 m/s 跑步穩定時尾端落後約 0.37 m、抬高約 0.23 m；起跑時甩一下（約 0.5 s）；
急停時往前甩、約 1 s 內回到靜止。不做頭、肩的碰撞：`maxAngle` 擋住大部分穿模，急停時尾端仍可能短暫穿過肩膀。

成本：每個有骨鏈的英雄每幀 3 根骨頭 × 最多 6 個子步的向量運算與 3 次 `updateMatrixWorld`，CPU 可以忽略；GPU 不變（骨頭本來就在蒙皮裡）。

## 14. 角色不吃 GTAO

後處理的 GTAO 在 medium／high 是半解析度、不降噪的，在平滑的卡通皮膚（下巴、脖子）上會留下顆粒，而卡通材質本來就用陰影色調表現遮蔽。
做法：後處理 MRT 的 `emissive` 通道的 **alpha 當「吃 AO」的遮罩**。

- 寫實材質（場景）寫 alpha 1、清除色 alpha 1；透明材質用一般混合寫 (0,0,0,0)，不會改到底下的 alpha；特效的 `setOverAdd` 也保留 1。
- 卡通材質（`toonMRT`）寫 alpha 0，本體和描邊都是。
- `post.ts`：`aoWeight = aoStrength × mix(characterAo, 1, emissive.a)`。`characterAo`（預設 0）是角色保留多少 AO；
  `post.characterAo=1` 就是舊的樣子。場景像素的 alpha 是 1，所以**環境畫面一模一樣**。

成本：後處理合成時多讀一個已經存在的貼圖通道（`emissive` 本來就給 bloom 用），沒有額外 pass、沒有額外 draw。
角色接觸地面的 AO 由 `contact-shadows.ts` 處理，不受影響；角色投在地上的 GTAO 也照舊（地面像素是場景）。
