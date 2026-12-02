import type { CombatWorldOptions, EntityId, Team } from './types';

export type PvpMode = NonNullable<CombatWorldOptions['pvp']>['mode'];

export interface Combatant {
  readonly id: EntityId;
  readonly team: Team;
  readonly faction?: string | undefined;
}

export function pvpModeOf(options: CombatWorldOptions): PvpMode | undefined {
  const mode = options.pvp?.mode;
  return mode === 'duel' || mode === 'teams' ? mode : undefined;
}

export function isHostile(pvp: PvpMode | undefined, a: Combatant, b: Combatant): boolean {
  if (a.id === b.id) return false;
  if (a.team !== b.team) return true;
  if (a.team === 'enemy' || pvp === undefined) return false;
  if (pvp === 'duel') return true;
  return a.faction === undefined || a.faction !== b.faction;
}
