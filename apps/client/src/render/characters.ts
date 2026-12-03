// Character visuals. Owner: technical artist #2 (creatures). See docs/tech/creatures.md §5.
// CONTRACT: `createCultivator` + `CharacterVisual` + `CharacterAnimState` are consumed by main.ts and game/.
import { Group } from 'three/webgpu';
import { createProceduralCultivator, disposeProceduralAssets } from './character-procedural';
import { createSkinnedCultivator } from './character-skinned';
import { disposeCultivatorTemplate, loadCultivatorTemplate } from './character-skinned-assets';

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

export function createCultivator(): CharacterVisual {
  const root = new Group();
  root.name = 'cultivator';
  let impl = createProceduralCultivator();
  root.add(impl.root);
  const last: CharacterAnimState = { speed01: 0, flying: false };
  let disposed = false;

  loadCultivatorTemplate()
    .then((tpl) => {
      if (disposed) return;
      const next = createSkinnedCultivator(tpl);
      impl.dispose();
      impl.root.removeFromParent();
      impl = next;
      root.add(next.root);
      next.update(0, last);
    })
    .catch((err: unknown) => {
      console.warn('[characters] skinned cultivator unavailable, keeping the procedural one', err);
    });

  return {
    root,
    update: (dt, anim) => {
      Object.assign(last, anim);
      impl.update(dt, anim);
    },
    dispose: () => {
      disposed = true;
      impl.dispose();
      impl.root.removeFromParent();
    },
  };
}

/** Free the shared cultivator assets. Only call once every cultivator visual has been disposed. */
export function disposeCharacterAssets(): void {
  disposeProceduralAssets();
  disposeCultivatorTemplate();
}
