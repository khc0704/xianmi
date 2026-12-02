# 移動模擬（`packages/shared/src/movement.ts`）

> 負責：客戶端 #1。客戶端預測與伺服器權威共用同一份程式碼；必須純粹、可重現（不碰 DOM、three.js、`Date`、`Math.random`）。

## 模型

- 世界在 XZ 平面上模擬（2.5D）。高度不是物理：地面模式高度為 0，御劍飛行是一個「高度狀態」，伺服器用簡單的上下界就能驗證。
- 模式：`ground`（步行）→ `takeoff`（召劍、升空中）→ `flight`（巡航於 `MOVEMENT.flightAltitude`）→ `landing`（降落，觸地後回到 `ground`）。
  除了 `ground` 以外都算「劍在腳下」（`isAirborne`）。切換是邊緣觸發，且在過渡中途可反轉。
- `facing`：繞 +Y 的弧度，0 朝 +Z，正規化到 [-π, π)。
- `vy` 只在升空/降落時不為 0；`modeTime` 是目前模式已持續的秒數。

## 可重現性

- 位置、速度、高度只經過 IEEE 精確運算（+ − × ÷、`Math.sqrt`、`Math.floor`、比較），所以任何 JS 引擎結果都逐位元相同。
- `facing` 用到 `Math.atan2`，規格允許近似：同一引擎上逐位元相同（客戶端預測 vs. 重播、伺服器 vs. 伺服器），
  跨引擎最後一個 ulp 可能不同。狀態中沒有任何值依賴 `facing`，所以這個差異永遠不會回饋到位置。

## 手感與數值理由（數值本身以 `MOVEMENT` 為準）

- 地面加速幾乎瞬間（動作遊戲手感）；減速/轉向/反向用更強的 `groundDecel`，轉身才會俐落。
  沿著目前方向加速（或從靜止起步）用 `accel`，減速、急轉、反向用 `decel`。
- 升空有 `takeoffWindup`（召劍預備動作）才離地；只有從地面起飛才有，降落途中反悔會立刻爬升。
- 升降曲線：以 `climbAccel` 加速、`climbRate` 巡航，煞車力道是加速的 `CLIMB_BRAKE_FACTOR`（0.8），保證曲線追得上、不衝過頭。
- 速度上限 `maxPlanarSpeed(altitude)`：地面速度與飛行速度依高度線性混合，起降時速度平順變化。
  降落時上限隨高度縮小，每步最後做硬性截斷，讓伺服器的上限檢查是精確的。
- 輸入長度小於 `FACING_DEADZONE`（1e-3）不改變朝向；朝向以 `groundTurnRate` / `flightTurnRate` 限速轉動。
- 單步時間超過 `maxStepDt` 會被截斷：呼叫端卡頓不能讓角色瞬移。

## 防作弊掛勾（docs/architecture.md §7.2/§7.3）

- `sanitizeMovementInput`：非有限值變 0；方向長度截到 1（先以最大分量預先縮放，`x*x + z*z` 對極大有限值也不會溢位）；只有字面上的 `true` 才算切換。
- `isWithinMovementBounds`：`stepMovement` 產生的每個狀態都滿足它，含小量浮點容差。
- `maxPlanarSpeed`：伺服器據此驗證速度。
