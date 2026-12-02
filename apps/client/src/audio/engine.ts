import {
  MOVEMENT,
  getSkill,
  type CombatEvent,
  type EntityId,
  type GroundShape,
  type HitWeight,
} from '@xianmi/shared';
import { clamp, type Rng, type Synth } from './dsp';
import type { Bus } from './mixer';
import {
  SWISH_PEAK,
  charge,
  dash,
  dodge,
  impact,
  markChirp,
  purify,
  stoneCrack,
  stunBuzz,
  swish,
  thunder,
  ting,
  warDrum,
} from './sounds';
import { CENTER, place, type Placement } from './spatial';
import type { SfxContext } from './sfx';
import {
  RULES,
  createVoicePool,
  type SoundKind,
  type SoundRequest,
  type VoicePool,
} from './voices';

export interface SfxEngine {
  onEvents(events: readonly CombatEvent[], ctx: SfxContext, now: number): void;
  readonly pool: VoicePool;
}

const WEIGHT_PRIORITY: Readonly<Record<HitWeight, number>> = {
  light: 0,
  medium: 1,
  heavy: 2,
  burst: 3,
};
/** Nominal dry peak of an impact per weight, for the voice pool's loudness budget. */
export const IMPACT_LEVEL: Readonly<Record<HitWeight, number>> = {
  light: 0.55,
  medium: 0.65,
  heavy: 0.7,
  burst: 0.85,
};
export const EVENT_OFFSET = { death: 0.07, stun: 0.04 } as const;
const SELF_RADIUS = 0.25;
const BIG_TELL_AREA = { min: 3, span: 20 } as const;

function shapeArea(s: GroundShape): number {
  switch (s.kind) {
    case 'circle':
      return Math.PI * s.radius ** 2;
    case 'arc':
      return 0.5 * s.radius ** 2 * s.angle;
    case 'rect':
      return s.length * s.width;
  }
}

const isBlade = (skillId: string) =>
  skillId.startsWith('sword.') || skillId === 'thunder.dashSlash';

const pitched =
  (factor: number, build: (s: Synth) => number) =>
  (s: Synth): number =>
    build({ ...s, rate: s.rate * factor });

export function createSfxEngine(
  ac: BaseAudioContext,
  bus: Bus,
  rng: Rng = Math.random,
  managed = true,
): SfxEngine {
  const pool = createVoicePool(ac, bus, rng, managed);

  return {
    pool,
    onEvents(events, ctx, now) {
      if (!events.length) return;
      const reqs: SoundRequest[] = [];
      const at = (x: number, z: number) => place(ctx.listener, x, z);
      const near = (id: EntityId): Placement => {
        const p = ctx.positionOf(id);
        return p ? at(p.x, p.z) : CENTER;
      };
      const isSelf = (id: EntityId): boolean => {
        if (ctx.self !== undefined) return id === ctx.self;
        const p = ctx.positionOf(id);
        return !!p && Math.hypot(p.x - ctx.listener.x, p.z - ctx.listener.z) < SELF_RADIUS;
      };
      const add = (
        kind: SoundKind,
        key: string,
        placement: Placement,
        build: (s: Synth) => number,
        extra: Partial<SoundRequest> = {},
      ) => {
        if (placement.gain <= 0.02) return;
        const rule = RULES[kind];
        reqs.push({
          kind,
          key,
          priority: rule.priority,
          level: rule.level,
          placement,
          delay: 0,
          gain: 1,
          build,
          ...extra,
        });
      };
      const interrupt = (id: EntityId) => {
        pool.cancelOwner(id, now);
        for (let i = reqs.length - 1; i >= 0; i--) {
          const r = reqs[i]!;
          if (r.owner === id && (r.delay > 0 || r.interruptible)) reqs.splice(i, 1);
        }
      };

      for (const e of events) {
        switch (e.type) {
          case 'skillStart': {
            interrupt(e.caster);
            const skill = getSkill(e.skillId);
            const lead = skill ? skill.activeFromTick / MOVEMENT.tickRate : 0;
            const p = at(e.x, e.z);
            const owner = e.caster;
            if (e.skillId === 'thunder.heavenCall') {
              add('charge', `charge:${owner}`, p, (s) => charge(s, lead), {
                owner,
                interruptible: true,
              });
              add('thunder', 'thunder', p, (s) => thunder(s, { big: true }), {
                owner,
                delay: lead,
              });
            } else if (e.skillId === 'thunder.dashSlash') {
              add('dash', `dash:${owner}`, p, dash, { owner });
            } else if (skill?.actionState === 'dodge') {
              add('dodge', `dodge:${owner}`, p, dodge, { owner });
            } else if (e.skillId.startsWith('sword.')) {
              const heavy = e.skillId === 'sword.basic3';
              const delay = Math.max(0, lead - SWISH_PEAK[heavy ? 'heavy' : 'light']);
              const factor = e.skillId === 'sword.basic2' ? 1.08 : 1;
              add(
                'swish',
                `swish:${owner}`,
                p,
                pitched(factor, (s) => swish(s, { heavy })),
                {
                  owner,
                  delay,
                },
              );
            }
            break;
          }
          case 'hit': {
            if (e.knockback > 0) interrupt(e.target);
            const hurt = isSelf(e.target);
            const kind = hurt ? 'hurt' : 'impact';
            const params = {
              weight: e.weight,
              element: e.element,
              crit: e.crit,
              blade: isBlade(e.skillId),
              hurt,
            };
            add(
              kind,
              hurt ? 'hurt' : `impact:${e.weight}`,
              at(e.x, e.z),
              (s) => impact(s, params),
              {
                priority: RULES[kind].priority + WEIGHT_PRIORITY[e.weight],
                level: IMPACT_LEVEL[e.weight],
                gain: e.crit ? 1.15 : 1,
              },
            );
            break;
          }
          case 'thunderBurst':
            add('burst', 'burst', at(e.x, e.z), (s) => thunder(s, { big: false }));
            break;
          case 'evade':
            add('evade', 'evade', near(e.target), ting);
            break;
          case 'stun':
            interrupt(e.target);
            add('stun', 'stun', near(e.target), (s) => stunBuzz(s, e.duration), {
              delay: EVENT_OFFSET.stun,
            });
            break;
          case 'poiseBreak':
            interrupt(e.target);
            add('stone', 'stone', near(e.target), stoneCrack);
            break;
          case 'telegraph': {
            const size = clamp((shapeArea(e.shape) - BIG_TELL_AREA.min) / BIG_TELL_AREA.span, 0, 1);
            const big = size > 0.5;
            add(
              'drum',
              big ? 'drum:big' : 'drum',
              at(e.shape.x, e.shape.z),
              (s) => warDrum(s, size),
              { priority: RULES.drum.priority + (big ? 2 : 0) },
            );
            break;
          }
          case 'death': {
            interrupt(e.target);
            const big = e.kind !== 'inkling';
            const chime = e.kind !== 'cultivator';
            add(
              'death',
              big ? 'death:big' : 'death',
              at(e.x, e.z),
              (s) => purify(s, { big, chime }),
              {
                priority: RULES.death.priority + (big ? 3 : 0),
                delay: EVENT_OFFSET.death,
              },
            );
            break;
          }
          case 'thunderMark':
            if (e.stacks === 1 || e.stacks === 2) {
              add('mark', 'mark', near(e.target), (s) => markChirp(s, e.stacks));
            }
            break;
          case 'spawn':
            break;
        }
      }
      pool.play(reqs, now);
    },
  };
}
