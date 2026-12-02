import { describe, expect, it } from 'vitest';
import { createMovementState, stepMovement, type MovementState } from '../movement';
import {
  LIMITS,
  PROTOCOL_VERSION,
  decodeMovementInput,
  encodeMovementInput,
  isValidName,
  jsonCodec,
  quantizeView,
  simulatedInput,
  validateC2S,
  validateS2C,
  wireMovementInput,
  type C2SMessage,
  type S2CMessage,
} from './index';

const GOOD_INPUT = { t: 'input', seq: 7, mx: 127, mz: -64, fl: false };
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
  it.each([GOOD_INPUT, GOOD_PING, GOOD_HELLO, { ...GOOD_HELLO, resume: 'a'.repeat(32) }])(
    '%o',
    (m) => {
      const r = validateC2S(m);
      expect(r.ok).toBe(true);
      if (r.ok) {
        expect(r.msg).toEqual(m);
        expect(r.msg).not.toBe(m); // fresh object, never the caller's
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
    // Inputs are intents only: a client cannot smuggle positions or speeds.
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
    expect(jsonCodec.decode(new Uint8Array([123, 125]))).toBeUndefined(); // binary frame on a text codec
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
    expect(isValidName('𠀀'.repeat(16))).toBe(true); // astral CJK: 2 units each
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
    { t: 'snap', tick: 1236, ack: 88, you: s, ents: [view, { ...view, h: 6, mode: 'landing' }] },
    { t: 'snap', tick: 1238, ack: -1, you: createMovementState(), ents: [] },
    { t: 'enter', tick: 1236, ents: [{ id: 'pl_X', kind: 'player', name: '白鶴', view }] },
    { t: 'leave', tick: 1240, hs: [5, 6] },
    { t: 'pong', id: 9, ct: 100.5, st: 41200.25 },
    { t: 'error', code: 4001, msg: 'version mismatch' },
  ];
  it.each(s2c)('S2C $t', (m) => {
    const r = validateS2C(jsonCodec.decode(jsonCodec.encode(m)));
    expect(r).toEqual({ ok: true, msg: m });
  });

  it('carries the own state bit-exactly', () => {
    const r = validateS2C(jsonCodec.decode(jsonCodec.encode({ t: 'snap', tick: 1, ack: 0, you: s, ents: [] })));
    expect(r.ok && r.msg.t === 'snap' && r.msg.you).toEqual(s);
    if (r.ok && r.msg.t === 'snap') {
      for (const k of Object.keys(s) as (keyof MovementState)[]) expect(Object.is(r.msg.you[k], s[k])).toBe(true);
    }
  });

  const c2s: C2SMessage[] = [
    GOOD_INPUT as C2SMessage,
    GOOD_PING as C2SMessage,
    GOOD_HELLO as C2SMessage,
  ];
  it.each(c2s)('C2S $t', (m) => {
    expect(decodeC2S(jsonCodec.encode(m) as string)).toEqual({ ok: true, msg: m });
  });

  it('packs snapshots compactly', () => {
    const text = jsonCodec.encode({ t: 'snap', tick: 1, ack: 0, you: s, ents: [view] }) as string;
    expect(text).not.toContain('"altitude"');
    // A quantized remote entity costs well under 60 bytes of JSON.
    const one = (jsonCodec.encode({ t: 'snap', tick: 1, ack: 0, you: s, ents: [view, view] }) as string).length;
    expect(one - text.length).toBeLessThan(60);
  });

  it('rejects malformed snapshot tuples', () => {
    const bad = [
      '{"t":"snap","tick":1,"ack":0,"you":[0,0,0,0,9,0,0,0,0],"ents":[]}', // mode index out of range
      '{"t":"snap","tick":1,"ack":0,"you":[0,0,0,0,0,0,0,0],"ents":[]}', // short state tuple
      '{"t":"snap","tick":1,"ack":0,"you":[0,0,0,0,0,0,0,0,0],"ents":[[0,1,2,3,4,0,5,6]]}', // handle 0
      '{"t":"snap","tick":1,"ack":0,"you":[0,0,0,0,0,0,0,0,0],"ents":[[1,1,2,3,4,0,5]]}', // short view
      '{"t":"snap","tick":-1,"ack":0,"you":[0,0,0,0,0,0,0,0,0],"ents":[]}',
      '{"t":"leave","tick":1,"hs":[1.5]}',
      '{"t":"teleport"}',
    ];
    for (const text of bad) expect(validateS2C(jsonCodec.decode(text)).ok).toBe(false);
  });
});

describe('quantizeView', () => {
  it('rounds to the documented precision and normalises -0', () => {
    const v = quantizeView(3, { ...createMovementState(1.23456, -0.001), vx: 5.96, vz: -0.04 });
    expect(v).toMatchObject({ h: 3, x: 1.23, z: 0, vx: 6, vz: 0 });
    expect(Object.is(v.z, 0)).toBe(true);
    expect(Object.is(v.vz, 0)).toBe(true);
  });
});
