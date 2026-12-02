# 仙覓 Xianmi

寫實光影、明亮仙氣的 2.5D 東方修仙 MMORPG + PvP 網頁遊戲（桌機 + 手機瀏覽器）。

- 遊戲願景：[docs/vision.md](docs/vision.md)
- 技術架構：[docs/architecture.md](docs/architecture.md)
- 美術方向：[docs/art-direction.md](docs/art-direction.md)
- 開發路線：[docs/roadmap.md](docs/roadmap.md)
- 決策紀錄：[docs/decisions.md](docs/decisions.md)

## 開發

需要 Node.js 22+ 與 pnpm 10。

```bash
pnpm install
pnpm dev
```

開啟終端機顯示的網址。操作：WASD / 方向鍵移動，F 御劍起飛 / 降落；手機為虛擬搖桿與按鈕。

除錯參數：`?backend=webgl2`（強制 WebGL2）、`?quality=low|medium|high`（畫質）。

```bash
pnpm typecheck
pnpm test
pnpm build
```
