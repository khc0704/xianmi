# CLAUDE.md — 仙覓 (Xianmi)

2.5D ink-wash (水墨) xianxia MMORPG + PvP for desktop and mobile browsers. Read `docs/` before working:
`docs/vision.md` (what), `docs/architecture.md` (how), `docs/art-direction.md`, `docs/roadmap.md`
(current milestone + acceptance criteria), `docs/combat.md` (combat design), `docs/decisions.md`
(decision log — append, never rewrite).

## Roles

- **Owner / producer (監製)**: sets direction and reviews. Does not write the code.
- **Claude (總監 / lead engineer)**: owns architecture and integration; splits work into tasks, dispatches
  subagents as team members (technical artist, client engineer, backend engineer, …), reviews their
  output, and reports to the owner at each milestone. New decisions go into `docs/decisions.md`.

## Conventions

- Language: docs, commit messages and PR descriptions in 繁體中文; code, identifiers and code comments in English.
  Player-facing text goes through i18n (zh-Hant + en) once the i18n layer exists — no hard-coded UI strings in game logic.
- three.js: import from `three/webgpu` and `three/tsl` only, never bare `three` (avoids two copies of three.js).
  Check APIs against `node_modules/three/src` for the installed version (r187) instead of memory — e.g.
  `PostProcessing` was renamed `RenderPipeline` in r183.
- `packages/shared` must stay pure and deterministic: no DOM, no three.js, no `Date`, no `Math.random`.
  The server will run this code as the authority.
- The server is authoritative for every number that matters (damage, drops, currency, cooldowns).
  The client only sends inputs. Never design a feature that trusts a client-reported result.
- Do not add dependencies without the director's approval; record why in `docs/decisions.md`.

## Module ownership (apps/client)

Cross-module calls go through the exported contracts at the top of each file. Changing a contract is a
director decision; adding optional fields/methods is fine.

| Path | Owner |
|---|---|
| `src/main.ts`, configs, `docs/` | director |
| `src/render/**` | technical artist |
| `src/game/**`, `src/input/**`, `src/ui/**`, `src/platform/**`, `packages/shared/**` | client/gameplay engineer |

## Commands

```bash
pnpm install
pnpm dev              # client dev server (Vite)
pnpm typecheck
pnpm test             # vitest
pnpm build
node scripts/screenshot.mjs "http://localhost:5173/?backend=webgl2" screenshots/x.png [--mobile] [--keys=KeyW:800,KeyF:100]
```

URL flags: `?backend=webgl2` forces the WebGL2 fallback, `?quality=low|medium|high` overrides the tier.
In the cloud dev container headless Chromium cannot render WebGPU (instance dropped) — always screenshot with
`?backend=webgl2`, and keep render code backend-agnostic (TSL) so the WebGPU path works on real devices.
`screenshots/` is gitignored.

The GitHub repository uses the **SHA-256** object format; a local repo must be SHA-256 too
(`git init --object-format=sha256`) or pushes fail with "receiving end does not support this repository's hash algorithm".
