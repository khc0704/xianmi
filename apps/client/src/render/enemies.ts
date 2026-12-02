// Enemy visuals. Owner: technical artist #2 (enemies). CONTRACT: `createEnemyVisual` (consumed by game/).
// Concepts, tuning knobs and costs: docs/tech/enemies.md.
import type { EnemyKind } from '@xianmi/shared';
import type { CharacterVisual } from './characters';
import { createInkling, disposeInklingAssets } from './enemy-inkling';

/**
 * Enemy visual for `kind`: feet at the origin, facing +Z. `update` expects a CombatAnimState
 * (combat-anim.ts); a plain CharacterAnimState also works (idle / move only).
 * Geometry and materials are shared per kind; `dispose` frees only per-instance data.
 */
export function createEnemyVisual(kind: EnemyKind): CharacterVisual {
  switch (kind) {
    case 'inkling':
    default:
      return createInkling();
  }
}

/** Free the shared per-kind assets. Only call once every enemy visual has been disposed. */
export function disposeEnemyAssets(): void {
  disposeInklingAssets();
}
