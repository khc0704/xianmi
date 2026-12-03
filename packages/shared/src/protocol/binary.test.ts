import { describe, expect, it } from 'vitest';
import { createCombatWorld, getEntities, spawnEnemy, spawnPlayer, stepCombat, type CombatEvent } from '../combat';
import { createMovementState, stepMovement, type MovementState } from '../movement';
import {
  LIMITS,
  PROTOCOL_VERSION,
  WIRE_SKILL_IDS,
  binaryCodec,
  combatViewOf,
  cooldownTicks,
  encodeInput,
  jsonCodec,
  quantizeView,
  toNetEvent,
  validateC2S,
  validateS2C,
  type C2SMessage,
  type EntityEnter,
  type S2CMessage,
  type SnapshotMsg,
} from './index';

function seeded(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function movedState(): MovementState {
  let s = createMovementState(12.345678, -98.7654321);
  for (let i = 0; i < 9; i++) s = stepMovement(s, { moveX: 0.3, moveZ: -0.7, toggleFlight: i === 2 }, 1 / 30);
  return s;
}

function battle() {
  const w = createCombatWorld({ seed: 5, idPrefix: 'zn_B' });
  const hero = spawnPlayer(w, { id: 'pl_H', x: 0, z: 0 });
  spawnEnemy(w, 'inkling', 0, 1.5);
  spawnEnemy(w, 'inkling', -1, 1.2);
  spawnEnemy(w, 'stoneGolem', 2, 2.5);
  const handles = new Map<string, number>();
  const handleOf = (id: string) => {
    if (!handles.has(id)) handles.set(id, handles.size + 1);
    return handles.get(id)!;
  };
  const events: CombatEvent[] = [];
  const messages: S2CMessage[] = [];
  for (let t = 0; t < 240; t++) {
    const pressed = t % 9 === 2 ? { attack: true } : t === 40 ? { skill2: true } : t === 90 ? { skill1: true } : t === 130 ? { dodge: true } : {};
    const inputs = new Map([[hero, { move: { moveX: t > 150 ? 0.4 : 0, moveZ: 0, toggleFlight: t === 200 }, aimX: 0.2, aimZ: 1, pressed }]]);
    const evs = stepCombat(w, inputs);
    events.push(...evs);
    const tick = 5000 + t;
    const views = [...getEntities(w)];
    const self = views.find((v) => v.id === hero)!;
    messages.push({
      t: 'snap',
      tick,
      ack: t - 1,
      you: { state: self.movement, combat: combatViewOf(handleOf(hero), self, tick), cooldowns: cooldownTicks(self), ...(t % 3 === 0 ? { auto: t % 2 === 0 } : {}) },
      ents: views.filter((v) => v.id !== hero).map((v) => quantizeView(handleOf(v.id), v.movement)),
      cs: views.map((v) => combatViewOf(handleOf(v.id), v, tick)),
      ev: evs.map((e) => toNetEvent(e, handleOf, 5000)),
      ...(t % 5 === 0 ? { rt: [{ h: 3, every: 2 }, { h: 2, every: 3 }, { h: 4, every: 1 }] } : {}),
      ...(t % 7 === 0 ? { lv: [1, 3, 9, 65535] } : {}),
    });
  }
  const enter: EntityEnter[] = [...getEntities(w)].map((v) => ({
    id: v.id,
    kind: v.kind,
    team: v.team,
    name: v.team === 'player' ? '青雲子 🗡' : '',
    ...(v.team === 'player' ? { faction: 'azure' } : {}),
    view: quantizeView(handleOf(v.id), v.movement),
    combat: combatViewOf(handleOf(v.id), v, 5300),
  }));
  const last = messages[messages.length - 1] as SnapshotMsg;
  messages.push({ ...last, tick: last.tick + 2, ev: [], en: enter });
  return { events, messages };
}

const { events, messages: SIM_MESSAGES } = battle();

const { rt: _rt, lv: _lv, en: _en, ...lastSnap } = SIM_MESSAGES[SIM_MESSAGES.length - 1] as SnapshotMsg;
const EMPTY_SNAP: SnapshotMsg = { ...lastSnap, tick: 99, ents: [], cs: [], ev: [] };

const OTHER_S2C: S2CMessage[] = [
  EMPTY_SNAP,
  { ...EMPTY_SNAP, lv: [3, 1, 65535] },
  { t: 'pong', id: 7, ct: 1234.5678, st: 99999.25 },
  { t: 'error', code: 4003, msg: 'too many invalid messages' },
  {
    t: 'welcome',
    v: PROTOCOL_VERSION,
    id: 'pl_X',
    h: 4,
    zone: 'qingyun',
    line: 1,
    tickRate: 30,
    snapshotRate: 15,
    tick: 1234,
    time: 5678.9,
    state: movedState(),
    resume: 'a'.repeat(32),
    aoiEnter: 60,
    aoiLeave: 70,
    pvp: 'duel',
    faction: 'azure',
  },
];

const C2S: C2SMessage[] = [
  { t: 'hello', v: PROTOCOL_VERSION, name: '青雲子', resume: 'b'.repeat(32) },
  encodeInput(0, { move: { moveX: 0, moveZ: 0, toggleFlight: false }, aimX: 0, aimZ: 0, pressed: {} }),
  encodeInput(41, { move: { moveX: -1, moveZ: 0.5, toggleFlight: true }, aimX: 0.3, aimZ: -0.9, pressed: { attack: true, dodge: true }, viewTick: 123456789 }),
  { t: 'input', seq: LIMITS.maxSeq, mx: -127, mz: 127, fl: false, ax: -127, az: 127, b: 15, vt: LIMITS.maxTick },
  { t: 'ping', id: 3, ct: 12345.678 },
  { t: 'auto', on: true },
  { t: 'auto', on: false },
];

const ALL: Array<C2SMessage | S2CMessage> = [...SIM_MESSAGES, ...OTHER_S2C, ...C2S];

function validate(m: C2SMessage | S2CMessage, raw: unknown) {
  return ['hello', 'input', 'ping', 'auto'].includes(m.t) ? validateC2S(raw) : validateS2C(raw);
}

describe('binary codec', () => {
  it('the sim produced every event type the codec has to carry', () => {
    const types = new Set(events.map((e) => e.type));
    for (const t of ['spawn', 'skillStart', 'hit', 'death', 'telegraph'] as const) expect(types, t).toContain(t);
  });

  it('round-trips every message exactly like the JSON codec does', () => {
    for (const m of ALL) {
      const fromBinary = validate(m, binaryCodec.decode(binaryCodec.encode(m)));
      const fromJson = validate(m, jsonCodec.decode(jsonCodec.encode(m)));
      expect(fromBinary.ok, m.t).toBe(true);
      expect(fromBinary).toEqual(fromJson);
    }
  });

  it('keeps the own state bit-exact', () => {
    const snap = SIM_MESSAGES.find((m): m is Extract<S2CMessage, { t: 'snap' }> => m.t === 'snap')!;
    const back = binaryCodec.decode(binaryCodec.encode(snap)) as { you: { state: MovementState } };
    for (const k of Object.keys(snap.you.state) as (keyof MovementState)[]) {
      expect(Object.is(back.you.state[k], snap.you.state[k]), k).toBe(true);
    }
  });

  it('is several times smaller than JSON on snapshots and inputs', () => {
    let json = 0;
    let bin = 0;
    for (const m of SIM_MESSAGES) {
      json += (jsonCodec.encode(m) as string).length;
      bin += (binaryCodec.encode(m) as Uint8Array).length;
    }
    expect(bin / json).toBeLessThan(0.45);
    const input = C2S[2]!;
    expect((binaryCodec.encode(input) as Uint8Array).length).toBeLessThanOrEqual(16);
    expect((binaryCodec.encode(C2S[3]!) as Uint8Array).length).toBeLessThan(LIMITS.maxClientMessageBytes / 16);
  });

  it('a moving entity costs about 14 bytes', () => {
    const base: S2CMessage = { ...(SIM_MESSAGES[0] as Extract<S2CMessage, { t: 'snap' }>), ents: [], cs: [], ev: [], rt: [] };
    const ents = Array.from({ length: 50 }, (_, i) =>
      quantizeView(i + 1, { ...createMovementState(120.37 + i, -310.52), facing: 2.71, vx: 5.9, vz: -2.1 }),
    );
    const empty = (binaryCodec.encode(base) as Uint8Array).length;
    const full = (binaryCodec.encode({ ...base, ents }) as Uint8Array).length;
    expect((full - empty) / ents.length).toBeLessThanOrEqual(14);
  });

  it('hands out frames the caller owns: later encodes never overwrite earlier frames', () => {
    const first = ALL.map((m) => binaryCodec.encode(m) as Uint8Array);
    const copies = first.map((b) => Uint8Array.from(b));
    for (let i = 0; i < 5000; i++) binaryCodec.encode(ALL[i % ALL.length]!);
    first.forEach((b, i) => expect(b).toEqual(copies[i]));
    for (const b of first) expect(binaryCodec.decode(b)).toBeDefined();
  });

  it('pins the skill table: changing it requires a PROTOCOL_VERSION bump', () => {
    expect({ version: PROTOCOL_VERSION, skills: WIRE_SKILL_IDS }).toEqual({
      version: 4,
      skills: [
        'golem.slam',
        'golem.sweep',
        'inkling.bite',
        'move.dodge',
        'sword.basic1',
        'sword.basic2',
        'sword.basic3',
        'thunder.dashSlash',
        'thunder.heavenCall',
      ],
    });
  });

  it('rejects text frames, empty frames, unknown types, trailing and missing bytes', () => {
    expect(binaryCodec.decode('{"t":"ping","id":1,"ct":0}')).toBeUndefined();
    expect(binaryCodec.decode(new Uint8Array())).toBeUndefined();
    expect(binaryCodec.decode(Uint8Array.of(0x7f))).toBeUndefined();
    for (const m of ALL) {
      const b = binaryCodec.encode(m) as Uint8Array;
      if (['hello', 'welcome', 'error'].includes(m.t)) continue;
      const longer = new Uint8Array(b.length + 1);
      longer.set(b);
      expect(binaryCodec.decode(longer), `${m.t} + 1 byte`).toBeUndefined();
      for (let cut = 1; cut < b.length; cut += Math.max(1, Math.floor(b.length / 13))) {
        expect(binaryCodec.decode(b.subarray(0, cut)), `${m.t} cut at ${cut}`).toBeUndefined();
      }
    }
  });

  it('rejects out-of-range enum indexes, unknown flag bits, overlong varints and invalid UTF-8', () => {
    const input = binaryCodec.encode(C2S[2]!) as Uint8Array;
    const flags = Uint8Array.from(input);
    flags[1] = flags[1]! | 0x80;
    expect(binaryCodec.decode(flags)).toBeUndefined();
    expect(binaryCodec.decode(Uint8Array.of(4, 2))).toBeUndefined();
    expect(binaryCodec.decode(Uint8Array.of(3, 0x81, 0x00, 0, 0, 0, 0, 0, 0, 0, 0))).toBeUndefined();
    expect(binaryCodec.decode(Uint8Array.of(3, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0x01))).toBeUndefined();
    expect(binaryCodec.decode(Uint8Array.of(1, 0xc0, 0x80))).toBeUndefined();
    const snap = binaryCodec.encode(EMPTY_SNAP) as Uint8Array;
    expect(snap[snap.length - 1]).toBe(0);
    expect(binaryCodec.decode(Uint8Array.of(...snap.subarray(0, snap.length - 1), 0xff, 0x7f))).toBeUndefined();
  });

  it('decoded values still go through validation (handles, ranges)', () => {
    const tooBig = binaryCodec.encode({ ...EMPTY_SNAP, lv: [70000] });
    expect(validateS2C(binaryCodec.decode(tooBig)).ok).toBe(false);
    const badAxis = Uint8Array.from(binaryCodec.encode(C2S[1]!) as Uint8Array);
    badAxis[3] = 0x80;
    expect(validateC2S(binaryCodec.decode(badAxis)).ok).toBe(false);
  });
});

describe('binary decoder fuzzing', () => {
  const frames = ALL.map((m) => binaryCodec.encode(m) as Uint8Array);

  function check(data: Uint8Array): void {
    const raw = binaryCodec.decode(data);
    if (raw === undefined) return;
    const c = validateC2S(raw);
    const s = validateS2C(raw);
    if (c.ok) expect(validateC2S(binaryCodec.decode(binaryCodec.encode(c.msg))).ok).toBe(true);
    if (s.ok) expect(validateS2C(binaryCodec.decode(binaryCodec.encode(s.msg))).ok).toBe(true);
  }

  it('never throws on random bytes', () => {
    const rnd = seeded(1);
    for (let i = 0; i < 20_000; i++) {
      const len = Math.floor(rnd() * 64);
      const data = new Uint8Array(len);
      for (let k = 0; k < len; k++) data[k] = Math.floor(rnd() * 256);
      if (len > 0) data[0] = Math.floor(rnd() * 24);
      check(data);
    }
  });

  it('never throws on mutated valid frames (bit flips, splices, truncations, repeats)', () => {
    const rnd = seeded(2);
    let accepted = 0;
    for (let i = 0; i < 30_000; i++) {
      const src = frames[Math.floor(rnd() * frames.length)]!;
      let data = Uint8Array.from(src);
      const ops = 1 + Math.floor(rnd() * 3);
      for (let o = 0; o < ops; o++) {
        const at = Math.floor(rnd() * data.length);
        const kind = Math.floor(rnd() * 5);
        if (kind === 0) data[at] = data[at]! ^ (1 << Math.floor(rnd() * 8));
        else if (kind === 1) data[at] = Math.floor(rnd() * 256);
        else if (kind === 2) data = data.subarray(0, at);
        else if (kind === 3) data = Uint8Array.of(...data.subarray(0, at), Math.floor(rnd() * 256), ...data.subarray(at));
        else data = Uint8Array.of(...data.subarray(0, at), ...data.subarray(at, at + 8), ...data.subarray(at));
      }
      if (binaryCodec.decode(data) !== undefined) accepted++;
      check(data);
    }
    expect(accepted).toBeGreaterThan(0);
  });

  it('huge declared counts and lengths are rejected without allocating', () => {
    const snap = Uint8Array.of(17, 1, 0);
    expect(binaryCodec.decode(Uint8Array.of(...snap, 0xff, 0xff, 0xff, 0x0f))).toBeUndefined();
    expect(binaryCodec.decode(Uint8Array.of(18, 1, 0xff, 0xff, 0x03))).toBeUndefined();
    expect(binaryCodec.decode(Uint8Array.of(18, 1, 1, 0xff, 0xff, 0x03, 0x41))).toBeUndefined();
  });
});
