// Character visuals (placeholder procedural models until real assets exist).
// Owner: technical artist (render team).
// CONTRACT: `createCultivator` + `CharacterVisual` are consumed by main.ts and game/.
import { BoxGeometry, Group, Mesh, MeshStandardMaterial } from 'three/webgpu';

export interface CharacterAnimState {
  /** 0 = idle, 1 = full speed of the current movement mode. */
  speed01: number;
  /** True while in flight (御劍) mode; the model should show the flying sword under its feet. */
  flying: boolean;
}

export interface CharacterVisual {
  /** Root object. game/ sets its position (feet at origin) and rotation.y (facing). */
  readonly root: Group;
  update(dt: number, anim: CharacterAnimState): void;
  dispose(): void;
}

/** STUB — a box. */
export function createCultivator(): CharacterVisual {
  const root = new Group();
  const body = new Mesh(
    new BoxGeometry(0.6, 1.8, 0.4),
    new MeshStandardMaterial({ color: '#2b2620' }),
  );
  body.position.y = 0.9;
  root.add(body);
  return {
    root,
    update: () => {},
    dispose: () => {
      body.geometry.dispose();
      (body.material as MeshStandardMaterial).dispose();
    },
  };
}
