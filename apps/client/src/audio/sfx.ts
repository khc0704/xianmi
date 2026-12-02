import type { CombatEvent, EntityId } from '@xianmi/shared';

export interface SfxContext {
  listener: { x: number; z: number };
  positionOf(id: EntityId): { x: number; z: number } | undefined;
}

export interface Sfx {
  unlock(): void;
  onEvents(events: readonly CombatEvent[], ctx: SfxContext): void;
  setMuted(muted: boolean): void;
  readonly muted: boolean;
}

export function createSfx(): Sfx {
  let muted = false;
  return {
    unlock: () => {},
    onEvents: () => {},
    setMuted: (m) => {
      muted = m;
    },
    get muted() {
      return muted;
    },
  };
}
