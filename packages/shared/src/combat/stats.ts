import { MOVEMENT } from '../movement';
import type { CombatButton, EntityKind, HitWeight, SkillId } from './types';

const HITSTUN_TICKS: Readonly<Record<HitWeight, number>> = {
  light: 6,
  medium: 10,
  heavy: 15,
  burst: 15,
};

export const COMBAT = {
  tickRate: MOVEMENT.tickRate,
  inputBufferTicks: 5,
  autoAimRange: 9,
  autoAimConeCos: 0.5,
  autoAimAnyDirectionRange: 6,
  autoAimOffConePenalty: 2,
  maxThunderMarks: 3,
  thunderMarkDurationTicks: 150,
  burstPowerPerStack: 0.8,
  burstPoiseDamagePerStack: 30,
  burstStunBaseTicks: 12,
  burstStunTicksPerStack: 6,
  eliteStunScale: 0.6,
  hitstunTicks: HITSTUN_TICKS,
  knockbackTicks: 6,
  corpseTicks: 30,
  maxHittableAltitude: 1,
  damageVariance: 0.05,
  critMultiplier: 1.5,
  knockdownDamageTakenScale: 1.2,
  maxRootMotionSpeed: 40,
  moveSpeedThreshold: 0.25,
  walkableEdgeMargin: 0.5,
  bodyPushMaxPerTick: 0.2,
  maxRewindTicks: 12,
  pvpDamageScale: 0.5,
  pvpStunDiminishWindowTicks: 300,
  pvpStunImmuneAfterRepeats: 3,
} as const;

export const WEIGHT_RANK: Readonly<Record<HitWeight, number>> = {
  light: 0,
  medium: 1,
  heavy: 2,
  burst: 3,
};

export interface AiAttack {
  readonly slot: CombatButton;
  readonly pickWeight: number;
}

export interface EntityStats {
  readonly maxHp: number;
  readonly attack: number;
  readonly critChance: number;
  readonly bodyRadius: number;
  readonly weight: number;
  readonly maxPoise: number;
  readonly poiseRegenDelayTicks: number;
  readonly poiseRegenPerTick: number;
  readonly knockdownTicks: number;
  readonly staggeredFromWeight: HitWeight;
  readonly knockbackScale: number;
  readonly kit: Readonly<Partial<Record<CombatButton, SkillId>>>;
  readonly aiMoveInputScale: number;
  readonly aiAggroRange: number;
  readonly aiAttackRange: number;
  readonly aiAttacks: readonly AiAttack[];
  readonly aiRecoverTicks: readonly [min: number, max: number];
}

export const ENTITY_STATS: Readonly<Record<EntityKind, EntityStats>> = {
  cultivator: {
    maxHp: 1000,
    attack: 100,
    critChance: 0.15,
    bodyRadius: 0.5,
    weight: 1,
    maxPoise: 0,
    poiseRegenDelayTicks: 0,
    poiseRegenPerTick: 0,
    knockdownTicks: 0,
    staggeredFromWeight: 'medium',
    knockbackScale: 1,
    kit: {
      attack: 'sword.basic1',
      skill1: 'thunder.dashSlash',
      skill2: 'thunder.heavenCall',
      dodge: 'move.dodge',
    },
    aiMoveInputScale: 1,
    aiAggroRange: 0,
    aiAttackRange: 0,
    aiAttacks: [],
    aiRecoverTicks: [0, 0],
  },
  inkling: {
    maxHp: 160,
    attack: 40,
    critChance: 0,
    bodyRadius: 0.45,
    weight: 0.5,
    maxPoise: 0,
    poiseRegenDelayTicks: 0,
    poiseRegenPerTick: 0,
    knockdownTicks: 0,
    staggeredFromWeight: 'light',
    knockbackScale: 1.2,
    kit: { attack: 'inkling.bite' },
    aiMoveInputScale: 0.62,
    aiAggroRange: 20,
    aiAttackRange: 2.2,
    aiAttacks: [{ slot: 'attack', pickWeight: 1 }],
    aiRecoverTicks: [12, 36],
  },
  stoneGolem: {
    maxHp: 2400,
    attack: 60,
    critChance: 0,
    bodyRadius: 1.2,
    weight: Infinity,
    maxPoise: 300,
    poiseRegenDelayTicks: 90,
    poiseRegenPerTick: 2,
    knockdownTicks: 75,
    staggeredFromWeight: 'heavy',
    knockbackScale: 0.4,
    kit: { attack: 'golem.sweep', skill1: 'golem.slam' },
    aiMoveInputScale: 0.32,
    aiAggroRange: 24,
    aiAttackRange: 3.4,
    aiAttacks: [
      { slot: 'attack', pickWeight: 0.55 },
      { slot: 'skill1', pickWeight: 0.45 },
    ],
    aiRecoverTicks: [15, 40],
  },
};
