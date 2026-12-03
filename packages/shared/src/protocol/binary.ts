import { SKILLS, type GroundShape } from '../combat';
import type { MovementState } from '../movement';
import type { Codec, WireData } from './codec';
import {
  ACTION_STATES,
  COMBAT_BUTTONS,
  ELEMENTS,
  ENTITY_KINDS,
  HIT_WEIGHTS,
  LIMITS,
  MOVEMENT_MODES,
  MOVEMENT_STATE_FIELDS,
  NET_EVENT_TYPES,
  SHAPE_KINDS,
  TEAMS,
  VIEW_PRECISION,
  type C2SMessage,
  type CombatView,
  type EntityEnter,
  type EntityView,
  type NetEvent,
  type S2CMessage,
  type SelfView,
} from './messages';

export const WIRE_SKILL_IDS: readonly string[] = Object.keys(SKILLS).sort();

const MSG = {
  hello: 1,
  input: 2,
  ping: 3,
  auto: 4,
  welcome: 16,
  snap: 17,
  pong: 20,
  error: 21,
} as const;

const JSON_BODY_TYPES: ReadonlySet<number> = new Set([MSG.hello, MSG.welcome, MSG.error]);
const MAX_JSON_BODY_BYTES = 4096;
const MAX_ID_BYTES = 256;
const MAX_VARINT_BYTES = 8;
const FRAME_SLAB_BYTES = 64 * 1024;

const INPUT_FLIGHT = 1;
const INPUT_AIM = 2;
const INPUT_BUTTONS = 4;
const INPUT_VIEW_TICK = 8;
const INPUT_FLAGS = INPUT_FLIGHT | INPUT_AIM | INPUT_BUTTONS | INPUT_VIEW_TICK;

const COMBAT_SKILL = 1;
const COMBAT_POISE = 2;
const COMBAT_MAX_POISE = 4;
const COMBAT_TELEGRAPH = 8;
const COMBAT_FLAGS = COMBAT_SKILL | COMBAT_POISE | COMBAT_MAX_POISE | COMBAT_TELEGRAPH;

const P = VIEW_PRECISION;
const STATE_FLOATS = MOVEMENT_STATE_FIELDS.filter((k) => k !== 'mode');
const skillIndex = new Map(WIRE_SKILL_IDS.map((id, i) => [id, i]));

class Malformed extends Error {}

function malformed(): never {
  throw new Malformed();
}

class Writer {
  private buf = new Uint8Array(1024);
  private view = new DataView(this.buf.buffer);
  private n = 0;

  reset(): this {
    this.n = 0;
    return this;
  }

  private ensure(k: number): void {
    if (this.n + k <= this.buf.length) return;
    let size = this.buf.length * 2;
    while (size < this.n + k) size *= 2;
    const next = new Uint8Array(size);
    next.set(this.buf.subarray(0, this.n));
    this.buf = next;
    this.view = new DataView(next.buffer);
  }

  u8(v: number): void {
    this.ensure(1);
    this.buf[this.n++] = v;
  }

  i8(v: number): void {
    if (!Number.isInteger(v) || v < -128 || v > 127) throw new RangeError(`i8 out of range: ${v}`);
    this.u8(v & 0xff);
  }

  uv(v: number): void {
    if (!Number.isSafeInteger(v) || v < 0) throw new RangeError(`varint out of range: ${v}`);
    this.ensure(MAX_VARINT_BYTES);
    while (v >= 0x80) {
      this.buf[this.n++] = (v % 0x80) | 0x80;
      v = Math.floor(v / 0x80);
    }
    this.buf[this.n++] = v;
  }

  zz(v: number): void {
    this.uv(v < 0 ? -2 * v - 1 : 2 * v);
  }

  fixed(v: number, steps: number): void {
    this.zz(Math.round(v * steps) + 0);
  }

  stat(v: number): void {
    if (Number.isSafeInteger(v) && v >= 0 && Number.isSafeInteger(v * 2)) {
      this.uv(v * 2);
    } else {
      this.u8(1);
      this.f64(v);
    }
  }

  f64(v: number): void {
    this.ensure(8);
    this.view.setFloat64(this.n, v, true);
    this.n += 8;
  }

  bytes(b: Uint8Array): void {
    this.ensure(b.length);
    this.buf.set(b, this.n);
    this.n += b.length;
  }

  str(s: string): void {
    const b = utf8Encode(s);
    this.uv(b.length);
    this.bytes(b);
  }

  finish(): Uint8Array {
    return this.buf.slice(0, this.n);
  }

  finishInto(slab: FrameSlab): Uint8Array {
    return slab.copy(this.buf, this.n);
  }
}

class FrameSlab {
  private buf = new ArrayBuffer(0);
  private used = 0;

  copy(src: Uint8Array, n: number): Uint8Array {
    if (n > FRAME_SLAB_BYTES / 8) return src.slice(0, n);
    if (this.used + n > this.buf.byteLength) {
      this.buf = new ArrayBuffer(FRAME_SLAB_BYTES);
      this.used = 0;
    }
    const out = new Uint8Array(this.buf, this.used, n);
    out.set(n === src.length ? src : src.subarray(0, n));
    this.used += (n + 7) & ~7;
    return out;
  }
}

class Reader {
  private n = 0;
  private readonly view: DataView;

  constructor(private readonly buf: Uint8Array) {
    this.view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  }

  get remaining(): number {
    return this.buf.length - this.n;
  }

  u8(): number {
    if (this.n >= this.buf.length) malformed();
    return this.buf[this.n++]!;
  }

  i8(): number {
    const b = this.u8();
    return b > 127 ? b - 256 : b;
  }

  uv(): number {
    let v = 0;
    let mul = 1;
    for (let i = 0; i < MAX_VARINT_BYTES; i++) {
      const b = this.u8();
      v += (b & 0x7f) * mul;
      if (b < 0x80) {
        if (i > 0 && b === 0) malformed();
        if (v > Number.MAX_SAFE_INTEGER) malformed();
        return v;
      }
      mul *= 0x80;
    }
    return malformed();
  }

  zz(): number {
    const u = this.uv();
    return u % 2 === 0 ? u / 2 : -(u + 1) / 2;
  }

  fixed(steps: number): number {
    return this.zz() / steps;
  }

  stat(): number {
    const u = this.uv();
    if (u === 1) return this.f64();
    if (u % 2 !== 0) malformed();
    return u / 2;
  }

  f64(): number {
    if (this.n + 8 > this.buf.length) malformed();
    const v = this.view.getFloat64(this.n, true);
    this.n += 8;
    return v;
  }

  str(maxBytes: number): string {
    const len = this.uv();
    if (len > maxBytes || len > this.remaining) malformed();
    const s = utf8Decode(this.buf, this.n, this.n + len);
    this.n += len;
    return s;
  }

  count(max: number): number {
    const c = this.uv();
    if (c > max || c > this.remaining) malformed();
    return c;
  }

  pick<T>(list: readonly T[]): T {
    const i = this.u8();
    if (i >= list.length) malformed();
    return list[i]!;
  }

  end(): void {
    if (this.n !== this.buf.length) malformed();
  }
}

function utf8Encode(s: string): Uint8Array {
  const out: number[] = [];
  for (const ch of s) {
    let cp = ch.codePointAt(0)!;
    if (cp >= 0xd800 && cp <= 0xdfff) cp = 0xfffd;
    if (cp < 0x80) out.push(cp);
    else if (cp < 0x800) out.push(0xc0 | (cp >> 6), 0x80 | (cp & 0x3f));
    else if (cp < 0x10000) out.push(0xe0 | (cp >> 12), 0x80 | ((cp >> 6) & 0x3f), 0x80 | (cp & 0x3f));
    else out.push(0xf0 | (cp >> 18), 0x80 | ((cp >> 12) & 0x3f), 0x80 | ((cp >> 6) & 0x3f), 0x80 | (cp & 0x3f));
  }
  return Uint8Array.from(out);
}

function utf8Decode(b: Uint8Array, start: number, end: number): string {
  let s = '';
  let i = start;
  while (i < end) {
    const c = b[i++]!;
    if (c < 0x80) {
      s += String.fromCharCode(c);
      continue;
    }
    let need: number;
    let cp: number;
    let min: number;
    if (c >= 0xc2 && c <= 0xdf) {
      need = 1;
      cp = c & 0x1f;
      min = 0x80;
    } else if (c >= 0xe0 && c <= 0xef) {
      need = 2;
      cp = c & 0x0f;
      min = 0x800;
    } else if (c >= 0xf0 && c <= 0xf4) {
      need = 3;
      cp = c & 0x07;
      min = 0x10000;
    } else {
      return malformed();
    }
    if (i + need > end) malformed();
    for (let k = 0; k < need; k++) {
      const cc = b[i++]!;
      if ((cc & 0xc0) !== 0x80) malformed();
      cp = (cp << 6) | (cc & 0x3f);
    }
    if (cp < min || cp > 0x10ffff || (cp >= 0xd800 && cp <= 0xdfff)) malformed();
    s += String.fromCodePoint(cp);
  }
  return s;
}

function indexOf(list: readonly string[], v: string): number {
  const i = list.indexOf(v);
  if (i < 0) throw new RangeError(`not on the wire list: ${v}`);
  return i;
}

function skillOf(r: Reader): string {
  return r.pick(WIRE_SKILL_IDS);
}

function writeSkill(w: Writer, id: string): void {
  const i = skillIndex.get(id);
  if (i === undefined) throw new RangeError(`unknown skill: ${id}`);
  w.u8(i);
}

const scratch = new Writer();
const frame = new Writer();
const frames = new FrameSlab();
const viewBodies = new WeakMap<EntityView, Uint8Array>();
const combatBodies = new WeakMap<CombatView, Uint8Array>();
const eventTails = new WeakMap<NetEvent, Uint8Array>();

function cached<T extends object>(cache: WeakMap<T, Uint8Array>, v: T, write: (w: Writer, v: T) => void): Uint8Array {
  let b = cache.get(v);
  if (b === undefined) {
    write(scratch.reset(), v);
    b = scratch.finish();
    cache.set(v, b);
  }
  return b;
}

function writeViewBody(w: Writer, v: EntityView): void {
  w.fixed(v.x, P.position);
  w.fixed(v.z, P.position);
  w.fixed(v.altitude, P.altitude);
  w.fixed(v.facing, P.facing);
  w.u8(indexOf(MOVEMENT_MODES, v.mode));
  w.fixed(v.vx, P.velocity);
  w.fixed(v.vz, P.velocity);
}

function readViewBody(r: Reader, h: number): EntityView {
  return {
    h,
    x: r.fixed(P.position),
    z: r.fixed(P.position),
    altitude: r.fixed(P.altitude),
    facing: r.fixed(P.facing),
    mode: r.pick(MOVEMENT_MODES),
    vx: r.fixed(P.velocity),
    vz: r.fixed(P.velocity),
  };
}

function writeShape(w: Writer, s: GroundShape): void {
  w.u8(indexOf(SHAPE_KINDS, s.kind));
  w.fixed(s.x, P.position);
  w.fixed(s.z, P.position);
  switch (s.kind) {
    case 'circle':
      w.fixed(s.radius, P.distance);
      return;
    case 'arc':
      w.fixed(s.facing, P.shapeAngle);
      w.fixed(s.radius, P.distance);
      w.fixed(s.angle, P.shapeAngle);
      return;
    case 'rect':
      w.fixed(s.facing, P.shapeAngle);
      w.fixed(s.length, P.distance);
      w.fixed(s.width, P.distance);
  }
}

function readShape(r: Reader): GroundShape {
  const kind = r.pick(SHAPE_KINDS);
  const x = r.fixed(P.position);
  const z = r.fixed(P.position);
  switch (kind) {
    case 'circle':
      return { kind, x, z, radius: r.fixed(P.distance) };
    case 'arc':
      return { kind, x, z, facing: r.fixed(P.shapeAngle), radius: r.fixed(P.distance), angle: r.fixed(P.shapeAngle) };
    case 'rect':
      return { kind, x, z, facing: r.fixed(P.shapeAngle), length: r.fixed(P.distance), width: r.fixed(P.distance) };
  }
}

function writeCombatBody(w: Writer, c: CombatView): void {
  w.uv(c.h);
  w.stat(c.hp);
  w.stat(c.maxHp);
  w.u8(indexOf(ACTION_STATES, c.action));
  const flags =
    (c.skillId !== undefined ? COMBAT_SKILL : 0) |
    (c.poise !== undefined ? COMBAT_POISE : 0) |
    (c.maxPoise !== undefined ? COMBAT_MAX_POISE : 0) |
    (c.telegraph !== undefined ? COMBAT_TELEGRAPH : 0);
  w.u8(flags);
  if (c.skillId !== undefined) writeSkill(w, c.skillId);
  w.zz(c.as);
  w.uv(c.marks);
  if (c.poise !== undefined) w.fixed(c.poise, P.poise);
  if (c.maxPoise !== undefined) w.stat(c.maxPoise);
  if (c.telegraph !== undefined) {
    writeShape(w, c.telegraph.shape);
    w.uv(c.telegraph.ticks);
  }
}

function readCombatBody(r: Reader): CombatView {
  const h = r.uv();
  const hp = r.stat();
  const maxHp = r.stat();
  const action = r.pick(ACTION_STATES);
  const flags = r.u8();
  if ((flags & ~COMBAT_FLAGS) !== 0) malformed();
  const skillId = flags & COMBAT_SKILL ? skillOf(r) : undefined;
  const as = r.zz();
  const marks = r.uv();
  const out: { -readonly [K in keyof CombatView]: CombatView[K] } = { h, hp, maxHp, action, as, marks };
  if (skillId !== undefined) out.skillId = skillId;
  if (flags & COMBAT_POISE) out.poise = r.fixed(P.poise);
  if (flags & COMBAT_MAX_POISE) out.maxPoise = r.stat();
  if (flags & COMBAT_TELEGRAPH) out.telegraph = { shape: readShape(r), ticks: r.uv() };
  return out;
}

function writeEventTail(w: Writer, e: NetEvent): void {
  switch (e.type) {
    case 'spawn':
      w.uv(e.h);
      w.u8(indexOf(ENTITY_KINDS, e.kind));
      w.fixed(e.x, P.position);
      w.fixed(e.z, P.position);
      return;
    case 'skillStart':
      w.uv(e.caster);
      writeSkill(w, e.skillId);
      w.fixed(e.x, P.position);
      w.fixed(e.z, P.position);
      w.fixed(e.facing, P.direction);
      return;
    case 'hit':
      w.uv(e.attacker);
      w.uv(e.target);
      writeSkill(w, e.skillId);
      w.stat(e.damage);
      w.u8(e.crit ? 1 : 0);
      w.u8(indexOf(ELEMENTS, e.element));
      w.u8(indexOf(HIT_WEIGHTS, e.weight));
      w.fixed(e.x, P.position);
      w.fixed(e.z, P.position);
      w.fixed(e.dirX, P.direction);
      w.fixed(e.dirZ, P.direction);
      w.fixed(e.knockback, P.distance);
      return;
    case 'evade':
      w.uv(e.target);
      w.uv(e.attacker);
      return;
    case 'thunderMark':
      w.uv(e.target);
      w.uv(e.stacks);
      return;
    case 'thunderBurst':
      w.uv(e.target);
      w.uv(e.attacker);
      w.stat(e.damage);
      w.fixed(e.x, P.position);
      w.fixed(e.z, P.position);
      return;
    case 'stun':
      w.uv(e.target);
      w.uv(e.ticks);
      return;
    case 'poiseBreak':
      w.uv(e.target);
      return;
    case 'telegraph':
      w.uv(e.caster);
      writeShape(w, e.shape);
      w.uv(e.ticks);
      return;
    case 'death':
      w.uv(e.target);
      w.u8(indexOf(ENTITY_KINDS, e.kind));
      w.fixed(e.x, P.position);
      w.fixed(e.z, P.position);
  }
}

function readEvent(r: Reader, snapTick: number): NetEvent {
  const type = r.pick(NET_EVENT_TYPES);
  const tick = snapTick - r.zz();
  switch (type) {
    case 'spawn':
      return { type, tick, h: r.uv(), kind: r.pick(ENTITY_KINDS), x: r.fixed(P.position), z: r.fixed(P.position) };
    case 'skillStart':
      return { type, tick, caster: r.uv(), skillId: skillOf(r), x: r.fixed(P.position), z: r.fixed(P.position), facing: r.fixed(P.direction) };
    case 'hit': {
      const attacker = r.uv();
      const target = r.uv();
      const skillId = skillOf(r);
      const damage = r.stat();
      const critByte = r.u8();
      if (critByte > 1) malformed();
      return {
        type,
        tick,
        attacker,
        target,
        skillId,
        damage,
        crit: critByte === 1,
        element: r.pick(ELEMENTS),
        weight: r.pick(HIT_WEIGHTS),
        x: r.fixed(P.position),
        z: r.fixed(P.position),
        dirX: r.fixed(P.direction),
        dirZ: r.fixed(P.direction),
        knockback: r.fixed(P.distance),
      };
    }
    case 'evade':
      return { type, tick, target: r.uv(), attacker: r.uv() };
    case 'thunderMark':
      return { type, tick, target: r.uv(), stacks: r.uv() };
    case 'thunderBurst':
      return { type, tick, target: r.uv(), attacker: r.uv(), damage: r.stat(), x: r.fixed(P.position), z: r.fixed(P.position) };
    case 'stun':
      return { type, tick, target: r.uv(), ticks: r.uv() };
    case 'poiseBreak':
      return { type, tick, target: r.uv() };
    case 'telegraph':
      return { type, tick, caster: r.uv(), shape: readShape(r), ticks: r.uv() };
    case 'death':
      return { type, tick, target: r.uv(), kind: r.pick(ENTITY_KINDS), x: r.fixed(P.position), z: r.fixed(P.position) };
  }
}

function writeState(w: Writer, s: MovementState): void {
  w.u8(indexOf(MOVEMENT_MODES, s.mode));
  for (const k of STATE_FLOATS) w.f64(s[k] as number);
}

function readState(r: Reader): MovementState {
  const out: Record<string, unknown> = { mode: r.pick(MOVEMENT_MODES) };
  for (const k of STATE_FLOATS) out[k] = r.f64();
  return out as unknown as MovementState;
}

function writeSelf(w: Writer, y: SelfView): void {
  writeState(w, y.state);
  w.bytes(cached(combatBodies, y.combat, writeCombatBody));
  for (const b of COMBAT_BUTTONS) w.uv(y.cooldowns[b]);
  w.u8(y.auto === undefined ? 0 : y.auto ? 2 : 1);
}

function readSelf(r: Reader): SelfView {
  const state = readState(r);
  const combat = readCombatBody(r);
  const cooldowns = {} as Record<(typeof COMBAT_BUTTONS)[number], number>;
  for (const b of COMBAT_BUTTONS) cooldowns[b] = r.uv();
  const auto = r.u8();
  if (auto > 2) malformed();
  return auto === 0 ? { state, combat, cooldowns } : { state, combat, cooldowns, auto: auto === 2 };
}

function writeHandleDelta(w: Writer, h: number, prev: number): number {
  w.zz(h - prev);
  return h;
}

function writeSnapshot(w: Writer, msg: Extract<S2CMessage, { t: 'snap' }>): void {
  w.u8(MSG.snap);
  w.uv(msg.tick);
  w.zz(msg.ack);
  writeSelf(w, msg.you);
  w.uv(msg.ents.length);
  let prev = 0;
  for (const v of msg.ents) {
    prev = writeHandleDelta(w, v.h, prev);
    w.bytes(cached(viewBodies, v, writeViewBody));
  }
  w.uv(msg.cs.length);
  for (const c of msg.cs) w.bytes(cached(combatBodies, c, writeCombatBody));
  w.uv(msg.ev.length);
  for (const e of msg.ev) {
    w.u8(indexOf(NET_EVENT_TYPES, e.type));
    w.zz(msg.tick - e.tick);
    w.bytes(cached(eventTails, e, writeEventTail));
  }
  const rt = msg.rt ?? [];
  w.uv(rt.length);
  prev = 0;
  for (const r of rt) {
    prev = writeHandleDelta(w, r.h, prev);
    w.u8(r.every);
  }
  const lv = msg.lv ?? [];
  w.uv(lv.length);
  prev = 0;
  for (const h of lv) prev = writeHandleDelta(w, h, prev);
  const en = msg.en ?? [];
  w.uv(en.length);
  for (const e of en) writeEnter(w, e);
}

function readSnapshot(r: Reader): unknown {
  const tick = r.uv();
  const ack = r.zz();
  const you = readSelf(r);
  const ents: EntityView[] = [];
  let h = 0;
  for (let n = r.count(LIMITS.maxEntitiesPerMessage); n > 0; n--) {
    h += r.zz();
    ents.push(readViewBody(r, h));
  }
  const cs: CombatView[] = [];
  for (let n = r.count(LIMITS.maxEntitiesPerMessage); n > 0; n--) cs.push(readCombatBody(r));
  const ev: NetEvent[] = [];
  for (let n = r.count(LIMITS.maxEventsPerMessage); n > 0; n--) ev.push(readEvent(r, tick));
  const msg: Record<string, unknown> = { t: 'snap', tick, ack, you, ents, cs, ev };
  const rtCount = r.count(LIMITS.maxEntitiesPerMessage);
  if (rtCount > 0) {
    const rt: Array<{ h: number; every: number }> = [];
    h = 0;
    for (let n = rtCount; n > 0; n--) {
      h += r.zz();
      rt.push({ h, every: r.u8() });
    }
    msg.rt = rt;
  }
  const lvCount = r.count(LIMITS.maxEntitiesPerMessage);
  if (lvCount > 0) {
    const lv: number[] = [];
    h = 0;
    for (let n = lvCount; n > 0; n--) lv.push((h += r.zz()));
    msg.lv = lv;
  }
  const enCount = r.count(LIMITS.maxEntitiesPerMessage);
  if (enCount > 0) {
    const en: EntityEnter[] = [];
    for (let n = enCount; n > 0; n--) en.push(readEnter(r));
    msg.en = en;
  }
  return msg;
}

function writeEnter(w: Writer, e: EntityEnter): void {
  w.str(e.id);
  w.u8(indexOf(ENTITY_KINDS, e.kind));
  w.u8(indexOf(TEAMS, e.team));
  w.str(e.name);
  w.uv(e.view.h);
  w.bytes(cached(viewBodies, e.view, writeViewBody));
  w.bytes(cached(combatBodies, e.combat, writeCombatBody));
  if (e.faction === undefined) {
    w.u8(0);
  } else {
    w.u8(1);
    w.str(e.faction);
  }
}

function readEnter(r: Reader): EntityEnter {
  const id = r.str(MAX_ID_BYTES);
  const kind = r.pick(ENTITY_KINDS);
  const team = r.pick(TEAMS);
  const name = r.str(MAX_ID_BYTES);
  const view = readViewBody(r, r.uv());
  const combat = readCombatBody(r);
  const hasFaction = r.u8();
  if (hasFaction > 1) malformed();
  const e: EntityEnter = { id, kind, team, name, view, combat };
  if (hasFaction === 1) e.faction = r.str(MAX_ID_BYTES);
  return e;
}

function writeInput(w: Writer, msg: Extract<C2SMessage, { t: 'input' }>): void {
  const aim = msg.ax !== undefined || msg.az !== undefined;
  const flags =
    (msg.fl ? INPUT_FLIGHT : 0) |
    (aim ? INPUT_AIM : 0) |
    (msg.b !== undefined ? INPUT_BUTTONS : 0) |
    (msg.vt !== undefined ? INPUT_VIEW_TICK : 0);
  w.u8(MSG.input);
  w.u8(flags);
  w.uv(msg.seq);
  w.i8(msg.mx);
  w.i8(msg.mz);
  if (aim) {
    w.i8(msg.ax ?? 0);
    w.i8(msg.az ?? 0);
  }
  if (msg.b !== undefined) w.u8(msg.b);
  if (msg.vt !== undefined) w.uv(msg.vt);
}

function readInput(r: Reader): unknown {
  const flags = r.u8();
  if ((flags & ~INPUT_FLAGS) !== 0) malformed();
  const msg: Record<string, unknown> = { t: 'input', seq: r.uv(), mx: r.i8(), mz: r.i8(), fl: (flags & INPUT_FLIGHT) !== 0 };
  if (flags & INPUT_AIM) {
    msg.ax = r.i8();
    msg.az = r.i8();
  }
  if (flags & INPUT_BUTTONS) msg.b = r.u8();
  if (flags & INPUT_VIEW_TICK) msg.vt = r.uv();
  return msg;
}

function writeJsonBody(w: Writer, type: number, msg: C2SMessage | S2CMessage): void {
  w.u8(type);
  w.bytes(utf8Encode(JSON.stringify(msg)));
}

function readJsonBody(data: Uint8Array, expected: string): unknown {
  if (data.length - 1 > MAX_JSON_BODY_BYTES) malformed();
  const text = utf8Decode(data, 1, data.length);
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return malformed();
  }
  if (typeof raw !== 'object' || raw === null || (raw as { t?: unknown }).t !== expected) malformed();
  return raw;
}

function encode(msg: C2SMessage | S2CMessage): Uint8Array {
  const w = frame.reset();
  switch (msg.t) {
    case 'snap':
      writeSnapshot(w, msg);
      break;
    case 'pong':
      w.u8(MSG.pong);
      w.uv(msg.id);
      w.f64(msg.ct);
      w.f64(msg.st);
      break;
    case 'input':
      writeInput(w, msg);
      break;
    case 'ping':
      w.u8(MSG.ping);
      w.uv(msg.id);
      w.f64(msg.ct);
      break;
    case 'auto':
      w.u8(MSG.auto);
      w.u8(msg.on ? 1 : 0);
      break;
    case 'hello':
    case 'welcome':
    case 'error':
      writeJsonBody(w, MSG[msg.t], msg);
      break;
  }
  return w.finishInto(frames);
}

function decodeFrame(data: Uint8Array): unknown {
  const r = new Reader(data);
  const type = r.u8();
  if (JSON_BODY_TYPES.has(type)) {
    const name = type === MSG.hello ? 'hello' : type === MSG.welcome ? 'welcome' : 'error';
    return readJsonBody(data, name);
  }
  let msg: unknown;
  switch (type) {
    case MSG.snap:
      msg = readSnapshot(r);
      break;
    case MSG.pong:
      msg = { t: 'pong', id: r.uv(), ct: r.f64(), st: r.f64() };
      break;
    case MSG.input:
      msg = readInput(r);
      break;
    case MSG.ping:
      msg = { t: 'ping', id: r.uv(), ct: r.f64() };
      break;
    case MSG.auto: {
      const on = r.u8();
      if (on > 1) malformed();
      msg = { t: 'auto', on: on === 1 };
      break;
    }
    default:
      return malformed();
  }
  r.end();
  return msg;
}

export const binaryCodec: Codec = {
  name: 'binary',
  frame: 'binary',

  encode(msg): WireData {
    return encode(msg);
  },

  decode(data) {
    if (!(data instanceof Uint8Array) || data.length === 0) return undefined;
    try {
      return decodeFrame(data);
    } catch {
      return undefined;
    }
  },
};
