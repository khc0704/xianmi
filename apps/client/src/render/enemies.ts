// Enemy visuals. Owner: technical artist #2 (creatures). CONTRACT: `createEnemyVisual` (consumed by game/).
// Concepts, tuning knobs and costs: docs/tech/creatures.md.
import type { EnemyKind } from '@xianmi/shared';
import type { CharacterVisual } from './characters';
import { createGolem, disposeGolemAssets } from './enemy-golem';
import { createInkling, disposeInklingAssets } from './enemy-inkling';

/**
 * Enemy visual for `kind`: feet at the origin, facing +Z. `update` expects a CombatAnimState
 * (combat-anim.ts); a plain CharacterAnimState also works (idle / move only).
 * Geometry and materials are shared per kind; `dispose` frees only per-instance data.
 */
export function createEnemyVisual(kind: EnemyKind): CharacterVisual {
  switch (kind) {
    case 'stoneGolem':
      return createGolem();
    case 'inkling':
    default:
      return createInkling();
  }
}

/** Free the shared per-kind assets. Only call once every enemy visual has been disposed. */
export function disposeEnemyAssets(): void {
  disposeInklingAssets();
  disposeGolemAssets();
}
