import { describe, expect, it } from 'vitest';
import {
  MOVEMENT,
  MOVEMENT_DT,
  createMovementState,
  isWithinMovementBounds,
  stepMovement,
  type MovementInput,
  type MovementState,
} from '@xianmi/shared';
import { encodeMovementInput, wireMovementInput, type InputMsg } from '@xianmi/shared/protocol';
import { RecordingSink, roomOptions, seededRandom } from './test-util';
import { ZoneRoom, type Player } from './zone-room';

const RIGHT: MovementInput = { moveX: 1, moveZ: 0, toggleFlight: false };
const LEFT: MovementInput = { moveX: -1, moveZ: 0, toggleFlight: false };

function input(seq: number, i: MovementInput): InputMsg {
  return encodeMovementInput(seq, i);
}

/** Join a player at an exact position with a fresh recording sink. */
function joinAt(room: ZoneRoom, id: string, x: number, z: number) {
  const sink = new RecordingSink();
  const p = room.join(id, id, sink, createMovementState(x, z))!;
  expect(p).toBeDefined();
  return { p, sink };
}

describe('ZoneRoom determinism', () => {
  /** Run a scripted session with pseudo-random inputs, joins, gaps (starvation) and a leave. */
  function runScript(seed: number) {
    const room = new ZoneRoom(roomOptions({ random: seededRandom(seed), spawn: { x: 0, z: 0, radius: 30 } }));
    const rnd = seededRandom(seed + 1000);
    const sinks: RecordingSink[] = [];
    const players: Player[] = [];
    const seqs: number[] = [];
    for (let i = 0; i < 6; i++) {
      const sink = new RecordingSink();
      sinks.push(sink);
      players.push(room.join(`pl_${i}`, `p${i}`, sink)!);
      seqs.push(0);
    }
    for (let t = 0; t < 600; t++) {
      players.forEach((p, i) => {
        if (p.removed) return;
        const r = rnd();
        if (r < 0.1) return; // late packet: starve this tick
        const n = r > 0.95 ? 2 : 1; // occasional burst
        for (let k = 0; k < n; k++) {
          const msg = input(seqs[i]!++, {
            moveX: rnd() * 2 - 1,
            moveZ: rnd() * 2 - 1,
            toggleFlight: rnd() < 0.02,
          });
          room.queueInput(p, msg);
        }
      });
      if (t === 400) room.leave('pl_3');
      room.step();
    }
    return { states: players.map((p) => p.state), frames: sinks.map((s) => s.frames) };
  }

  it('same joins + inputs produce identical states and identical outgoing frames', () => {
    const a = runScript(42);
    const b = runScript(42);
    expect(b.states).toEqual(a.states);
    expect(b.frames).toEqual(a.frames);
    expect(a.frames[0]!.length).toBeGreaterThan(250);
  });

  it('the authority is exactly the shared simulation (what client prediction runs)', () => {
    const room = new ZoneRoom(roomOptions());
    const { p } = joinAt(room, 'pl_a', 3, -2);
    let local: MovementState = createMovementState(3, -2);
    const rnd = seededRandom(5);
    for (let seq = 0; seq < 200; seq++) {
      const raw = { moveX: rnd() * 2 - 1, moveZ: rnd() * 2 - 1, toggleFlight: seq % 47 === 0 };
      room.queueInput(p, input(seq, raw));
      room.step();
      local = stepMovement(local, wireMovementInput(raw), MOVEMENT_DT);
      expect(p.state).toEqual(local);
    }
  });
});

describe('anti-cheat: the client cannot move faster than the simulation allows', () => {
  const TICKS = 90;
  const maxDistance = MOVEMENT.groundSpeed * TICKS * MOVEMENT_DT + 1e-9;

  it('flooding inputs (10 per tick) moves exactly as far as one per tick', () => {
    const honestRoom = new ZoneRoom(roomOptions());
    const cheatRoom = new ZoneRoom(roomOptions());
    const honest = joinAt(honestRoom, 'pl_h', 0, 0).p;
    const cheat = joinAt(cheatRoom, 'pl_c', 0, 0).p;
    let seq = 0;
    for (let t = 0; t < TICKS; t++) {
      honestRoom.queueInput(honest, input(t, RIGHT));
      for (let k = 0; k < 10; k++) cheatRoom.queueInput(cheat, input(seq++, RIGHT));
      honestRoom.step();
      cheatRoom.step();
      expect(Math.hypot(cheat.state.vx, cheat.state.vz)).toBeLessThanOrEqual(MOVEMENT.groundSpeed + 1e-9);
    }
    expect(cheat.state.x).toBeLessThanOrEqual(maxDistance);
    expect(cheat.state.x).toBeCloseTo(honest.state.x, 9);
  });

  it('a lag switch (hold inputs, then burst) gains nothing', () => {
    const room = new ZoneRoom(roomOptions());
    const { p } = joinAt(room, 'pl_l', 0, 0);
    let seq = 0;
    for (let t = 0; t < TICKS; t++) {
      if (t % 30 === 29) for (let k = 0; k < 30; k++) room.queueInput(p, input(seq++, RIGHT));
      room.step();
    }
    expect(p.state.x).toBeLessThanOrEqual(maxDistance);
  });

  it('oversized diagonal axes are clamped to unit length', () => {
    const room = new ZoneRoom(roomOptions());
    const { p } = joinAt(room, 'pl_d', 0, 0);
    for (let t = 0; t < TICKS; t++) {
      room.queueInput(p, { t: 'input', seq: t, mx: 127, mz: 127, fl: false });
      room.step();
    }
    expect(Math.hypot(p.state.x, p.state.z)).toBeLessThanOrEqual(maxDistance);
  });

  it('toggle spam never leaves the movement bounds', () => {
    const room = new ZoneRoom(roomOptions());
    const { p } = joinAt(room, 'pl_t', 0, 0);
    for (let t = 0; t < 300; t++) {
      room.queueInput(p, input(t, { moveX: 1, moveZ: 1, toggleFlight: true }));
      room.step();
      expect(isWithinMovementBounds(p.state)).toBe(true);
      expect(p.state.altitude).toBeLessThanOrEqual(MOVEMENT.flightAltitude);
    }
  });

  it('a starved player coasts briefly then stops (no free movement while silent)', () => {
    const room = new ZoneRoom(roomOptions());
    const { p } = joinAt(room, 'pl_s', 0, 0);
    for (let t = 0; t < 30; t++) {
      room.queueInput(p, input(t, RIGHT));
      room.step();
    }
    const x0 = p.state.x;
    for (let t = 0; t < 60; t++) room.step();
    expect(p.state.vx).toBe(0);
    // Coasting: at most a handful of decaying ticks plus deceleration.
    expect(p.state.x - x0).toBeLessThan(MOVEMENT.groundSpeed * 6 * MOVEMENT_DT);
  });

  it('the world edge holds', () => {
    const room = new ZoneRoom(roomOptions({ worldHalfExtent: 20 }));
    const { p } = joinAt(room, 'pl_e', 18, 0);
    for (let t = 0; t < 60; t++) {
      room.queueInput(p, input(t, RIGHT));
      room.step();
    }
    expect(p.state.x).toBe(20);
    expect(p.state.vx).toBe(0);
  });
});

describe('snapshots', () => {
  it('ack is the last applied input; `you` is the exact authoritative state', () => {
    const room = new ZoneRoom(roomOptions());
    const { p, sink } = joinAt(room, 'pl_a', 0, 0);
    let checked = 0;
    for (let seq = 0; seq < 10; seq++) {
      room.queueInput(p, input(seq, RIGHT));
      room.step();
      const snap = sink.lastSnap();
      if (snap?.tick === room.tick) {
        expect(snap.ack).toBe(seq); // seq k is applied on tick k + 1
        expect(snap.you).toBe(p.state);
        checked++;
      }
    }
    expect(checked).toBe(5);
  });

  it('each player gets snapshots at snapshotRate, staggered across ticks', () => {
    const room = new ZoneRoom(roomOptions({ ticksPerSnapshot: 2 }));
    const a = joinAt(room, 'pl_a', 0, 0); // handle 1 -> odd ticks
    const b = joinAt(room, 'pl_b', 1, 0); // handle 2 -> even ticks
    for (let t = 0; t < 30; t++) room.step();
    expect(a.sink.of('snap').length).toBe(15);
    expect(b.sink.of('snap').length).toBe(15);
    expect(a.sink.of('snap').every((s) => s.tick % 2 === 1)).toBe(true);
    expect(b.sink.of('snap').every((s) => s.tick % 2 === 0)).toBe(true);
  });

  it('unchanged remote entities are omitted (idle players cost nothing)', () => {
    const room = new ZoneRoom(roomOptions());
    const a = joinAt(room, 'pl_a', 0, 0);
    const b = joinAt(room, 'pl_b', 5, 0);
    for (let t = 0; t < 4; t++) room.step();
    a.sink.clear();
    for (let t = 0; t < 20; t++) room.step();
    expect(a.sink.of('snap').every((s) => s.ents.length === 0)).toBe(true);
    // b starts moving: a hears about it in the next snapshot.
    room.queueInput(b.p, input(0, RIGHT));
    room.step();
    room.step();
    expect(a.sink.lastSnap()!.ents.map((e) => e.h)).toEqual([b.p.handle]);
  });

  it('congested clients skip snapshots and catch up with everything that changed', () => {
    const room = new ZoneRoom(roomOptions());
    const a = joinAt(room, 'pl_a', 0, 0);
    const b = joinAt(room, 'pl_b', 5, 0);
    for (let t = 0; t < 4; t++) room.step();
    a.sink.isCongested = true;
    a.sink.clear();
    room.queueInput(b.p, input(0, RIGHT));
    for (let t = 0; t < 10; t++) room.step();
    expect(a.sink.messages.length).toBe(0);
    a.sink.isCongested = false;
    room.step();
    room.step();
    const snap = a.sink.lastSnap()!;
    expect(snap.ents.find((e) => e.h === b.p.handle)?.x).toBeCloseTo(b.p.state.x, 2);
  });
});

describe('AOI', () => {
  function steps(room: ZoneRoom, n: number, feed?: (t: number) => void) {
    for (let t = 0; t < n; t++) {
      feed?.(t);
      room.step();
    }
  }

  it('entities enter inside aoiEnter and leave beyond aoiLeave (hysteresis)', () => {
    const room = new ZoneRoom(roomOptions({ aoiEnterRadius: 60, aoiLeaveRadius: 70 }));
    const a = joinAt(room, 'pl_a', 0, 0);
    const b = joinAt(room, 'pl_b', 100, 0);
    steps(room, 2);
    expect(a.sink.of('enter')).toEqual([]);

    // b walks toward a until it enters a's view.
    let seq = 0;
    let enteredAt = Number.NaN;
    steps(room, 300, () => {
      room.queueInput(b.p, input(seq++, LEFT));
      if (Number.isNaN(enteredAt) && a.sink.of('enter').length > 0) enteredAt = b.p.state.x;
    });
    expect(enteredAt).toBeLessThanOrEqual(60 + MOVEMENT.groundSpeed * 2 * MOVEMENT_DT);
    expect(enteredAt).toBeGreaterThan(55);
    const enter = a.sink.of('enter')[0]!.ents[0]!;
    expect(enter).toMatchObject({ id: 'pl_b', kind: 'player', name: 'pl_b' });
    expect(enter.view.h).toBe(b.p.handle);
    // And a symmetric enter for b.
    expect(b.sink.of('enter')[0]!.ents[0]!.id).toBe('pl_a');

    // b walks away: still visible between 60 and 70 m, gone beyond 70 m.
    let leftAt = Number.NaN;
    let seenAt65 = false;
    steps(room, 600, () => {
      room.queueInput(b.p, input(seq++, RIGHT));
      const x = b.p.state.x;
      if (x > 62 && x < 68 && a.sink.of('leave').length === 0) seenAt65 = true;
      if (Number.isNaN(leftAt) && a.sink.of('leave').length > 0) leftAt = x;
    });
    expect(seenAt65).toBe(true);
    expect(leftAt).toBeGreaterThan(70);
    expect(leftAt).toBeLessThan(70 + MOVEMENT.groundSpeed * 3 * MOVEMENT_DT);
    expect(a.sink.of('leave')[0]!.hs).toEqual([b.p.handle]);
  });

  it('snapshots only ever mention entities currently in view', () => {
    const room = new ZoneRoom(roomOptions({ spawn: { x: 0, z: 0, radius: 300 }, random: seededRandom(3) }));
    const sinks = new Map<string, RecordingSink>();
    const players: Player[] = [];
    for (let i = 0; i < 40; i++) {
      const sink = new RecordingSink();
      const p = room.join(`pl_${i}`, `p${i}`, sink)!;
      sinks.set(p.id, sink);
      players.push(p);
    }
    const rnd = seededRandom(9);
    steps(room, 300, (t) =>
      players.forEach((p) => room.queueInput(p, input(t, { moveX: rnd() * 2 - 1, moveZ: rnd() * 2 - 1, toggleFlight: false }))),
    );
    for (const sink of sinks.values()) {
      const known = new Set<number>();
      for (const m of sink.messages) {
        if (m.t === 'enter') for (const e of m.ents) known.add(e.view.h);
        if (m.t === 'leave') for (const h of m.hs) expect(known.delete(h)).toBe(true);
        if (m.t === 'snap') for (const e of m.ents) expect(known.has(e.h)).toBe(true);
      }
    }
  });

  it('caps the number of entities per client to the nearest ones', () => {
    const room = new ZoneRoom(roomOptions({ aoiMaxEntities: 5 }));
    const a = joinAt(room, 'pl_a', 0, 0);
    for (let i = 1; i <= 20; i++) joinAt(room, `pl_${i}`, i * 2, 0);
    steps(room, 2);
    const entered = a.sink.of('enter').flatMap((m) => m.ents.map((e) => e.id)).sort();
    expect(entered).toEqual(['pl_1', 'pl_2', 'pl_3', 'pl_4', 'pl_5']);
  });

  it('a player leaving the zone is removed from every observer, and its handle is not reused at once', () => {
    const room = new ZoneRoom(roomOptions());
    const a = joinAt(room, 'pl_a', 0, 0);
    const b = joinAt(room, 'pl_b', 3, 0);
    steps(room, 2);
    const hb = b.p.handle;
    room.leave('pl_b');
    steps(room, 2);
    expect(a.sink.of('leave').flatMap((m) => m.hs)).toEqual([hb]);
    const c = joinAt(room, 'pl_c', 3, 0);
    expect(c.p.handle).not.toBe(hb);
  });
});
