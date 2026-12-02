# 交接：所有生物（技術美術 #2）— 主角修士、怪物、戰鬥姿勢、劍光

> 接手者先讀本檔，再讀 `docs/tech/creatures.md`（概念、調參、成本）。美術方向見 `docs/art-direction.md`（D-020：寫實光影的東方正面修仙，水墨已取消）。

## 目標

- 怪物（妖邪）：比明亮世界暗、帶邪氣，發光的眼睛與要害。小墨妖 → 暗影小妖；石魈 → 長青苔的青灰岩石、發光裂紋（隨 hp 增長）、崩解死亡。雷印符文（雷色 `#7f9bff`）、受擊閃白、溶解死亡。
- 主角修士：寫實比例的仙俠劍客，白／天青長袍金邊、髮冠，劍在背上、戰鬥時入手、御劍時在腳下。
- 戰鬥姿勢由 `CombatAnimState` 驅動（`render/combat-anim.ts`），技能時序取自 `packages/shared/src/combat/skills.ts`。
- 劍光：白色核心、`#7f9bff` 外緣的發光緞帶，可被 bloom，物件池化、依畫質分級。
- 效能：手機上同屏 ~40 隻小墨妖；每種怪物共用幾何與材質。

## 擁有的檔案

- `apps/client/src/render/enemies.ts`（契約 `createEnemyVisual`）、`render/enemy-*.ts`
- `apps/client/src/render/characters.ts`（契約 `createCultivator`、`CharacterVisual`、`CharacterAnimState`）、`render/character-*.ts`
- `apps/client/lab/enemies.html`、`apps/client/src/render/lab/enemies-lab.ts`（開發用調台，含自己的暫時日光與天光）
- `docs/tech/creatures.md`、本檔

不可編輯：`render/combat-anim.ts`（總監契約）、技術美術 #1 的世界檔案（renderer、scenery、materials、palette …）、#3 的 `vfx*`。

## 已完成

- 水墨版小墨妖（已作廢，但骨架、共用網格、每物件 uniform、雷印 billboard、調台的架構沿用）：
  - `enemy-rig.ts`：SkinnedMesh 骨架、兩層姿勢（平滑 + 抖動）、技能階段進度、雷印軌道狀態。
  - `enemy-geometry.ts`：帶骨骼權重的零件合併、岩塊、法線焊接。
  - 每物件資料走 `userData`（`userData('enemyFx','vec4')` 等 TSL ReferenceNode），共用材質不需複製。
  - 每隻怪物 2 個 draw call（身體 SkinnedMesh + 影子／雷印透明網格）。

## 進行中

- 轉為 PBR（`MeshStandardNodeMaterial`）：生物材質工廠、程序貼圖、調台燈光／地面／bloom。

## 下一步

1. 暗影小妖、石魈（PBR、發光要害、裂紋、溶解／崩解）。
2. 修士：新模型（SkinnedMesh）、拔劍／背劍／御劍、戰鬥姿勢、發光劍光。
3. 文件 `docs/tech/creatures.md`、`pnpm typecheck`、`pnpm build`、截圖。

## 注意事項（坑）

- `skinIndex` 必須是 `Uint32Array`：WebGL2 後端只對 32 位元整數陣列用 `vertexAttribIPointer`，Uint16 會被當 float 綁到 `uvec4` 輸入。
- `userData(key, 'vec4')` 讀的是「正在畫的物件」的 `userData[key]`；物件加入場景前一定要先設好，否則 uniform 值為 undefined。
- SkinnedMesh 要手動給 `boundingSphere`，否則第一次剔除時會用 CPU 蒙皮整個網格來算。
- 截圖一律 `?backend=webgl2`；開發伺服器 `cd apps/client && npx vite --port 5203 --strictPort --bypass-lock`（背景）。
