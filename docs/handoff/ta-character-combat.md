# 交接：場地資料進 shared、修士戰鬥姿勢、劍光（技術美術 #1，M1）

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

- （進行中，見下）

## 進行中

- 第 1 項：zones。

## 下一步

- 第 2、3、4 項。

## 注意事項（坑）

- 技能時序（tick，30 Hz）在 `packages/shared/src/combat/skills.ts`：`activeFromTick`、`recoveryFromTick`、`durationTicks`。姿勢依 `skillPhase` ＋ `actionTime` 對齊命中幀。
- `game/entities.ts` 每幀把 `CombatAnimState`（`CharacterAnimState` 的超集合）傳給 `visual.update`；`dt` 已乘上 hitstop 縮放，`actionTime` 在 hitstop 期間凍結。
- 死亡時 `action = 'dead'`，`actionTime` 為死亡後經過秒數。
