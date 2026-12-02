// Enemy visuals. Owner: technical artist. CONTRACT: `createEnemyVisual` (consumed by game/).
import { BoxGeometry, Group, Mesh, MeshStandardMaterial } from 'three/webgpu';
import type { EnemyKind } from '@xianmi/shared';
import type { CharacterVisual } from './characters';

/** STUB — dark boxes sized per kind. `update` receives a CombatAnimState (see combat-anim.ts). */
export function createEnemyVisual(kind: EnemyKind): CharacterVisual {
  const root = new Group();
  const big = kind === 'stoneGolem';
  const geo = new BoxGeometry(big ? 2.2 : 0.8, big ? 3 : 0.9, big ? 1.6 : 0.8);
  const mat = new MeshStandardMaterial({ color: big ? '#6b645a' : '#1a1714' });
  const body = new Mesh(geo, mat);
  body.position.y = big ? 1.5 : 0.45;
  root.add(body);
  return {
    root,
    update: () => {},
    dispose: () => {
      geo.dispose();
      mat.dispose();
    },
  };
}
