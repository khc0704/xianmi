import type { GroundShape } from '../combat';
import type { MovementState } from '../movement';
import {
  ACTION_STATES,
  ALL_BUTTONS,
  COMBAT_BUTTONS,
  ELEMENTS,
  ENTITY_KINDS,
  HIT_WEIGHTS,
  LIMITS,
  MOVEMENT_MODES,
  MOVEMENT_STATE_FIELDS,
  PVP_MODES,
  SHAPE_KINDS,
  TEAMS,
  type C2SMessage,
  type CombatView,
  type Cooldowns,
  type EntityEnter,
  type EntityView,
  type InputMsg,
  type MovementMode,
  type NetEvent,
  type S2CMessage,
  type SelfView,
  type UpdateRate,
  type WelcomeMsg,
} from './messages';
import { knownSkill } from './replication';

export type ValidationResult<T> = { ok: true; msg: T } | { ok: false; reason: string };

class Invalid extends Error {}

function fail(reason: string): never {
  throw new Invalid(reason);
}

type Obj = Record<string, unknown>;

function isPlainObject(v: unknown): v is Obj {
  if (typeof v !== 'object' || v === null || Array.isArray(v)) return false;
  const proto = Object.getPrototypeOf(v) as unknown;
  return proto === Object.prototype || proto === null;
}

function obj(v: unknown, what: string): Obj {
  if (!isPlainObject(v)) fail(`${what}: not an object`);
  return v;
}

function exactKeys(o: Obj, required: readonly string[], optional: readonly string[], what: string) {
  for (const k of required) if (!Object.hasOwn(o, k)) fail(`${what}: missing ${k}`);
  for (const k of Object.keys(o)) {
    if (!required.includes(k) && !optional.includes(k)) fail(`${what}: unexpected key ${k}`);
  }
}

function int(v: unknown, min: number, max: number, what: string): number {
  if (typeof v !== 'number' || !Number.isInteger(v)) fail(`${what}: not an integer`);
  if (v < min || v > max) fail(`${what}: out of range`);
  return v;
}

function num(v: unknown, min: number, max: number, what: string): number {
  if (typeof v !== 'number' || !Number.isFinite(v)) fail(`${what}: not a finite number`);
  if (v < min || v > max) fail(`${what}: out of range`);
  return v;
}

function finite(v: unknown, what: string): number {
  return num(v, -Number.MAX_VALUE, Number.MAX_VALUE, what);
}

function bool(v: unknown, what: string): boolean {
  if (typeof v !== 'boolean') fail(`${what}: not a boolean`);
  return v;
}

function str(v: unknown, maxLen: number, what: string): string {
  if (typeof v !== 'string') fail(`${what}: not a string`);
  if (v.length > maxLen) fail(`${what}: too long`);
  return v;
}

function arr(v: unknown, maxLen: number, what: string): unknown[] {
  if (!Array.isArray(v)) fail(`${what}: not an array`);
  if (v.length > maxLen) fail(`${what}: too many items`);
  return v;
}

function oneOf<T extends string>(list: readonly T[], v: unknown, what: string): T {
  if (typeof v !== 'string' || !(list as readonly string[]).includes(v)) fail(`${what}: unknown value`);
  return v as T;
}

const FORBIDDEN_NAME_CHARS = /\p{C}/u;
const HEX_TOKEN = new RegExp(`^[0-9a-f]{${LIMITS.resumeTokenLength}}$`);

export function isValidName(v: unknown): v is string {
  if (typeof v !== 'string' || v.length > LIMITS.nameMaxLength * 2) return false;
  if (v !== v.trim()) return false;
  if (FORBIDDEN_NAME_CHARS.test(v)) return false;
  const codePoints = [...v].length;
  return codePoints >= LIMITS.nameMinLength && codePoints <= LIMITS.nameMaxLength;
}

function mode(v: unknown, what: string): MovementMode {
  return oneOf(MOVEMENT_MODES, v, `${what}`);
}

const INPUT_REQUIRED = ['t', 'seq', 'mx', 'mz', 'fl'] as const;
const INPUT_OPTIONAL = ['ax', 'az', 'b', 'vt'] as const;

function checkInput(o: Obj): InputMsg {
  exactKeys(o, INPUT_REQUIRED, INPUT_OPTIONAL, 'input');
  const msg: InputMsg = {
    t: 'input',
    seq: int(o.seq, 0, LIMITS.maxSeq, 'input.seq'),
    mx: int(o.mx, -LIMITS.axisSteps, LIMITS.axisSteps, 'input.mx'),
    mz: int(o.mz, -LIMITS.axisSteps, LIMITS.axisSteps, 'input.mz'),
    fl: bool(o.fl, 'input.fl'),
  };
  const hasX = Object.hasOwn(o, 'ax');
  if (hasX !== Object.hasOwn(o, 'az')) fail('input.ax/az: must come together');
  if (hasX) {
    msg.ax = int(o.ax, -LIMITS.aimSteps, LIMITS.aimSteps, 'input.ax');
    msg.az = int(o.az, -LIMITS.aimSteps, LIMITS.aimSteps, 'input.az');
  }
  if (Object.hasOwn(o, 'b')) msg.b = int(o.b, 0, ALL_BUTTONS, 'input.b');
  if (Object.hasOwn(o, 'vt')) msg.vt = int(o.vt, 0, LIMITS.maxTick, 'input.vt');
  return msg;
}

function checkC2S(raw: unknown): C2SMessage {
  const o = obj(raw, 'message');
  switch (o.t) {
    case 'input':
      return checkInput(o);
    case 'auto':
      exactKeys(o, ['t', 'on'], [], 'auto');
      return { t: 'auto', on: bool(o.on, 'auto.on') };
    case 'ping':
      exactKeys(o, ['t', 'id', 'ct'], [], 'ping');
      return {
        t: 'ping',
        id: int(o.id, 0, LIMITS.maxPingId, 'ping.id'),
        ct: num(o.ct, -LIMITS.maxClientTimeMs, LIMITS.maxClientTimeMs, 'ping.ct'),
      };
    case 'hello': {
      exactKeys(o, ['t', 'v', 'name'], ['resume'], 'hello');
      const v = int(o.v, 0, 0xffff, 'hello.v');
      if (!isValidName(o.name)) fail('hello.name: invalid');
      const msg: C2SMessage = { t: 'hello', v, name: o.name };
      if (o.resume !== undefined) {
        const token = str(o.resume, LIMITS.resumeTokenLength, 'hello.resume');
        if (!HEX_TOKEN.test(token)) fail('hello.resume: invalid');
        msg.resume = token;
      }
      return msg;
    }
    default:
      return fail('message: unknown type');
  }
}

export function validateC2S(raw: unknown): ValidationResult<C2SMessage> {
  try {
    return { ok: true, msg: checkC2S(raw) };
  } catch (e) {
    if (e instanceof Invalid) return { ok: false, reason: e.message };
    throw e;
  }
}

export function checkMovementState(raw: unknown, what = 'state'): MovementState {
  const o = obj(raw, what);
  const out: Record<string, unknown> = {};
  for (const k of MOVEMENT_STATE_FIELDS) {
    out[k] = k === 'mode' ? mode(o[k], `${what}.mode`) : finite(o[k], `${what}.${k}`);
  }
  return out as unknown as MovementState;
}

const MAX_TICK = LIMITS.maxTick;
const MAX_STAT = 1e9;

function handle(v: unknown, what: string, allowUnknown = false): number {
  return int(v, allowUnknown ? 0 : 1, LIMITS.maxHandle, what);
}

function skillId(v: unknown, what: string): string {
  const id = str(v, 64, what);
  if (!knownSkill(id)) fail(`${what}: unknown skill`);
  return id;
}

function checkView(raw: unknown, what: string): EntityView {
  const o = obj(raw, what);
  return {
    h: handle(o.h, `${what}.h`),
    x: finite(o.x, `${what}.x`),
    z: finite(o.z, `${what}.z`),
    altitude: finite(o.altitude, `${what}.altitude`),
    facing: finite(o.facing, `${what}.facing`),
    mode: mode(o.mode, `${what}.mode`),
    vx: finite(o.vx, `${what}.vx`),
    vz: finite(o.vz, `${what}.vz`),
  };
}

function checkShape(raw: unknown, what: string): GroundShape {
  const o = obj(raw, what);
  const kind = oneOf(SHAPE_KINDS, o.kind, `${what}.kind`);
  const x = finite(o.x, `${what}.x`);
  const z = finite(o.z, `${what}.z`);
  const len = (k: string) => num(o[k], 0, 1e4, `${what}.${k}`);
  switch (kind) {
    case 'circle':
      return { kind, x, z, radius: len('radius') };
    case 'arc':
      return { kind, x, z, facing: finite(o.facing, `${what}.facing`), radius: len('radius'), angle: num(o.angle, 0, 2 * Math.PI + 1e-3, `${what}.angle`) };
    case 'rect':
      return { kind, x, z, facing: finite(o.facing, `${what}.facing`), length: len('length'), width: len('width') };
  }
}

function checkCombatView(raw: unknown, what: string): CombatView {
  const o = obj(raw, what);
  const out: {
    -readonly [K in keyof CombatView]: CombatView[K];
  } = {
    h: handle(o.h, `${what}.h`),
    hp: num(o.hp, 0, MAX_STAT, `${what}.hp`),
    maxHp: num(o.maxHp, 0, MAX_STAT, `${what}.maxHp`),
    action: oneOf(ACTION_STATES, o.action, `${what}.action`),
    as: int(o.as, -MAX_TICK, MAX_TICK, `${what}.as`),
    marks: int(o.marks, 0, 255, `${what}.marks`),
  };
  if (o.skillId !== undefined) out.skillId = skillId(o.skillId, `${what}.skillId`);
  if (o.poise !== undefined) out.poise = num(o.poise, 0, MAX_STAT, `${what}.poise`);
  if (o.maxPoise !== undefined) out.maxPoise = num(o.maxPoise, 0, MAX_STAT, `${what}.maxPoise`);
  if (o.telegraph !== undefined) {
    const t = obj(o.telegraph, `${what}.telegraph`);
    out.telegraph = { shape: checkShape(t.shape, `${what}.telegraph.shape`), ticks: int(t.ticks, 0, 1e6, `${what}.telegraph.ticks`) };
  }
  return out;
}

function checkCooldowns(raw: unknown, what: string): Cooldowns {
  const o = obj(raw, what);
  const out = {} as Record<(typeof COMBAT_BUTTONS)[number], number>;
  for (const b of COMBAT_BUTTONS) out[b] = int(o[b], 0, 1e6, `${what}.${b}`);
  return out;
}

function checkSelf(raw: unknown, what: string): SelfView {
  const o = obj(raw, what);
  exactKeys(o, ['state', 'combat', 'cooldowns'], ['auto'], what);
  const self = {
    state: checkMovementState(o.state, `${what}.state`),
    combat: checkCombatView(o.combat, `${what}.combat`),
    cooldowns: checkCooldowns(o.cooldowns, `${what}.cooldowns`),
  };
  return o.auto === undefined ? self : { ...self, auto: bool(o.auto, `${what}.auto`) };
}

function checkEnter(raw: unknown, what: string): EntityEnter {
  const o = obj(raw, what);
  const e: EntityEnter = {
    id: str(o.id, 64, `${what}.id`),
    kind: oneOf(ENTITY_KINDS, o.kind, `${what}.kind`),
    team: oneOf(TEAMS, o.team, `${what}.team`),
    name: str(o.name, LIMITS.nameMaxLength * 2, `${what}.name`),
    view: checkView(o.view, `${what}.view`),
    combat: checkCombatView(o.combat, `${what}.combat`),
  };
  if (o.faction !== undefined) e.faction = str(o.faction, LIMITS.maxFactionLength, `${what}.faction`);
  if (e.combat.h !== e.view.h) fail(`${what}: handle mismatch`);
  return e;
}

function checkEvent(raw: unknown, snapTick: number, what: string): NetEvent {
  const o = obj(raw, what);
  const tick = int(o.tick, 0, snapTick, `${what}.tick`);
  const h = (k: string) => handle(o[k], `${what}.${k}`, true);
  const x = () => finite(o.x, `${what}.x`);
  const z = () => finite(o.z, `${what}.z`);
  const dmg = () => num(o.damage, 0, MAX_STAT, `${what}.damage`);
  switch (o.type) {
    case 'spawn':
      return { type: 'spawn', tick, h: h('h'), kind: oneOf(ENTITY_KINDS, o.kind, `${what}.kind`), x: x(), z: z() };
    case 'skillStart':
      return { type: 'skillStart', tick, caster: h('caster'), skillId: skillId(o.skillId, `${what}.skillId`), x: x(), z: z(), facing: finite(o.facing, `${what}.facing`) };
    case 'hit':
      return {
        type: 'hit',
        tick,
        attacker: h('attacker'),
        target: h('target'),
        skillId: skillId(o.skillId, `${what}.skillId`),
        damage: dmg(),
        crit: bool(o.crit, `${what}.crit`),
        element: oneOf(ELEMENTS, o.element, `${what}.element`),
        weight: oneOf(HIT_WEIGHTS, o.weight, `${what}.weight`),
        x: x(),
        z: z(),
        dirX: num(o.dirX, -1, 1, `${what}.dirX`),
        dirZ: num(o.dirZ, -1, 1, `${what}.dirZ`),
        knockback: num(o.knockback, 0, 1e3, `${what}.knockback`),
      };
    case 'evade':
      return { type: 'evade', tick, target: h('target'), attacker: h('attacker') };
    case 'thunderMark':
      return { type: 'thunderMark', tick, target: h('target'), stacks: int(o.stacks, 0, 255, `${what}.stacks`) };
    case 'thunderBurst':
      return { type: 'thunderBurst', tick, target: h('target'), attacker: h('attacker'), damage: dmg(), x: x(), z: z() };
    case 'stun':
      return { type: 'stun', tick, target: h('target'), ticks: int(o.ticks, 0, 1e6, `${what}.ticks`) };
    case 'poiseBreak':
      return { type: 'poiseBreak', tick, target: h('target') };
    case 'telegraph':
      return { type: 'telegraph', tick, caster: h('caster'), shape: checkShape(o.shape, `${what}.shape`), ticks: int(o.ticks, 0, 1e6, `${what}.ticks`) };
    case 'death':
      return { type: 'death', tick, target: h('target'), kind: oneOf(ENTITY_KINDS, o.kind, `${what}.kind`), x: x(), z: z() };
    default:
      return fail(`${what}.type: unknown`);
  }
}

function checkRate(raw: unknown, what: string): UpdateRate {
  const o = obj(raw, what);
  exactKeys(o, ['h', 'every'], [], what);
  return { h: handle(o.h, `${what}.h`), every: int(o.every, 1, LIMITS.maxUpdateEvery, `${what}.every`) };
}

function checkWelcome(o: Obj): WelcomeMsg {
  const msg: WelcomeMsg = {
    t: 'welcome',
    v: int(o.v, 0, 0xffff, 'welcome.v'),
    id: str(o.id, 64, 'welcome.id'),
    h: handle(o.h, 'welcome.h'),
    zone: str(o.zone, 64, 'welcome.zone'),
    line: int(o.line, 1, 0xffff, 'welcome.line'),
    tickRate: num(o.tickRate, 1, 1000, 'welcome.tickRate'),
    snapshotRate: num(o.snapshotRate, 1, 1000, 'welcome.snapshotRate'),
    tick: int(o.tick, 0, MAX_TICK, 'welcome.tick'),
    time: finite(o.time, 'welcome.time'),
    state: checkMovementState(o.state, 'welcome.state'),
    resume: str(o.resume, LIMITS.resumeTokenLength, 'welcome.resume'),
    aoiEnter: num(o.aoiEnter, 0, 1e6, 'welcome.aoiEnter'),
    aoiLeave: num(o.aoiLeave, 0, 1e6, 'welcome.aoiLeave'),
  };
  if (o.pvp !== undefined) msg.pvp = oneOf(PVP_MODES, o.pvp, 'welcome.pvp');
  if (o.faction !== undefined) msg.faction = str(o.faction, LIMITS.maxFactionLength, 'welcome.faction');
  return msg;
}

function checkS2C(raw: unknown): S2CMessage {
  const o = obj(raw, 'message');
  switch (o.t) {
    case 'snap': {
      const tick = int(o.tick, 0, MAX_TICK, 'snap.tick');
      return {
        t: 'snap',
        tick,
        ack: int(o.ack, -1, LIMITS.maxSeq, 'snap.ack'),
        you: checkSelf(o.you, 'snap.you'),
        ents: arr(o.ents, LIMITS.maxEntitiesPerMessage, 'snap.ents').map((e, i) => checkView(e, `snap.ents[${i}]`)),
        cs: arr(o.cs, LIMITS.maxEntitiesPerMessage, 'snap.cs').map((e, i) => checkCombatView(e, `snap.cs[${i}]`)),
        ev: arr(o.ev, LIMITS.maxEventsPerMessage, 'snap.ev').map((e, i) => checkEvent(e, tick, `snap.ev[${i}]`)),
        ...(o.rt === undefined ? {} : { rt: arr(o.rt, LIMITS.maxEntitiesPerMessage, 'snap.rt').map((r, i) => checkRate(r, `snap.rt[${i}]`)) }),
      };
    }
    case 'enter':
      return {
        t: 'enter',
        tick: int(o.tick, 0, MAX_TICK, 'enter.tick'),
        ents: arr(o.ents, LIMITS.maxEntitiesPerMessage, 'enter.ents').map((e, i) => checkEnter(e, `enter.ents[${i}]`)),
      };
    case 'leave':
      return {
        t: 'leave',
        tick: int(o.tick, 0, MAX_TICK, 'leave.tick'),
        hs: arr(o.hs, LIMITS.maxEntitiesPerMessage, 'leave.hs').map((h, i) => handle(h, `leave.hs[${i}]`)),
      };
    case 'pong':
      return {
        t: 'pong',
        id: int(o.id, 0, LIMITS.maxPingId, 'pong.id'),
        ct: finite(o.ct, 'pong.ct'),
        st: finite(o.st, 'pong.st'),
      };
    case 'welcome':
      return checkWelcome(o);
    case 'error':
      return {
        t: 'error',
        code: int(o.code, 0, 0xffff, 'error.code'),
        msg: str(o.msg, 256, 'error.msg'),
      };
    default:
      return fail('message: unknown type');
  }
}

export function validateS2C(raw: unknown): ValidationResult<S2CMessage> {
  try {
    return { ok: true, msg: checkS2C(raw) };
  } catch (e) {
    if (e instanceof Invalid) return { ok: false, reason: e.message };
    throw e;
  }
}
