# 交接：怪物外觀與動畫（技術美術 #2，M1）

> 接手者先讀本檔，再讀 `docs/tech/enemies.md`（概念與調參）。

## 目標

實作 `createEnemyVisual(kind)`（`render/enemies.ts` 契約），讓小墨妖與石魈在 50° 俯角、20 m 鏡頭下一眼可辨、
有水墨感，並依 `CombatAnimState`（動作、技能階段、受擊閃白、雷印、血量）做出姿勢與動畫。

## 擁有的檔案

- `apps/client/src/render/enemies.ts`、`apps/client/src/render/enemy-*.ts`
- `apps/client/lab/enemies.html`、`apps/client/src/render/lab/enemies-lab.ts`（開發用調台）
- `docs/tech/enemies.md`、`docs/handoff/ta-enemies.md`

## 已完成

- （剛開始）讀完文件與 TA #1 的材質 / 色票 / 幾何工具、戰鬥型別與技能資料。

## 進行中

- 設計：兩種怪物各用一個 SkinnedMesh（共用幾何與材質）＋ 一個透明特效網格（影子 + 雷印）。

## 下一步

1. 共用骨架工具與每物件 uniform（閃白、溶解、裂紋）。
2. 小墨妖、石魈模型與動畫。
3. 調台頁面與截圖迭代。

## 注意事項（坑）

- `createRenderer` 必須先於任何材質建立（`renderState.mrt`）。
- 只能從 `three/webgpu`、`three/tsl` 匯入。
- 截圖一律 `?backend=webgl2`；開發伺服器用 `--port 5203`。
