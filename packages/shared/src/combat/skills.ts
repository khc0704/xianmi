import type { ShapeDef } from './geometry';
import type { ElementKind, HitWeight, SkillId, SkillPhase } from './types';

export type KnockbackDir = 'radial' | 'forward' | 'side';

export interface HitboxDef {
  readonly fromTick: number;
  readonly toTick: number;
  readonly shape: ShapeDef;
  readonly power: number;
  readonly element: ElementKind;
  readonly weight: HitWeight;
  readonly knockback: number;
  readonly knockbackDir: KnockbackDir;
  readonly poiseDamage: number;
  readonly thunderMarks?: number;
  readonly detonatesThunderMarks?: boolean;
}

export interface RootMotionDef {
  readonly fromTick: number;
  readonly toTick: number;
  readonly distance: number;
}

export interface SkillDef {
  readonly id: SkillId;
  readonly actionState: 'cast' | 'dodge';
  readonly durationTicks: number;
  readonly activeFromTick: number;
  readonly recoveryFromTick: number;
  readonly cancelFromTick: number;
  readonly moveCancelFromTick: number;
  readonly cooldownTicks: number;
  readonly aimSource: 'aim' | 'movement';
  readonly hitboxes: readonly HitboxDef[];
  readonly rootMotion: readonly RootMotionDef[];
  readonly iframeTicks?: readonly [from: number, to: number];
  readonly telegraph?: ShapeDef;
  readonly comboNext?: SkillId;
  readonly comboWindowTicks?: number;
}

const deg = (d: number): number => (d * Math.PI) / 180;

const swordBasic1: SkillDef = {
  id: 'sword.basic1',
  actionState: 'cast',
  durationTicks: 16,
  activeFromTick: 4,
  recoveryFromTick: 6,
  cancelFromTick: 8,
  moveCancelFromTick: 12,
  cooldownTicks: 0,
  aimSource: 'aim',
  hitboxes: [
    {
      fromTick: 4,
      toTick: 6,
      shape: { kind: 'arc', radius: 2.4, angle: deg(150) },
      power: 1.0,
      element: 'none',
      weight: 'light',
      knockback: 0.4,
      knockbackDir: 'radial',
      poiseDamage: 15,
    },
  ],
  rootMotion: [{ fromTick: 1, toTick: 6, distance: 0.5 }],
  comboNext: 'sword.basic2',
  comboWindowTicks: 12,
};

const swordBasic2: SkillDef = {
  ...swordBasic1,
  id: 'sword.basic2',
  hitboxes: [
    {
      fromTick: 4,
      toTick: 6,
      shape: { kind: 'arc', radius: 2.5, angle: deg(160) },
      power: 1.1,
      element: 'none',
      weight: 'light',
      knockback: 0.4,
      knockbackDir: 'radial',
      poiseDamage: 15,
    },
  ],
  comboNext: 'sword.basic3',
};

const swordBasic3: SkillDef = {
  id: 'sword.basic3',
  actionState: 'cast',
  durationTicks: 24,
  activeFromTick: 6,
  recoveryFromTick: 9,
  cancelFromTick: 14,
  moveCancelFromTick: 18,
  cooldownTicks: 0,
  aimSource: 'aim',
  hitboxes: [
    {
      fromTick: 6,
      toTick: 9,
      shape: { kind: 'rect', back: 0, front: 3.4, width: 1.4 },
      power: 1.8,
      element: 'thunder',
      weight: 'medium',
      knockback: 1.6,
      knockbackDir: 'forward',
      poiseDamage: 35,
      thunderMarks: 1,
    },
  ],
  rootMotion: [{ fromTick: 3, toTick: 8, distance: 1.2 }],
};

const thunderDashSlash: SkillDef = {
  id: 'thunder.dashSlash',
  actionState: 'cast',
  durationTicks: 21,
  activeFromTick: 3,
  recoveryFromTick: 10,
  cancelFromTick: 15,
  moveCancelFromTick: 18,
  cooldownTicks: 150,
  aimSource: 'aim',
  hitboxes: [
    {
      fromTick: 3,
      toTick: 10,
      shape: { kind: 'rect', back: -0.5, front: 1.2, width: 2.0, sweep: true },
      power: 2.2,
      element: 'thunder',
      weight: 'medium',
      knockback: 1.2,
      knockbackDir: 'side',
      poiseDamage: 40,
      thunderMarks: 1,
    },
  ],
  rootMotion: [{ fromTick: 3, toTick: 9, distance: 6 }],
  iframeTicks: [3, 9],
};

const thunderHeavenCall: SkillDef = {
  id: 'thunder.heavenCall',
  actionState: 'cast',
  durationTicks: 33,
  activeFromTick: 9,
  recoveryFromTick: 11,
  cancelFromTick: 21,
  moveCancelFromTick: 27,
  cooldownTicks: 300,
  aimSource: 'aim',
  hitboxes: [
    {
      fromTick: 9,
      toTick: 11,
      shape: { kind: 'circle', radius: 5 },
      power: 3.0,
      element: 'thunder',
      weight: 'heavy',
      knockback: 2.0,
      knockbackDir: 'radial',
      poiseDamage: 80,
      detonatesThunderMarks: true,
    },
  ],
  rootMotion: [],
};

const dodge: SkillDef = {
  id: 'move.dodge',
  actionState: 'dodge',
  durationTicks: 12,
  activeFromTick: 0,
  recoveryFromTick: 8,
  cancelFromTick: 8,
  moveCancelFromTick: 10,
  cooldownTicks: 24,
  aimSource: 'movement',
  hitboxes: [],
  rootMotion: [
    { fromTick: 0, toTick: 4, distance: 2.8 },
    { fromTick: 4, toTick: 8, distance: 1.2 },
  ],
  iframeTicks: [0, 7],
};

const inklingBite: SkillDef = {
  id: 'inkling.bite',
  actionState: 'cast',
  durationTicks: 30,
  activeFromTick: 12,
  recoveryFromTick: 17,
  cancelFromTick: 30,
  moveCancelFromTick: 30,
  cooldownTicks: 40,
  aimSource: 'aim',
  hitboxes: [
    {
      fromTick: 12,
      toTick: 17,
      shape: { kind: 'rect', back: -0.3, front: 0.9, width: 1.0, sweep: true },
      power: 1.0,
      element: 'none',
      weight: 'light',
      knockback: 0.4,
      knockbackDir: 'forward',
      poiseDamage: 0,
    },
  ],
  rootMotion: [{ fromTick: 12, toTick: 16, distance: 1.2 }],
  telegraph: { kind: 'rect', back: -0.3, front: 2.1, width: 1.0 },
};

const golemSweepShape: ShapeDef = { kind: 'arc', radius: 3.8, angle: deg(210) };

const golemSweep: SkillDef = {
  id: 'golem.sweep',
  actionState: 'cast',
  durationTicks: 42,
  activeFromTick: 20,
  recoveryFromTick: 23,
  cancelFromTick: 42,
  moveCancelFromTick: 42,
  cooldownTicks: 90,
  aimSource: 'aim',
  hitboxes: [
    {
      fromTick: 20,
      toTick: 23,
      shape: golemSweepShape,
      power: 2.0,
      element: 'earth',
      weight: 'medium',
      knockback: 2.0,
      knockbackDir: 'radial',
      poiseDamage: 0,
    },
  ],
  rootMotion: [],
  telegraph: golemSweepShape,
};

const golemSlamShape: ShapeDef = { kind: 'circle', radius: 2.8, offset: 2.0 };

const golemSlam: SkillDef = {
  id: 'golem.slam',
  actionState: 'cast',
  durationTicks: 54,
  activeFromTick: 27,
  recoveryFromTick: 29,
  cancelFromTick: 54,
  moveCancelFromTick: 54,
  cooldownTicks: 150,
  aimSource: 'aim',
  hitboxes: [
    {
      fromTick: 27,
      toTick: 29,
      shape: golemSlamShape,
      power: 3.0,
      element: 'earth',
      weight: 'heavy',
      knockback: 3.0,
      knockbackDir: 'radial',
      poiseDamage: 0,
    },
  ],
  rootMotion: [],
  telegraph: golemSlamShape,
};

export const SKILLS: Readonly<Record<SkillId, SkillDef>> = Object.freeze(
  Object.fromEntries(
    [
      swordBasic1,
      swordBasic2,
      swordBasic3,
      thunderDashSlash,
      thunderHeavenCall,
      dodge,
      inklingBite,
      golemSweep,
      golemSlam,
    ].map((s) => [s.id, s]),
  ),
);

export function getSkill(id: SkillId): SkillDef | undefined {
  return SKILLS[id];
}

export function skillPhaseAt(skill: SkillDef, ticksSinceStart: number): SkillPhase {
  if (ticksSinceStart < skill.activeFromTick) return 'windup';
  if (ticksSinceStart < skill.recoveryFromTick) return 'active';
  return 'recovery';
}
