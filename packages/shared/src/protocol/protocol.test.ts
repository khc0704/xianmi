import { describe, expect, it } from 'vitest';
import { createCombatWorld, getEntity, spawnEnemy, spawnPlayer, stepCombat, type CombatEvent } from '../combat';
import { createMovementState, stepMovement, type MovementState } from '../movement';
import {
  LIMITS,
  PROTOCOL_VERSION,
  buttonBits,
  combatFieldsAt,
  combatViewOf,
  combatViewsEqual,
  cooldownSecondsAt,
  decodeInput,
  decodeMovementInput,
  encodeInput,
  encodeMovementInput,
  fromNetEvent,
  isValidName,
  jsonCodec,
  pressedFromBits,
  quantizeView,
  selfViewOf,
  simulatedInput,
  toNetEvent,
  validateC2S,
  validateS2C,
  wireMovementInput,
  type C2SMessage,
  type CombatView,
  type NetEvent,
  type S2CMessage,
  type SelfView,
} from './index';

const GOOD_INPUT = { t: 'input', seq: 7, mx: 127, mz: -64, fl: false };
const GOOD_COMBAT_INPUT = { ...GOOD_INPUT, ax: -90, az: 90, b: 1, vt: 123456 };
const GOOD_PING = { t: 'ping', id: 3, ct: 12345.678 };
const GOOD_HELLO = { t: 'hello', v: PROTOCOL_VERSION, name: '青雲子' };

function decodeC2S(text: string) {
  return validateC2S(jsonCodec.decode(text));
}

function movedState(): MovementState {
  let s = createMovementState(0.1 + 0.2, -1 / 3);
  for (let i = 0; i < 7; i++) s = stepMovement(s, { moveX: 0.3, moveZ: 0.7, toggleFlight: i === 2 }, 1 / 30);
  return s;
}

describe('validateC2S accepts well-formed messages', () => {
  it.each([GOOD_INPUT, GOOD_COMBAT_INPUT, GOOD_PING, GOOD_HELLO, { ...GOOD_HELLO, resume: 'a'.repeat(32) }])(
    '%o',
    (m) => {
      const r = validateC2S(m);
      expect(r.ok).toBe(true);
      if (r.ok) {
        expect(r.msg).toEqual(m);
        expect(r.msg).not.toBe(m);
      }
    },
  );

  it('accepts the extreme legal values', () => {
    expect(validateC2S({ ...GOOD_INPUT, seq: 0, mx: -127, mz: 127, fl: true }).ok).toBe(true);
    expect(validateC2S({ ...GOOD_INPUT, seq: LIMITS.maxSeq }).ok).toBe(true);
    expect(validateC2S({ ...GOOD_HELLO, name: 'a'.repeat(16) }).ok).toBe(true);
  });
});

describe('validateC2S rejects bad messages', () => {
  const cases: Array<[string, unknown]> = [
    ['null', null],
    ['array', [GOOD_INPUT]],
    ['string', 'input'],
    ['number', 42],
    ['unknown type', { ...GOOD_INPUT, t: 'teleport' }],
    ['missing type', { seq: 1, mx: 0, mz: 0, fl: false }],
    ['missing field', { t: 'input', seq: 1, mx: 0, fl: false }],
    ['extra position field', { ...GOOD_INPUT, x: 999 }],
    ['extra speed field', { ...GOOD_INPUT, speed: 100 }],
    ['seq as string', { ...GOOD_INPUT, seq: '7' }],
    ['fractional seq', { ...GOOD_INPUT, seq: 1.5 }],
    ['negative seq', { ...GOOD_INPUT, seq: -1 }],
    ['seq too large', { ...GOOD_INPUT, seq: LIMITS.maxSeq + 1 }],
    ['axis out of range', { ...GOOD_INPUT, mx: 128 }],
    ['axis way out of range', { ...GOOD_INPUT, mz: -1e9 }],
    ['fractional axis', { ...GOOD_INPUT, mx: 0.5 }],
    ['NaN axis', { ...GOOD_INPUT, mx: Number.NaN }],
    ['infinite axis', { ...GOOD_INPUT, mz: Number.POSITIVE_INFINITY }],
    ['toggle as number', { ...GOOD_INPUT, fl: 1 }],
    ['ping NaN time', { ...GOOD_PING, ct: Number.NaN }],
    ['ping infinite time', { ...GOOD_PING, ct: Number.NEGATIVE_INFINITY }],
    ['ping huge time', { ...GOOD_PING, ct: 1e300 }],
    ['ping negative id', { ...GOOD_PING, id: -1 }],
    ['hello version as string', { ...GOOD_HELLO, v: '1' }],
    ['hello empty name', { ...GOOD_HELLO, name: '' }],
    ['hello long name', { ...GOOD_HELLO, name: 'a'.repeat(17) }],
    ['hello padded name', { ...GOOD_HELLO, name: ' abc' }],
    ['hello control char', { ...GOOD_HELLO, name: 'a\u0000b' }],
    ['hello bidi override', { ...GOOD_HELLO, name: 'ab‮cd' }],
    ['hello zero-width', { ...GOOD_HELLO, name: 'a​b' }],
    ['hello bad resume', { ...GOOD_HELLO, resume: 'XYZ' }],
    ['hello resume wrong type', { ...GOOD_HELLO, resume: 5 }],
    ['class instance', Object.assign(new (class Fake {})(), GOOD_INPUT)],
  ];
  it.each(cases)('%s', (_label, m) => {
    const r = validateC2S(m);
    expect(r.ok).toBe(false);
  });

  it('rejects malformed frames before validation', () => {
    expect(jsonCodec.decode('{not json')).toBeUndefined();
    expect(jsonCodec.decode(new Uint8Array([123, 125]))).toBeUndefined();
    expect(decodeC2S('').ok).toBe(false);
  });

  it('rejects values JSON can smuggle in', () => {
    // 1e999 parses to Infinity.
    expect(decodeC2S('{"t":"input","seq":1,"mx":1e999,"mz":0,"fl":false}').ok).toBe(false);
    // JSON.parse makes "__proto__" an own key: rejected as unexpected, prototype untouched.
    const r = decodeC2S('{"t":"input","seq":1,"mx":0,"mz":0,"fl":false,"__proto__":{"x":1}}');
    expect(r.ok).toBe(false);
    expect(({} as Record<string, unknown>).x).toBeUndefined();
    // Duplicate keys: last one wins in JSON.parse, and it is still range-checked.
    expect(decodeC2S('{"t":"input","seq":1,"mx":0,"mx":500,"mz":0,"fl":false}').ok).toBe(false);
  });

  it('reports a reason', () => {
    const r = validateC2S({ ...GOOD_INPUT, mx: 999 });
    expect(r).toEqual({ ok: false, reason: 'input.mx: out of range' });
  });
});

describe('display names', () => {
  it('counts code points, not UTF-16 units', () => {
    expect(isValidName('𠀀'.repeat(16))).toBe(true);
    expect(isValidName('𠀀'.repeat(17))).toBe(false);
  });
});

describe('movement input quantization', () => {
  it('maps axes onto [-127, 127] and back, clamping and zeroing junk', () => {
    expect(encodeMovementInput(1, { moveX: 1, moveZ: -1, toggleFlight: true })).toEqual({
      t: 'input',
      seq: 1,
      mx: 127,
      mz: -127,
      fl: true,
    });
    const junk = encodeMovementInput(2, { moveX: Number.NaN, moveZ: 50, toggleFlight: false });
    expect(junk.mx).toBe(0);
    expect(junk.mz).toBe(127);
    expect(Object.is(encodeMovementInput(3, { moveX: -0.001, moveZ: 0, toggleFlight: false }).mx, 0)).toBe(true);
  });

  it('the wire encoding is idempotent', () => {
    for (let i = -300; i <= 300; i++) {
      const v = i / 300 + 1e-7 * i;
      const once = encodeMovementInput(0, { moveX: v, moveZ: -v / 2, toggleFlight: false });
      const twice = encodeMovementInput(0, decodeMovementInput(once));
      expect(twice).toEqual(once);
    }
  });

  it('the client predicts with exactly what the server simulates', () => {
    for (let i = -40; i <= 40; i++) {
      const raw = { moveX: i / 40, moveZ: 1 - Math.abs(i) / 80, toggleFlight: i % 7 === 0 };
      const r = validateC2S(jsonCodec.decode(jsonCodec.encode(encodeMovementInput(i + 40, raw))));
      expect(r.ok && r.msg.t === 'input' && simulatedInput(r.msg)).toEqual(wireMovementInput(raw));
    }
  });

  it('what the client encodes is exactly what the server validates and applies', () => {
    const sent = encodeMovementInput(9, { moveX: 0.70710678, moveZ: -0.70710678, toggleFlight: false });
    const r = decodeC2S(jsonCodec.encode(sent) as string);
    expect(r.ok).toBe(true);
    if (r.ok && r.msg.t === 'input') {
      expect(decodeMovementInput(r.msg)).toEqual(decodeMovementInput(sent));
    }
  });
});

describe('JSON codec round trip', () => {
  const s = movedState();
  const view = quantizeView(5, s);
  const combat: CombatView = { h: 5, hp: 120, maxHp: 160, action: 'cast', skillId: 'inkling.bite', as: 1230, marks: 2 };
  const golem: CombatView = {
    h: 6,
    hp: 2400,
    maxHp: 2400,
    action: 'idle',
    as: 1000,
    marks: 0,
    poise: 299.5,
    maxPoise: 300,
    telegraph: { shape: { kind: 'arc', x: 1.5, z: -2.25, facing: 0.785, radius: 3.8, angle: 3.665 }, ticks: 20 },
  };
  const you: SelfView = {
    state: s,
    combat: { h: 1, hp: 990, maxHp: 1000, action: 'move', as: 1200, marks: 0 },
    cooldowns: { attack: 0, skill1: 87, skill2: 0, dodge: 3 },
  };
  const events: NetEvent[] = [
    { type: 'spawn', tick: 1236, h: 7, kind: 'inkling', x: 3.25, z: -4 },
    { type: 'skillStart', tick: 1235, caster: 1, skillId: 'thunder.dashSlash', x: 0, z: 1.5, facing: -1.571 },
    {
      type: 'hit',
      tick: 1235,
      attacker: 1,
      target: 5,
      skillId: 'sword.basic3',
      damage: 187,
      crit: true,
      element: 'thunder',
      weight: 'burst',
      x: 1.2,
      z: 3.4,
      dirX: 0.6,
      dirZ: -0.8,
      knockback: 1.92,
    },
    { type: 'evade', tick: 1236, target: 1, attacker: 0 },
    { type: 'thunderMark', tick: 1236, target: 5, stacks: 3 },
    { type: 'thunderBurst', tick: 1236, target: 5, attacker: 1, damage: 240, x: 1, z: 2 },
    { type: 'stun', tick: 1236, target: 5, ticks: 30 },
    { type: 'poiseBreak', tick: 1236, target: 6 },
    { type: 'telegraph', tick: 1236, caster: 6, shape: { kind: 'rect', x: 1, z: 2, facing: 3.1, length: 2.4, width: 1 }, ticks: 12 },
    { type: 'death', tick: 1236, target: 5, kind: 'inkling', x: 1.01, z: 2.02 },
  ];
  const s2c: S2CMessage[] = [
    {
      t: 'welcome',
      v: PROTOCOL_VERSION,
      id: 'pl_01JEXAMPLE',
      h: 1,
      zone: 'qingyun',
      line: 1,
      tickRate: 30,
      snapshotRate: 15,
      tick: 1234,
      time: 41133.3,
      state: s,
      resume: 'f'.repeat(32),
      aoiEnter: 60,
      aoiLeave: 70,
    },
    { t: 'welcome', v: 2, id: 'pl_Y', h: 2, zone: 'arena', line: 1, tickRate: 30, snapshotRate: 15, tick: 0, time: 0, state: s, resume: 'e'.repeat(32), aoiEnter: 60, aoiLeave: 70, pvp: 'teams', faction: 'red' },
    { t: 'snap', tick: 1236, ack: 88, you, ents: [view, { ...view, h: 6, mode: 'landing' }], cs: [combat, golem], ev: events },
    { t: 'snap', tick: 1238, ack: -1, you: { ...you, state: createMovementState() }, ents: [], cs: [], ev: [] },
    {
      t: 'snap',
      tick: 1240,
      ack: 90,
      you,
      ents: [],
      cs: [],
      ev: [],
      lv: [5, 6],
      en: [
        { id: 'pl_X', kind: 'cultivator', team: 'player', name: '白鶴', view, combat },
        { id: 'zn_X:9', kind: 'stoneGolem', team: 'enemy', name: '', view: { ...view, h: 6 }, combat: golem },
        { id: 'pl_Z', kind: 'cultivator', team: 'player', name: 'z', faction: 'blue', view: { ...view, h: 7 }, combat: { ...combat, h: 7 } },
      ],
    },
    { t: 'pong', id: 9, ct: 100.5, st: 41200.25 },
    { t: 'error', code: 4001, msg: 'version mismatch' },
  ];
  it.each(s2c)('S2C $t', (m) => {
    const r = validateS2C(jsonCodec.decode(jsonCodec.encode(m)));
    expect(r).toEqual({ ok: true, msg: m });
  });

  it('carries the own state bit-exactly', () => {
    const msg: S2CMessage = { t: 'snap', tick: 1, ack: 0, you, ents: [], cs: [], ev: [] };
    const r = validateS2C(jsonCodec.decode(jsonCodec.encode(msg)));
    expect(r.ok && r.msg.t === 'snap' && r.msg.you.state).toEqual(s);
    if (r.ok && r.msg.t === 'snap') {
      for (const k of Object.keys(s) as (keyof MovementState)[]) expect(Object.is(r.msg.you.state[k], s[k])).toBe(true);
    }
  });

  const c2s: C2SMessage[] = [
    GOOD_INPUT as C2SMessage,
    GOOD_COMBAT_INPUT as C2SMessage,
    GOOD_PING as C2SMessage,
    GOOD_HELLO as C2SMessage,
  ];
  it.each(c2s)('C2S $t', (m) => {
    expect(decodeC2S(jsonCodec.encode(m) as string)).toEqual({ ok: true, msg: m });
  });

  it('`you.auto` round-trips and is omitted when absent', () => {
    for (const auto of [true, false, undefined]) {
      const self: SelfView = { ...you, ...(auto === undefined ? {} : { auto }) };
      const msg: S2CMessage = { t: 'snap', tick: 1, ack: 0, you: self, ents: [], cs: [], ev: [] };
      const r = validateS2C(jsonCodec.decode(jsonCodec.encode(msg)));
      expect(r.ok && r.msg.t === 'snap' && r.msg.you.auto).toBe(auto ?? undefined);
    }
    const tampered = JSON.parse(jsonCodec.encode({ t: 'snap', tick: 1, ack: 0, you, ents: [], cs: [], ev: [] }) as string);
    tampered.you.push(7);
    expect(validateS2C(tampered).ok).toBe(false);
  });

  it('packs snapshots compactly', () => {
    const base = { t: 'snap' as const, tick: 1, ack: 0, you, cs: [] as CombatView[], ev: [] as NetEvent[] };
    const text = jsonCodec.encode({ ...base, ents: [view] }) as string;
    expect(text).not.toContain('"altitude"');
    expect(text).not.toContain('"hp"');
    const two = (jsonCodec.encode({ ...base, ents: [view, view] }) as string).length;
    expect(two - text.length).toBeLessThan(60);
    const withCombat = (jsonCodec.encode({ ...base, ents: [], cs: [combat] }) as string).length;
    const withoutCombat = (jsonCodec.encode({ ...base, ents: [] }) as string).length;
    expect(withCombat - withoutCombat).toBeLessThan(45);
    const withHit = (jsonCodec.encode({ ...base, tick: 1236, ents: [], ev: [events[2]!] }) as string).length;
    expect(withHit - withoutCombat).toBeLessThan(80);
  });

  it('encodes a shared view or event once and reuses it for every observer', () => {
    const a = jsonCodec.encode({ t: 'snap', tick: 1236, ack: 0, you, ents: [view], cs: [combat], ev: events });
    const b = jsonCodec.encode({ t: 'snap', tick: 1237, ack: 0, you, ents: [view], cs: [combat], ev: events });
    const ra = validateS2C(jsonCodec.decode(a));
    const rb = validateS2C(jsonCodec.decode(b));
    expect(ra.ok && rb.ok).toBe(true);
    if (ra.ok && rb.ok && ra.msg.t === 'snap' && rb.msg.t === 'snap') expect(rb.msg.ev).toEqual(ra.msg.ev);
  });

  it('rejects malformed snapshot tuples', () => {
    const self = '[[0,0,0,0,0,0,0,0,0],[1,10,10,0,0,0,0],[0,0,0,0]]';
    const snap = (patch: string) => `{"t":"snap","tick":10,"ack":0,"you":${self},"ents":[],"cs":[],"ev":[]${patch}}`;
    expect(validateS2C(jsonCodec.decode(snap(''))).ok).toBe(true);
    const bad = [
      '{"t":"snap","tick":1,"ack":0,"you":[[0,0,0,0,9,0,0,0,0],[1,10,10,0,0,0,0],[0,0,0,0]],"ents":[],"cs":[],"ev":[]}',
      '{"t":"snap","tick":1,"ack":0,"you":[[0,0,0,0,0,0,0,0],[1,10,10,0,0,0,0],[0,0,0,0]],"ents":[],"cs":[],"ev":[]}',
      '{"t":"snap","tick":1,"ack":0,"you":[[0,0,0,0,0,0,0,0,0],[1,10,10,0,0,0,0],[0,0,-1,0]],"ents":[],"cs":[],"ev":[]}',
      '{"t":"snap","tick":1,"ack":0,"you":[0,0,0,0,0,0,0,0,0],"ents":[],"cs":[],"ev":[]}',
      `{"t":"snap","tick":1,"ack":0,"you":${self},"ents":[[0,1,2,3,4,0,5,6]],"cs":[],"ev":[]}`,
      `{"t":"snap","tick":1,"ack":0,"you":${self},"ents":[[1,1,2,3,4,0,5]],"cs":[],"ev":[]}`,
      `{"t":"snap","tick":-1,"ack":0,"you":${self},"ents":[],"cs":[],"ev":[]}`,
      `{"t":"snap","tick":1,"ack":0,"you":${self},"ents":[]}`,
      snap('').replace('"cs":[]', '"cs":[[2,10,10,99,0,0,0]]'),
      snap('').replace('"cs":[]', '"cs":[[2,10,10,2,"constructor",0,0]]'),
      snap('').replace('"cs":[]', '"cs":[[2,10,10,2,"no.such.skill",0,0]]'),
      snap('').replace('"cs":[]', '"cs":[[2,-5,10,0,0,0,0]]'),
      snap('').replace('"cs":[]', '"cs":[[2,10,10,0,0,0,0,null,null,[[7,0,0,1],5]]]'),
      snap('').replace('"ev":[]', '"ev":[[2,0,1,2,"sword.basic1",5,0,0,0,0,0,2,0,0]]'),
      snap('').replace('"ev":[]', '"ev":[[2,0,1,2,"sword.basic1",5,2,0,0,0,0,0,0,0]]'),
      snap('').replace('"ev":[]', '"ev":[[4,-1,1,2]]'),
      snap('').replace('"ev":[]', '"ev":[[4,0,1]]'),
      snap('').replace('"ev":[]', '"ev":[[42,0,1]]'),
      snap('').replace('"ev":[]', '"ev":[["constructor",0,1]]'),
      snap('').replace('"ev":[]', '"ev":[[7,0,70000]]'),
      '{"t":"enter","tick":1,"ents":[["pl_X",0,0,"n",[1,0,0,0,0,0,0,0],[2,10,10,0,0,0,0]]]}',
      '{"t":"enter","tick":1,"ents":[["pl_X",9,0,"n",[1,0,0,0,0,0,0,0],[1,10,10,0,0,0,0]]]}',
      '{"t":"welcome","v":2,"id":"x","h":1,"zone":"z","line":1,"tickRate":30,"snapshotRate":15,"tick":0,"time":0,"state":{"x":0,"z":0,"altitude":0,"facing":0,"mode":"ground","vx":0,"vz":0,"vy":0,"modeTime":0},"resume":"a","aoiEnter":1,"aoiLeave":2,"pvp":"ffa"}',
      '{"t":"leave","tick":1,"hs":[1.5]}',
      '{"t":"teleport"}',
    ];
    for (const text of bad) expect(validateS2C(jsonCodec.decode(text)), text).toMatchObject({ ok: false });
  });
});

describe('combat input on the wire', () => {
  it('encodes aim, edge-triggered buttons and viewTick; omits them when empty', () => {
    const msg = encodeInput(4, {
      move: { moveX: 0.5, moveZ: 0, toggleFlight: false },
      aimX: 0.6,
      aimZ: -0.8,
      pressed: { attack: true, dodge: true },
      viewTick: 1234.7,
    });
    expect(msg).toEqual({ t: 'input', seq: 4, mx: 64, mz: 0, fl: false, ax: 95, az: -127, b: 0b1001, vt: 1234 });
    expect(encodeInput(5, { move: { moveX: 0, moveZ: 0, toggleFlight: false }, aimX: 0, aimZ: 0, pressed: {} })).toEqual({
      t: 'input',
      seq: 5,
      mx: 0,
      mz: 0,
      fl: false,
    });
    const junk = encodeInput(6, {
      move: { moveX: 0, moveZ: 0, toggleFlight: false },
      aimX: Number.NaN,
      aimZ: Number.POSITIVE_INFINITY,
      pressed: { attack: 1 as unknown as boolean },
      viewTick: -3,
    });
    expect(junk).toEqual({ t: 'input', seq: 6, mx: 0, mz: 0, fl: false });
  });

  it('decodes into what the combat sim consumes', () => {
    const d = decodeInput({ t: 'input', seq: 1, mx: 127, mz: -127, fl: true, ax: 127, az: 0, b: 0b0110, vt: 99 });
    expect(d).toEqual({ move: { moveX: 1, moveZ: -1, toggleFlight: true }, aimX: 1, aimZ: 0, buttons: 6, viewTick: 99 });
    expect(pressedFromBits(d.buttons)).toEqual({ skill1: true, skill2: true });
    expect(buttonBits({ skill1: true, skill2: true })).toBe(6);
  });

  it('validates the new fields strictly', () => {
    const bad: unknown[] = [
      { ...GOOD_COMBAT_INPUT, ax: 128 },
      { ...GOOD_COMBAT_INPUT, az: 0.5 },
      { ...GOOD_INPUT, ax: 3 },
      { ...GOOD_INPUT, az: 3 },
      { ...GOOD_COMBAT_INPUT, ax: Number.NaN },
      { ...GOOD_COMBAT_INPUT, b: 16 },
      { ...GOOD_COMBAT_INPUT, b: -1 },
      { ...GOOD_COMBAT_INPUT, b: true },
      { ...GOOD_COMBAT_INPUT, vt: -1 },
      { ...GOOD_COMBAT_INPUT, vt: 1.5 },
      { ...GOOD_COMBAT_INPUT, vt: '5' },
      { ...GOOD_COMBAT_INPUT, damage: 9999 },
      { ...GOOD_COMBAT_INPUT, hp: 1000 },
      { ...GOOD_COMBAT_INPUT, pressed: { attack: true } },
    ];
    for (const m of bad) expect(validateC2S(m).ok, JSON.stringify(m)).toBe(false);
    expect(validateC2S({ ...GOOD_COMBAT_INPUT, b: 0 }).ok).toBe(true);
    expect(validateC2S({ ...GOOD_COMBAT_INPUT, ax: 0, az: 0 }).ok).toBe(true);
  });

  it('validates the autoplay toggle strictly', () => {
    expect(validateC2S({ t: 'auto', on: true })).toEqual({ ok: true, msg: { t: 'auto', on: true } });
    expect(decodeC2S(jsonCodec.encode({ t: 'auto', on: false }) as string)).toEqual({ ok: true, msg: { t: 'auto', on: false } });
    const bad: unknown[] = [
      { t: 'auto' },
      { t: 'auto', on: 1 },
      { t: 'auto', on: 'true' },
      { t: 'auto', on: null },
      { t: 'auto', on: true, anchor: { x: 0, z: 0 } },
      { t: 'auto', on: true, leash: 999 },
    ];
    for (const m of bad) expect(validateC2S(m).ok, JSON.stringify(m)).toBe(false);
  });

  it('a fully loaded input stays far below the message size limit', () => {
    const max = { t: 'input', seq: LIMITS.maxSeq, mx: -127, mz: -127, fl: true, ax: -127, az: -127, b: 15, vt: LIMITS.maxTick };
    expect((jsonCodec.encode(max as C2SMessage) as string).length).toBeLessThan(LIMITS.maxClientMessageBytes / 4);
  });
});

describe('replication of the combat sim', () => {
  function fight() {
    const w = createCombatWorld({ seed: 3, idPrefix: 'zn_T' });
    const hero = spawnPlayer(w, { id: 'pl_H', x: 0, z: 0 });
    const ink = spawnEnemy(w, 'inkling', 0, 1.5);
    const golem = spawnEnemy(w, 'stoneGolem', 2, 2);
    const handles = new Map([
      [hero, 1],
      [ink, 2],
      [golem, 3],
    ]);
    const all: CombatEvent[] = [];
    for (let t = 0; t < 60; t++) {
      const pressed = t === 2 || t === 12 || t === 24 ? { attack: true } : t === 40 ? { skill2: true } : {};
      const inputs = new Map([[hero, { move: { moveX: 0, moveZ: 0, toggleFlight: false }, aimX: 0, aimZ: 1, pressed }]]);
      all.push(...stepCombat(w, inputs));
    }
    return { w, hero, ink, golem, handles, all };
  }

  it('round-trips every event type the sim produced through the wire, ids mapped through handles', () => {
    const { handles, all } = fight();
    const ids = new Map([...handles].map(([id, h]) => [h, id]));
    const types = new Set(all.map((e) => e.type));
    expect(types).toContain('hit');
    expect(types).toContain('death');
    for (const e of all) {
      const net = toNetEvent(e, (id) => handles.get(id) ?? 0, 1000);
      expect(net.tick).toBe(e.tick + 1000);
      const snapTick = net.tick + 1;
      const msg: S2CMessage = {
        t: 'snap',
        tick: snapTick,
        ack: 0,
        you: { state: createMovementState(), combat: { h: 1, hp: 1, maxHp: 1, action: 'idle', as: 0, marks: 0 }, cooldowns: { attack: 0, skill1: 0, skill2: 0, dodge: 0 } },
        ents: [],
        cs: [],
        ev: [net],
      };
      const r = validateS2C(jsonCodec.decode(jsonCodec.encode(msg)));
      expect(r.ok).toBe(true);
      if (!r.ok || r.msg.t !== 'snap') continue;
      const back = fromNetEvent(r.msg.ev[0]!, (h) => ids.get(h) ?? `#${h}`);
      expect({ ...back, tick: back.tick - 1000 }).toEqual(roughly(e));
    }
  });

  it('a combat view reproduces the sim view fields at the snapshot tick, and runs forward on its own', () => {
    const w = createCombatWorld({ seed: 1, idPrefix: 'zn_T' });
    const golem = spawnEnemy(w, 'stoneGolem', 0, 0);
    spawnPlayer(w, { id: 'pl_H', x: 0, z: 2.5 });
    let checked = 0;
    for (let t = 0; t < 200; t++) {
      stepCombat(w, new Map());
      const v = getEntity(w, golem)!;
      const tick = t + 500;
      const cv = combatViewOf(9, v, tick);
      const f = combatFieldsAt(cv, tick);
      expect(f.action).toBe(v.action);
      expect(f.skillId).toBe(v.skillId);
      expect(f.skillPhase).toBe(v.skillPhase);
      expect(f.actionTime).toBeCloseTo(v.actionTime, 9);
      expect(f.invulnerable).toBe(v.invulnerable);
      expect(f.poise).toBeCloseTo(v.poise!, 1);
      if (v.telegraph) {
        checked++;
        expect(f.telegraph!.remaining).toBeCloseTo(v.telegraph.remaining, 9);
        expect(f.telegraph!.total).toBeCloseTo(v.telegraph.total, 9);
        const later = combatFieldsAt(cv, tick + 1);
        expect(later.actionTime).toBeCloseTo(v.actionTime + 1 / 30, 9);
      }
      const again = combatViewOf(9, v, tick);
      expect(combatViewsEqual(cv, again)).toBe(true);
    }
    expect(checked).toBeGreaterThan(5);
  });

  it('the own player view carries cooldowns in ticks', () => {
    const { w, hero } = fight();
    const self = selfViewOf(1, getEntity(w, hero)!, 77);
    expect(self.state).toBe(getEntity(w, hero)!.movement);
    expect(Number.isInteger(self.cooldowns.skill2)).toBe(true);
    expect(self.cooldowns.skill2).toBeGreaterThan(0);
    expect(cooldownSecondsAt(self.cooldowns, 0).skill2).toBeCloseTo(getEntity(w, hero)!.cooldowns!.skill2!, 6);
  });
});

function roughly(e: CombatEvent): unknown {
  const near = (v: number, digits: number) => expect.closeTo(v, digits);
  const out: Record<string, unknown> = { ...e };
  for (const k of ['x', 'z']) if (typeof out[k] === 'number') out[k] = near(out[k] as number, 2);
  for (const k of ['facing', 'dirX', 'dirZ']) if (typeof out[k] === 'number') out[k] = near(out[k] as number, 3);
  if (typeof out.knockback === 'number') out.knockback = near(out.knockback as number, 2);
  if (e.type === 'telegraph') {
    out.duration = near(e.duration, 9);
    out.shape = expect.objectContaining({ kind: e.shape.kind, x: near(e.shape.x, 2), z: near(e.shape.z, 2) });
  }
  if (e.type === 'stun') out.duration = near(e.duration, 9);
  return out;
}

describe('quantizeView', () => {
  it('rounds to the documented precision and normalises -0', () => {
    const v = quantizeView(3, { ...createMovementState(1.23456, -0.001), vx: 5.96, vz: -0.04 });
    expect(v).toMatchObject({ h: 3, x: 1.23, z: 0, vx: 6, vz: 0 });
    expect(Object.is(v.z, 0)).toBe(true);
    expect(Object.is(v.vz, 0)).toBe(true);
  });
});
