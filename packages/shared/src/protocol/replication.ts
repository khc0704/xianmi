import {
  COMBAT,
  SKILLS,
  skillPhaseAt,
  type CombatButton,
  type CombatEntityView,
  type CombatEvent,
  type EntityId,
  type GroundShape,
  type SkillDef,
} from '../combat';
import {
  COMBAT_BUTTONS,
  VIEW_PRECISION,
  quantize,
  type CombatView,
  type Cooldowns,
  type NetEvent,
  type SelfView,
  type WireTelegraph,
} from './messages';

const TICK_RATE = COMBAT.tickRate;

export function knownSkill(id: string | undefined): SkillDef | undefined {
  return id !== undefined && Object.hasOwn(SKILLS, id) ? SKILLS[id] : undefined;
}

export function quantizeShape(s: GroundShape): GroundShape {
  const x = quantize(s.x, VIEW_PRECISION.position);
  const z = quantize(s.z, VIEW_PRECISION.position);
  const d = VIEW_PRECISION.distance;
  const a = VIEW_PRECISION.shapeAngle;
  switch (s.kind) {
    case 'circle':
      return { kind: 'circle', x, z, radius: quantize(s.radius, d) };
    case 'arc':
      return { kind: 'arc', x, z, facing: quantize(s.facing, a), radius: quantize(s.radius, d), angle: quantize(s.angle, a) };
    case 'rect':
      return {
        kind: 'rect',
        x,
        z,
        facing: quantize(s.facing, a),
        length: quantize(s.length, d),
        width: quantize(s.width, d),
      };
  }
}

export function shapesEqual(a: GroundShape, b: GroundShape): boolean {
  if (a.kind !== b.kind || a.x !== b.x || a.z !== b.z) return false;
  switch (a.kind) {
    case 'circle':
      return a.radius === (b as typeof a).radius;
    case 'arc': {
      const o = b as typeof a;
      return a.facing === o.facing && a.radius === o.radius && a.angle === o.angle;
    }
    case 'rect': {
      const o = b as typeof a;
      return a.facing === o.facing && a.length === o.length && a.width === o.width;
    }
  }
}

function actionTicks(v: CombatEntityView): number {
  return Math.round(v.actionTime * TICK_RATE);
}

function wireTelegraph(v: CombatEntityView): WireTelegraph | undefined {
  const t = v.telegraph;
  return t ? { shape: quantizeShape(t.shape), ticks: Math.round(t.total * TICK_RATE) } : undefined;
}

export function combatViewOf(h: number, v: CombatEntityView, tick: number): CombatView {
  const telegraph = wireTelegraph(v);
  return {
    h,
    hp: v.hp,
    maxHp: v.maxHp,
    action: v.action,
    ...(v.skillId !== undefined ? { skillId: v.skillId } : {}),
    as: tick - actionTicks(v),
    marks: v.thunderMarks,
    ...(v.poise !== undefined ? { poise: quantize(v.poise, VIEW_PRECISION.poise) } : {}),
    ...(v.maxPoise !== undefined ? { maxPoise: v.maxPoise } : {}),
    ...(telegraph ? { telegraph } : {}),
  };
}

export function combatViewsEqual(a: CombatView, b: CombatView): boolean {
  if (
    a.hp !== b.hp ||
    a.maxHp !== b.maxHp ||
    a.action !== b.action ||
    a.skillId !== b.skillId ||
    a.as !== b.as ||
    a.marks !== b.marks ||
    a.poise !== b.poise ||
    a.maxPoise !== b.maxPoise
  ) {
    return false;
  }
  const ta = a.telegraph;
  const tb = b.telegraph;
  if (!ta || !tb) return ta === tb;
  return ta.ticks === tb.ticks && shapesEqual(ta.shape, tb.shape);
}

export function cooldownTicks(v: CombatEntityView): Cooldowns {
  const cd = v.cooldowns;
  const out = {} as Record<CombatButton, number>;
  for (const b of COMBAT_BUTTONS) out[b] = Math.round((cd?.[b] ?? 0) * TICK_RATE);
  return out;
}

export function selfViewOf(h: number, v: CombatEntityView, tick: number): SelfView {
  return { state: v.movement, combat: combatViewOf(h, v, tick), cooldowns: cooldownTicks(v) };
}

export type CombatFields = Pick<
  CombatEntityView,
  | 'hp'
  | 'maxHp'
  | 'action'
  | 'skillId'
  | 'skillPhase'
  | 'actionTime'
  | 'thunderMarks'
  | 'poise'
  | 'maxPoise'
  | 'invulnerable'
  | 'telegraph'
>;

export function combatFieldsAt(c: CombatView, tick: number): CombatFields {
  const ticksIn = Math.max(0, tick - c.as);
  const st = Math.floor(ticksIn);
  const skill = knownSkill(c.skillId);
  const iframes = skill?.iframeTicks;
  const tg = c.telegraph;
  const remaining = tg ? (tg.ticks - ticksIn) / TICK_RATE : 0;
  const out: CombatFields = {
    hp: c.hp,
    maxHp: c.maxHp,
    action: c.action,
    actionTime: ticksIn / TICK_RATE,
    thunderMarks: c.marks,
    invulnerable: iframes !== undefined && st >= iframes[0] && st < iframes[1],
  };
  if (skill) {
    out.skillId = skill.id;
    out.skillPhase = skillPhaseAt(skill, st);
  }
  if (c.poise !== undefined) out.poise = c.poise;
  if (c.maxPoise !== undefined) out.maxPoise = c.maxPoise;
  if (tg && remaining > 0) {
    out.telegraph = { shape: tg.shape, remaining, total: tg.ticks / TICK_RATE };
  }
  return out;
}

export function cooldownSecondsAt(cd: Cooldowns, ticksSince: number): Record<CombatButton, number> {
  const out = {} as Record<CombatButton, number>;
  for (const b of COMBAT_BUTTONS) out[b] = Math.max(0, cd[b] - ticksSince) / TICK_RATE;
  return out;
}

const P = VIEW_PRECISION.position;
const DIR = VIEW_PRECISION.direction;

export function toNetEvent(e: CombatEvent, handleOf: (id: EntityId) => number, tickOffset: number): NetEvent {
  const tick = e.tick + tickOffset;
  switch (e.type) {
    case 'spawn':
      return { type: 'spawn', tick, h: handleOf(e.id), kind: e.kind, x: quantize(e.x, P), z: quantize(e.z, P) };
    case 'skillStart':
      return {
        type: 'skillStart',
        tick,
        caster: handleOf(e.caster),
        skillId: e.skillId,
        x: quantize(e.x, P),
        z: quantize(e.z, P),
        facing: quantize(e.facing, DIR),
      };
    case 'hit':
      return {
        type: 'hit',
        tick,
        attacker: handleOf(e.attacker),
        target: handleOf(e.target),
        skillId: e.skillId,
        damage: e.damage,
        crit: e.crit,
        element: e.element,
        weight: e.weight,
        x: quantize(e.x, P),
        z: quantize(e.z, P),
        dirX: quantize(e.dirX, DIR),
        dirZ: quantize(e.dirZ, DIR),
        knockback: quantize(e.knockback, VIEW_PRECISION.distance),
      };
    case 'evade':
      return { type: 'evade', tick, target: handleOf(e.target), attacker: handleOf(e.attacker) };
    case 'thunderMark':
      return { type: 'thunderMark', tick, target: handleOf(e.target), stacks: e.stacks };
    case 'thunderBurst':
      return {
        type: 'thunderBurst',
        tick,
        target: handleOf(e.target),
        attacker: handleOf(e.attacker),
        damage: e.damage,
        x: quantize(e.x, P),
        z: quantize(e.z, P),
      };
    case 'stun':
      return { type: 'stun', tick, target: handleOf(e.target), ticks: Math.round(e.duration * TICK_RATE) };
    case 'poiseBreak':
      return { type: 'poiseBreak', tick, target: handleOf(e.target) };
    case 'telegraph':
      return {
        type: 'telegraph',
        tick,
        caster: handleOf(e.caster),
        shape: quantizeShape(e.shape),
        ticks: Math.round(e.duration * TICK_RATE),
      };
    case 'death':
      return { type: 'death', tick, target: handleOf(e.target), kind: e.kind, x: quantize(e.x, P), z: quantize(e.z, P) };
  }
}

export function fromNetEvent(e: NetEvent, idOf: (h: number) => EntityId): CombatEvent {
  const tick = e.tick;
  switch (e.type) {
    case 'spawn':
      return { type: 'spawn', tick, id: idOf(e.h), kind: e.kind, x: e.x, z: e.z };
    case 'skillStart':
      return { type: 'skillStart', tick, caster: idOf(e.caster), skillId: e.skillId, x: e.x, z: e.z, facing: e.facing };
    case 'hit':
      return {
        type: 'hit',
        tick,
        attacker: idOf(e.attacker),
        target: idOf(e.target),
        skillId: e.skillId,
        damage: e.damage,
        crit: e.crit,
        element: e.element,
        weight: e.weight,
        x: e.x,
        z: e.z,
        dirX: e.dirX,
        dirZ: e.dirZ,
        knockback: e.knockback,
      };
    case 'evade':
      return { type: 'evade', tick, target: idOf(e.target), attacker: idOf(e.attacker) };
    case 'thunderMark':
      return { type: 'thunderMark', tick, target: idOf(e.target), stacks: e.stacks };
    case 'thunderBurst':
      return { type: 'thunderBurst', tick, target: idOf(e.target), attacker: idOf(e.attacker), damage: e.damage, x: e.x, z: e.z };
    case 'stun':
      return { type: 'stun', tick, target: idOf(e.target), duration: e.ticks / TICK_RATE };
    case 'poiseBreak':
      return { type: 'poiseBreak', tick, target: idOf(e.target) };
    case 'telegraph':
      return { type: 'telegraph', tick, caster: idOf(e.caster), shape: e.shape, duration: e.ticks / TICK_RATE };
    case 'death':
      return { type: 'death', tick, target: idOf(e.target), kind: e.kind, x: e.x, z: e.z };
  }
}

export function netEventHandles(e: NetEvent): readonly number[] {
  switch (e.type) {
    case 'spawn':
      return [e.h];
    case 'skillStart':
    case 'telegraph':
      return [e.caster];
    case 'hit':
    case 'evade':
    case 'thunderBurst':
      return [e.attacker, e.target];
    case 'thunderMark':
    case 'stun':
    case 'poiseBreak':
    case 'death':
      return [e.target];
  }
}

export function netEventPosition(e: NetEvent): { x: number; z: number } | undefined {
  switch (e.type) {
    case 'spawn':
    case 'skillStart':
    case 'hit':
    case 'thunderBurst':
    case 'death':
      return { x: e.x, z: e.z };
    case 'telegraph':
      return { x: e.shape.x, z: e.shape.z };
    default:
      return undefined;
  }
}
