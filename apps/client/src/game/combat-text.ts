import type { CombatEvent, EntityId } from '@xianmi/shared';
import type { FloatStyle } from '../ui/damage-numbers';
import { t } from '../ui/strings';

export interface CombatText {
  target: EntityId;
  x?: number;
  z?: number;
  style: FloatStyle;
  text: string;
  caption?: string;
}

const damageText = (damage: number) => String(Math.max(1, Math.round(damage)));

export function combatTexts(
  events: readonly CombatEvent[],
  playerId: EntityId | undefined,
): CombatText[] {
  const out: CombatText[] = [];
  for (const e of events) {
    switch (e.type) {
      case 'hit': {
        if (!(e.damage > 0)) break;
        const style: FloatStyle =
          e.target === playerId
            ? 'hurt'
            : e.crit
              ? 'crit'
              : e.element === 'thunder'
                ? 'thunder'
                : e.weight === 'heavy' || e.weight === 'burst'
                  ? 'heavy'
                  : 'normal';
        out.push({ target: e.target, x: e.x, z: e.z, style, text: damageText(e.damage) });
        break;
      }
      case 'thunderBurst':
        out.push({
          target: e.target,
          x: e.x,
          z: e.z,
          style: e.target === playerId ? 'hurt' : 'burst',
          text: damageText(e.damage),
          caption: t('thunderBurst'),
        });
        break;
      case 'poiseBreak':
        out.push({ target: e.target, style: 'break', text: t('poiseBreak') });
        break;
      case 'evade':
        out.push({ target: e.target, style: 'evade', text: t('evade') });
        break;
      case 'stun':
        out.push({ target: e.target, style: 'stun', text: t('stun') });
        break;
      default:
        break;
    }
  }
  return out;
}
