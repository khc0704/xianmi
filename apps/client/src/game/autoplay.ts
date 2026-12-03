import {
  createAutoplay,
  getEntity,
  type Autoplay,
  type CombatEvent,
  type CombatInput,
  type CombatWorld,
  type EntityId,
} from '@xianmi/shared';

export const LOCAL_AUTOPLAY_LEASH = 20;

export function isManualControl(input: CombatInput): boolean {
  const { move, pressed } = input;
  return (
    move.moveX !== 0 ||
    move.moveZ !== 0 ||
    move.toggleFlight ||
    Object.values(pressed).some((down) => down === true)
  );
}

export class LocalAutoplay {
  private controller: Autoplay | undefined;

  constructor(private readonly leashRadius = LOCAL_AUTOPLAY_LEASH) {}

  get on(): boolean {
    return this.controller !== undefined;
  }

  start(world: CombatWorld, playerId: EntityId): boolean {
    const player = getEntity(world, playerId);
    if (!player || player.action === 'dead') return false;
    this.controller ??= createAutoplay({
      anchor: { x: player.movement.x, z: player.movement.z },
      leashRadius: this.leashRadius,
    });
    return true;
  }

  stop(): void {
    this.controller = undefined;
  }

  input(world: CombatWorld, playerId: EntityId, manual: CombatInput): CombatInput {
    if (this.controller && isManualControl(manual)) this.stop();
    return this.controller ? this.controller.decide(world, playerId) : manual;
  }

  onEvents(events: readonly CombatEvent[], playerId: EntityId): void {
    if (events.some((e) => e.type === 'death' && e.target === playerId)) this.stop();
  }
}
