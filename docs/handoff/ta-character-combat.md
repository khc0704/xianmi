# 交接：場地資料進 shared、修士戰鬥姿勢、劍光（技術美術 #1，M1）

> **移交（美術方向變更）**：總監指示技術美術 #1 改負責世界外觀（見 `docs/handoff/ta-world.md`）。
> 修士、戰鬥姿勢、劍光自此由**技術美術 #2** 接手。以下是 #1 停手時的確切狀態。

## 移交狀態（給技術美術 #2）

- `render/characters.ts`：**本任務中未修改**（仍是 M0 版本：行走、飛行、御劍）。
- `render/character-pose.ts`（新，已通過型別檢查，**尚未接上** `characters.ts`）：
  - 姿勢 = 19 個純量通道（`POSE_CHANNELS`：body lift/lean/tilt/turn/slide、torso twist/bend/sway、左右袖 XYZ、wristPitch/wristRoll、robeBack/robeSide/flutter）。`mixPose` / `copyPose` 不配置記憶體。
  - `locomotionPose(out, input)`：M0 的走路／飛行邏輯＋拔劍後的戰鬥站姿（STANCE）與奔跑持劍（CARRY），低血量駝背。
  - `skillPose(out, skillId, t, entry, settle)`：每個技能有 windup／strike／follow（可選 coil）關鍵姿勢；時間點直接取自 shared `getSkill(id)` 的 `activeFromTick`、`recoveryFromTick`、`durationTicks`（30 Hz）。區段：entry→（coil）→windup（outCubic 蓄勢）→strike（outQuart 爆發；驚雷步用 smooth）→follow（收勢）→settle（目標是即時的 locomotion 姿勢）。已寫好 `sword.basic1/2/3`、`thunder.dashSlash`、`thunder.heavenCall`、`move.dodge`，數值是第一版、**未經目視調整**。
  - `skillStroke(id, t, out)`：劍光筆壓包絡（入筆→重壓→出筆），雷系技能 `thunder = true`（由 hitbox element 判斷）。天雷引的筆畫在 recovery（劍下劈）。
  - `reactionPose(out, action, t, base, variant)`：hitstun（50 ms 後仰再指數回復，variant ±1 換方向）、stunned（搖晃）、knockdown（0.3 s 後倒＋回彈）、dead（跪下→側倒）；`deathFade(t)`；`entryBlendTime(action, prev)`。
- `render/character-trail.ts`（新，已通過型別檢查，**尚未接上**）：世界座標的劍光緞帶，物件池環形緩衝、單一 draw call、依 `renderState.tier` 決定容量與弧線細分；`stroke(base, tip, pivot, pressure, thunder)` 每幀呼叫、`lift()` 結束一筆、`update(dt)`。快速揮劍時以胸口為圓心做弧線內插。材質目前是**水墨風**（濃墨＋飛白＋藤黃電邊），新美術方向下需改成發光／半透明風格。網格需掛在 root 下並每幀設 `mesh.matrix = root.matrix 的反矩陣`（world space）。
- 原計畫（未做）：`characters.ts` 加 `wristRoll > wristPitch > handSocket` 階層掛在右袖手部（0, −0.6, 0.02），劍的位置 = 背後／手中／腳下三者混合（拔劍 0.12 s、8 s 無戰鬥收劍）；`hitFlash` 與死亡淡出經材質 `fadeToPaper` uniform；調光台加姿勢對照表（每個動作 × windup 末／strike 末／follow／settle）。

> 接手者先讀本檔，再讀 `docs/tech/ink-rendering.md`（§7 場景、§8 角色）。前一個任務的交接：`docs/handoff/ta-ink-rendering.md`。

## 目標（依序）

1. **場地資料進 shared**（伺服器要強制平台崖緣，防作弊）：`packages/shared/src/zones/plateau.ts`（純 TS、決定性）＋ `zones/index.ts`。`render/layout.ts` 改從 `@xianmi/shared` 匯入，只留渲染專用的佈局。`packages/shared/src/index.ts` 由總監加 `export * from './zones'`，**不要改**。
2. **修士戰鬥姿勢**（`render/characters.ts`，由 `CombatAnimState` 驅動）：三段普攻（斬、斬、突刺）、驚雷步、天雷引、閃避、受擊硬直、暈眩、倒地、死亡。windup 蓄勢、active 爆發、recovery 收勢。戰鬥時劍從背後入手。`hitFlash` 讓身體偏紙白。
3. **劍光**：劍尖筆刷緞帶，active 期間出現，濃墨，雷系技能加藤黃電邊，快速淡出；物件池，依畫質分級。屬於角色視覺。
4. 調光台加「姿勢輪播」模式，顯示每個動作與階段。

## 擁有的檔案

`packages/shared/src/zones/**`、`apps/client/src/render/layout.ts`、`render/characters.ts`、新增的 `render/character-*.ts`；以及前一任務的 render 輔助檔（`materials.ts`、`palette.ts`、`tsl-utils.ts` 等，匯出保持穩定）、`render/debug/lookdev.*`。
文件：`docs/tech/ink-rendering.md`（角色章節）、本交接檔。

**不可編輯**：`packages/shared/src/index.ts`（總監）、`render/enemies.ts`、`render/vfx.ts`、`render/combat-anim.ts`（契約）、`game/**`、`packages/shared/src/combat/**`（戰鬥 #1）。

## 已完成

- **第 1 項 zones**：`packages/shared/src/zones/plateau.ts`（＋ `exact-math.ts`、`index.ts`、`plateau.test.ts` 6 項測試通過）。
  - 匯出：`CLEAR_RADIUS`、`WALK_EDGE_MARGIN`（0.6 m）、`rimRadius(θ)`、`rimDistance(x,z)`（徑向，崖緣內為正）、`walkableDistance(x,z)`（近似歐氏距離到可行走邊界，內正外負）、`PLATEAU_WALKABLE = { distanceToEdge }`（可直接傳給 `CombatWorldOptions.walkable`）、`STREAM_ORIGIN`、`STREAM_DIR`、`STREAM`、`LAKE`、`streamCoords`、`waterDistance`、`isLand(x,z,margin=2)`。
  - **只用 IEEE 精確運算**（+ − × ÷ sqrt floor）：sin 用多項式（`exactSin`，誤差 < 1e-9），角度用方向向量的複數乘冪而非 atan2，相位常數寫成字面值 → 各 JS 引擎結果位元相同（與 `movement.ts` 的決定性規則一致）。
  - 崖緣北拉形狀由 `north^1.4` 改為 `north·√north`（精確運算）；實測佈局與三角形數完全不變。
  - `render/layout.ts` 只剩 `GROUND_EXTENT`；`terrain.ts`、`flora.ts`、`atmosphere.ts` 改從 `@xianmi/shared` 匯入；`terrain.ts` 的 TSL 鏡像同步改為 `north·√north`、`STREAM.widthPhase`。

## 進行中

- 無（已移交技術美術 #2）。

## 下一步（技術美術 #2）

- 把 `character-pose.ts` / `character-trail.ts` 接進 `characters.ts`，調整數值，做調光台姿勢對照表。

## 注意事項（坑）

- 技能時序（tick，30 Hz）在 `packages/shared/src/combat/skills.ts`：`activeFromTick`、`recoveryFromTick`、`durationTicks`。姿勢依 `skillPhase` ＋ `actionTime` 對齊命中幀。
- `game/entities.ts` 每幀把 `CombatAnimState`（`CharacterAnimState` 的超集合）傳給 `visual.update`；`dt` 已乘上 hitstop 縮放，`actionTime` 在 hitstop 期間凍結。
- 死亡時 `action = 'dead'`，`actionTime` 為死亡後經過秒數。
