import type { GroundShape } from '../combat';
import type { MovementState } from '../movement';
import {
  ACTION_STATES,
  COMBAT_BUTTONS,
  ELEMENTS,
  ENTITY_KINDS,
  HIT_WEIGHTS,
  MOVEMENT_MODES,
  MOVEMENT_STATE_FIELDS,
  NET_EVENT_TYPES,
  SHAPE_KINDS,
  TEAMS,
  type C2SMessage,
  type CombatView,
  type EntityEnter,
  type EntityView,
  type NetEvent,
  type S2CMessage,
  type SelfView,
} from './messages';

export type WireData = string | Uint8Array;

export interface Codec {
  readonly name: string;
  readonly frame: 'text' | 'binary';
  encode(msg: C2SMessage | S2CMessage): WireData;
  decode(data: WireData): unknown;
}

const VIEW_TUPLE_LENGTH = 8;
const COMBAT_TUPLE_MIN = 7;
const COMBAT_TUPLE_MAX = 10;

function indexIn(list: readonly string[], v: string): number {
  return list.indexOf(v);
}

function fromIndex(list: readonly string[], i: unknown): unknown {
  return typeof i === 'number' && Number.isInteger(i) ? (list[i] ?? i) : i;
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function packView(v: EntityView): number[] {
  return [v.h, v.x, v.z, v.altitude, v.facing, indexIn(MOVEMENT_MODES, v.mode), v.vx, v.vz];
}

function unpackView(raw: unknown): unknown {
  if (!Array.isArray(raw) || raw.length !== VIEW_TUPLE_LENGTH) return raw;
  const [h, x, z, altitude, facing, m, vx, vz] = raw as unknown[];
  return { h, x, z, altitude, facing, mode: fromIndex(MOVEMENT_MODES, m), vx, vz };
}

function packShape(s: GroundShape): unknown[] {
  const k = indexIn(SHAPE_KINDS, s.kind);
  switch (s.kind) {
    case 'circle':
      return [k, s.x, s.z, s.radius];
    case 'arc':
      return [k, s.x, s.z, s.facing, s.radius, s.angle];
    case 'rect':
      return [k, s.x, s.z, s.facing, s.length, s.width];
  }
}

function unpackShape(raw: unknown): unknown {
  if (!Array.isArray(raw)) return raw;
  const kind = fromIndex(SHAPE_KINDS, raw[0]);
  switch (kind) {
    case 'circle':
      return raw.length === 4 ? { kind, x: raw[1], z: raw[2], radius: raw[3] } : raw;
    case 'arc':
      return raw.length === 6 ? { kind, x: raw[1], z: raw[2], facing: raw[3], radius: raw[4], angle: raw[5] } : raw;
    case 'rect':
      return raw.length === 6 ? { kind, x: raw[1], z: raw[2], facing: raw[3], length: raw[4], width: raw[5] } : raw;
    default:
      return raw;
  }
}

function packCombat(c: CombatView): unknown[] {
  const out: unknown[] = [
    c.h,
    c.hp,
    c.maxHp,
    indexIn(ACTION_STATES, c.action),
    c.skillId ?? 0,
    c.as,
    c.marks,
    c.poise ?? null,
    c.maxPoise ?? null,
    c.telegraph ? [packShape(c.telegraph.shape), c.telegraph.ticks] : null,
  ];
  while (out.length > COMBAT_TUPLE_MIN && out[out.length - 1] === null) out.pop();
  return out;
}

function unpackCombat(raw: unknown): unknown {
  if (!Array.isArray(raw) || raw.length < COMBAT_TUPLE_MIN || raw.length > COMBAT_TUPLE_MAX) return raw;
  const [h, hp, maxHp, action, skillId, as, marks, poise, maxPoise, tg] = raw as unknown[];
  const out: Record<string, unknown> = { h, hp, maxHp, action: fromIndex(ACTION_STATES, action), as, marks };
  if (skillId !== 0) out.skillId = skillId;
  if (poise !== null && poise !== undefined) out.poise = poise;
  if (maxPoise !== null && maxPoise !== undefined) out.maxPoise = maxPoise;
  if (tg !== null && tg !== undefined) {
    out.telegraph = Array.isArray(tg) && tg.length === 2 ? { shape: unpackShape(tg[0]), ticks: tg[1] } : tg;
  }
  return out;
}

const jsonCache = new WeakMap<object, string>();

function cachedJson<T extends object>(v: T, pack: (v: T) => unknown): string {
  let json = jsonCache.get(v);
  if (json === undefined) {
    json = JSON.stringify(pack(v));
    jsonCache.set(v, json);
  }
  return json;
}

function packState(s: MovementState): unknown[] {
  return MOVEMENT_STATE_FIELDS.map((k) => (k === 'mode' ? indexIn(MOVEMENT_MODES, s.mode) : s[k]));
}

function unpackState(raw: unknown): unknown {
  if (!Array.isArray(raw) || raw.length !== MOVEMENT_STATE_FIELDS.length) return raw;
  const out: Record<string, unknown> = {};
  MOVEMENT_STATE_FIELDS.forEach((k, i) => {
    out[k] = k === 'mode' ? fromIndex(MOVEMENT_MODES, raw[i]) : raw[i];
  });
  return out;
}

function packSelf(y: SelfView): unknown[] {
  const packed: unknown[] = [packState(y.state), packCombat(y.combat), COMBAT_BUTTONS.map((b) => y.cooldowns[b])];
  if (y.auto !== undefined) packed.push(y.auto ? 1 : 0);
  return packed;
}

function unpackSelf(raw: unknown): unknown {
  if (!Array.isArray(raw) || raw.length < 3 || raw.length > 4) return raw;
  const cd = raw[2];
  const cooldowns =
    Array.isArray(cd) && cd.length === COMBAT_BUTTONS.length
      ? Object.fromEntries(COMBAT_BUTTONS.map((b, i) => [b, cd[i]]))
      : cd;
  const self: Record<string, unknown> = { state: unpackState(raw[0]), combat: unpackCombat(raw[1]), cooldowns };
  if (raw.length === 4) self.auto = raw[3] === 1 ? true : raw[3] === 0 ? false : raw[3];
  return self;
}

function packEnter(e: EntityEnter): unknown[] {
  const out: unknown[] = [
    e.id,
    indexIn(ENTITY_KINDS, e.kind),
    indexIn(TEAMS, e.team),
    e.name,
    packView(e.view),
    packCombat(e.combat),
  ];
  if (e.faction !== undefined) out.push(e.faction);
  return out;
}

function unpackEnter(raw: unknown): unknown {
  if (!Array.isArray(raw) || raw.length < 6 || raw.length > 7) return raw;
  const out: Record<string, unknown> = {
    id: raw[0],
    kind: fromIndex(ENTITY_KINDS, raw[1]),
    team: fromIndex(TEAMS, raw[2]),
    name: raw[3],
    view: unpackView(raw[4]),
    combat: unpackCombat(raw[5]),
  };
  if (raw.length === 7) out.faction = raw[6];
  return out;
}

function eventTail(e: NetEvent): unknown[] {
  switch (e.type) {
    case 'spawn':
      return [e.h, indexIn(ENTITY_KINDS, e.kind), e.x, e.z];
    case 'skillStart':
      return [e.caster, e.skillId, e.x, e.z, e.facing];
    case 'hit':
      return [
        e.attacker,
        e.target,
        e.skillId,
        e.damage,
        e.crit ? 1 : 0,
        indexIn(ELEMENTS, e.element),
        indexIn(HIT_WEIGHTS, e.weight),
        e.x,
        e.z,
        e.dirX,
        e.dirZ,
        e.knockback,
      ];
    case 'evade':
      return [e.target, e.attacker];
    case 'thunderMark':
      return [e.target, e.stacks];
    case 'thunderBurst':
      return [e.target, e.attacker, e.damage, e.x, e.z];
    case 'stun':
      return [e.target, e.ticks];
    case 'poiseBreak':
      return [e.target];
    case 'telegraph':
      return [e.caster, packShape(e.shape), e.ticks];
    case 'death':
      return [e.target, indexIn(ENTITY_KINDS, e.kind), e.x, e.z];
  }
}

const EVENT_FIELDS: Readonly<Record<NetEvent['type'], readonly string[]>> = {
  spawn: ['h', 'kind', 'x', 'z'],
  skillStart: ['caster', 'skillId', 'x', 'z', 'facing'],
  hit: ['attacker', 'target', 'skillId', 'damage', 'crit', 'element', 'weight', 'x', 'z', 'dirX', 'dirZ', 'knockback'],
  evade: ['target', 'attacker'],
  thunderMark: ['target', 'stacks'],
  thunderBurst: ['target', 'attacker', 'damage', 'x', 'z'],
  stun: ['target', 'ticks'],
  poiseBreak: ['target'],
  telegraph: ['caster', 'shape', 'ticks'],
  death: ['target', 'kind', 'x', 'z'],
};

const eventTailCache = new WeakMap<NetEvent, string>();

function eventJson(e: NetEvent, snapTick: number): string {
  let tail = eventTailCache.get(e);
  if (tail === undefined) {
    const json = JSON.stringify(eventTail(e));
    tail = json.length > 2 ? `,${json.slice(1)}` : ']';
    eventTailCache.set(e, tail);
  }
  return `[${indexIn(NET_EVENT_TYPES, e.type)},${snapTick - e.tick}${tail}`;
}

function unpackEvent(raw: unknown, snapTick: unknown): unknown {
  if (!Array.isArray(raw) || raw.length < 2) return raw;
  const type = fromIndex(NET_EVENT_TYPES, raw[0]);
  const fields = typeof type === 'string' && Object.hasOwn(EVENT_FIELDS, type) ? EVENT_FIELDS[type as NetEvent['type']] : undefined;
  if (!fields || raw.length !== fields.length + 2) return raw;
  const dt = raw[1];
  const out: Record<string, unknown> = {
    type,
    tick: typeof snapTick === 'number' && typeof dt === 'number' ? snapTick - dt : dt,
  };
  fields.forEach((f, i) => {
    const v = raw[i + 2];
    if (f === 'kind') out[f] = fromIndex(ENTITY_KINDS, v);
    else if (f === 'element') out[f] = fromIndex(ELEMENTS, v);
    else if (f === 'weight') out[f] = fromIndex(HIT_WEIGHTS, v);
    else if (f === 'crit') out[f] = v === 1 ? true : v === 0 ? false : v;
    else if (f === 'shape') out[f] = unpackShape(v);
    else out[f] = v;
  });
  return out;
}

function unpackRate(raw: unknown): unknown {
  return Array.isArray(raw) && raw.length === 2 ? { h: raw[0], every: raw[1] } : raw;
}

export const jsonCodec: Codec = {
  name: 'json',
  frame: 'text',

  encode(msg) {
    switch (msg.t) {
      case 'snap':
        return (
          `{"t":"snap","tick":${JSON.stringify(msg.tick)},"ack":${JSON.stringify(msg.ack)},` +
          `"you":${JSON.stringify(packSelf(msg.you))},` +
          `"ents":[${msg.ents.map((v) => cachedJson(v, packView)).join(',')}],` +
          `"cs":[${msg.cs.map((c) => cachedJson(c, packCombat)).join(',')}],` +
          `"ev":[${msg.ev.map((e) => eventJson(e, msg.tick)).join(',')}]` +
          (msg.rt && msg.rt.length > 0 ? `,"rt":${JSON.stringify(msg.rt.map((r) => [r.h, r.every]))}` : '') +
          (msg.lv && msg.lv.length > 0 ? `,"lv":${JSON.stringify(msg.lv)}` : '') +
          (msg.en && msg.en.length > 0 ? `,"en":${JSON.stringify(msg.en.map(packEnter))}` : '') +
          '}'
        );
      default:
        return JSON.stringify(msg);
    }
  },

  decode(data) {
    if (typeof data !== 'string') return undefined;
    let raw: unknown;
    try {
      raw = JSON.parse(data);
    } catch {
      return undefined;
    }
    if (!isRecord(raw)) return raw;
    if (raw.t === 'snap') {
      raw.you = unpackSelf(raw.you);
      if (Array.isArray(raw.ents)) raw.ents = raw.ents.map(unpackView);
      if (Array.isArray(raw.cs)) raw.cs = raw.cs.map(unpackCombat);
      const tick = raw.tick;
      if (Array.isArray(raw.ev)) raw.ev = raw.ev.map((e: unknown) => unpackEvent(e, tick));
      if (Array.isArray(raw.rt)) raw.rt = raw.rt.map(unpackRate);
      if (Array.isArray(raw.en)) raw.en = raw.en.map(unpackEnter);
    }
    return raw;
  },
};
