import { describe, expect, it } from 'vitest';
import {
  COMBAT,
  MOVEMENT,
  MOVEMENT_DT,
  PLATEAU_WALKABLE,
  createMovementState,
  isLand,
  isWithinMovementBounds,
  stepMovement,
  type CombatButton,
  type EntityId,
  type MovementInput,
  type MovementState,
} from '@xianmi/shared';
import {
  binaryCodec,
  encodeInput,
  encodeMovementInput,
  isUpdateDue,
  wireMovementInput,
  type EntityView,
  type InputMsg,
  type NetEvent,
} from '@xianmi/shared/protocol';
import type { SpawnRegionConfig } from './spawner';
import { RecordingSink, roomOptions, seededRandom } from './test-util';
import { ZoneRoom, type Player, type ZoneRoomOptions } from './zone-room';

const RIGHT: MovementInput = { moveX: 1, moveZ: 0, toggleFlight: false };
const LEFT: MovementInput = { moveX: -1, moveZ: 0, toggleFlight: false };
const STILL: MovementInput = { moveX: 0, moveZ: 0, toggleFlight: false };

function input(seq: number, i: MovementInput): InputMsg {
  return encodeMovementInput(seq, i);
}

function joinAt(room: ZoneRoom, id: string, x: number, z: number) {
  const sink = new RecordingSink();
  const p = room.join(id, id, sink, { at: { x, z } })!;
  expect(p).toBeDefined();
  return { p, sink };
}

function events(sink: RecordingSink): NetEvent[] {
  return sink.of('snap').flatMap((s) => s.ev);
}

function aimAt(room: ZoneRoom, p: Player, target: EntityId) {
  const t = room.entity(target)?.movement ?? p.state;
  const dx = t.x - p.state.x;
  const dz = t.z - p.state.z;
  const d = Math.hypot(dx, dz) || 1;
  return { dx: dx / d, dz: dz / d, d };
}

class Driver {
  seq = 0;
  constructor(
    readonly room: ZoneRoom,
    readonly p: Player,
  ) {}

  send(move: MovementInput, opts: { aim?: [number, number]; press?: CombatButton; vt?: number } = {}) {
    const [aimX, aimZ] = opts.aim ?? [0, 0];
    return this.room.queueInput(
      this.p,
      encodeInput(this.seq++, {
        move,
        aimX,
        aimZ,
        pressed: opts.press ? { [opts.press]: true } : {},
        ...(opts.vt !== undefined ? { viewTick: opts.vt } : {}),
      }),
    );
  }

  fight(target: EntityId, press: CombatButton = 'attack', reach = 1.8) {
    const live = this.room.entity(target);
    if (!live || live.action === 'dead') return this.send(STILL);
    const { dx, dz, d } = aimAt(this.room, this.p, target);
    if (d > reach) return this.send({ moveX: dx, moveZ: dz, toggleFlight: false }, { aim: [dx, dz] });
    return this.send(STILL, { aim: [dx, dz], press });
  }
}

function region(over: Partial<SpawnRegionConfig> = {}): SpawnRegionConfig {
  return {
    id: 'r',
    x: 30,
    z: 0,
    radius: 6,
    packs: 1,
    packSize: [3, 3],
    packSpread: 2.5,
    golemChance: 0,
    maxGolems: 0,
    respawnSeconds: 2,
    ...over,
  };
}

function spawnerRoom(over: Partial<ZoneRoomOptions> = {}, regions = [region()]) {
  return new ZoneRoom(
    roomOptions({
      spawner: { regions, playerClearance: 10, monsterCap: 50, checkEveryTicks: 5 },
      ...over,
    }),
  );
}

describe('ZoneRoom determinism', () => {
  function runScript(seed: number) {
    const room = spawnerRoom({ random: seededRandom(seed), seed, spawn: { x: 20, z: 0, radius: 15 } }, [
      region({ packs: 2, golemChance: 0.5, maxGolems: 1 }),
    ]);
    const rnd = seededRandom(seed + 1000);
    const sinks: RecordingSink[] = [];
    const drivers: Driver[] = [];
    for (let i = 0; i < 6; i++) {
      const sink = new RecordingSink();
      sinks.push(sink);
      drivers.push(new Driver(room, room.join(`pl_${i}`, `p${i}`, sink)!));
    }
    const buttons: CombatButton[] = ['attack', 'attack', 'skill1', 'skill2', 'dodge'];
    for (let t = 0; t < 900; t++) {
      drivers.forEach((d) => {
        if (d.p.removed) return;
        const r = rnd();
        if (r < 0.1) return;
        const n = r > 0.95 ? 2 : 1;
        for (let k = 0; k < n; k++) {
          const press = rnd() < 0.2 ? buttons[Math.floor(rnd() * buttons.length)] : undefined;
          d.send(
            { moveX: rnd() * 2 - 1, moveZ: rnd() * 2 - 1, toggleFlight: rnd() < 0.01 },
            { aim: [rnd() * 2 - 1, rnd() * 2 - 1], ...(press ? { press } : {}), vt: room.tick - 6 },
          );
        }
      });
      if (t === 400) room.leave('pl_3');
      room.step();
    }
    return { states: drivers.map((d) => d.p.state), frames: sinks.map((s) => s.frames), stats: room.spawnerStats };
  }

  it('same seed + joins + inputs produce identical states and identical outgoing frames (combat + spawner)', () => {
    const a = runScript(42);
    const b = runScript(42);
    expect(b.states).toEqual(a.states);
    expect(b.frames).toEqual(a.frames);
    expect(a.frames[0]!.length).toBeGreaterThan(400);
    expect(a.stats!.enemies).toBeGreaterThan(0);
    const all = a.frames[0]!.join('\n');
    expect(all).toContain('"ev":[[');
  });

  it('movement authority is exactly the shared simulation (what client prediction runs)', () => {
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

  it('room ticks map onto combat ticks: snapshot T and events of step T share tick T', () => {
    const room = new ZoneRoom(roomOptions({ startTick: 1000 }));
    const { p, sink } = joinAt(room, 'pl_a', 0, 0);
    room.step();
    room.step();
    const spawn = events(sink).find((e) => e.type === 'spawn')!;
    expect(spawn.tick).toBe(1001);
    expect(room.tickOffset).toBe(1001 - 0);
    expect(room.world.tick + room.tickOffset).toBe(room.tick + 1);
    expect(p.combat.as).toBeLessThanOrEqual(room.tick);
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
    expect(p.state.x - x0).toBeLessThan(MOVEMENT.groundSpeed * 6 * MOVEMENT_DT);
  });

  it('the plateau edge holds on foot, and the world leash turns fliers around', () => {
    const room = new ZoneRoom(roomOptions({ walkable: PLATEAU_WALKABLE, isLand, worldRadius: 120 }));
    const { p } = joinAt(room, 'pl_e', 0, 0);
    for (let t = 0; t < 600; t++) {
      room.queueInput(p, input(t, RIGHT));
      room.step();
      expect(isLand(p.state.x, p.state.z, 0)).toBe(true);
    }
    room.queueInput(p, input(600, { ...RIGHT, toggleFlight: true }));
    let maxR = 0;
    for (let t = 601; t < 2400; t++) {
      room.queueInput(p, input(t, RIGHT));
      room.step();
      maxR = Math.max(maxR, Math.hypot(p.state.x, p.state.z));
    }
    expect(p.state.mode).not.toBe('ground');
    expect(maxR).toBeLessThan(120 + MOVEMENT.flightSpeed * 3);
  });
});

describe('server-authoritative combat', () => {
  function arena(over: Partial<ZoneRoomOptions> = {}) {
    const room = new ZoneRoom(roomOptions({ aoiEnterRadius: 30, aoiLeaveRadius: 35, ...over }));
    const hero = joinAt(room, 'pl_hero', 0, 0);
    const near = joinAt(room, 'pl_near', -4, 6);
    const far = joinAt(room, 'pl_far', -200, 0);
    return { room, hero, near, far };
  }

  it('attacking an enemy through inputs kills it; hit and death events reach AOI clients only', () => {
    const { room, hero, near, far } = arena();
    const enemy = room.spawnEnemyAt('inkling', 1.6, 0);
    const handle = room.replica(enemy)!.handle;
    const d = new Driver(room, hero.p);
    let t = 0;
    for (; t < 600 && room.entity(enemy)?.action !== 'dead'; t++) {
      d.fight(enemy);
      room.step();
    }
    expect(room.entity(enemy)?.action).toBe('dead');
    for (let k = 0; k < 4; k++) room.step();

    for (const observer of [hero, near]) {
      const ev = events(observer.sink);
      expect(ev.some((e) => e.type === 'hit' && e.target === handle && e.attacker === hero.p.handle)).toBe(true);
      expect(ev.filter((e) => e.type === 'death' && e.target === handle)).toHaveLength(1);
    }
    expect(events(far.sink).some((e) => 'target' in e && e.target === handle)).toBe(false);
    expect(events(far.sink).some((e) => e.type === 'hit' || e.type === 'death')).toBe(false);

    for (let k = 0; k < COMBAT.corpseTicks + 4; k++) room.step();
    expect(room.replica(enemy)).toBeUndefined();
    expect(near.sink.left()).toContain(handle);
  });

  it('combat views replicate hp, action and skill with as = action start tick', () => {
    const { room, hero, near } = arena();
    const enemy = room.spawnEnemyAt('stoneGolem', 2.5, 0);
    const d = new Driver(room, hero.p);
    let sawCast = false;
    for (let t = 0; t < 120; t++) {
      d.fight(enemy, 'attack', 2.6);
      room.step();
      const snap = near.sink.lastSnap();
      if (snap?.tick !== room.tick) continue;
      const cv = snap.cs.find((c) => c.h === hero.p.handle);
      if (cv?.action === 'cast') {
        sawCast = true;
        expect(cv.skillId).toMatch(/^sword\.basic/);
        expect(cv.as).toBeLessThanOrEqual(room.tick);
      }
    }
    expect(sawCast).toBe(true);
    const golem = near.sink.of('snap').flatMap((s) => s.cs).filter((c) => c.h === room.replica(enemy)!.handle);
    expect(golem.at(-1)!.hp).toBeLessThan(golem.at(-1)!.maxHp);
    expect(golem.at(-1)!.maxPoise).toBeGreaterThan(0);
  });

  it('a client without valid inputs cannot damage anything', () => {
    const { room, hero } = arena();
    const enemy = room.spawnEnemyAt('stoneGolem', 2, 0);
    const maxHp = room.entity(enemy)!.maxHp;
    let seq = 0;
    for (let t = 0; t < 300; t++) {
      if (t < 150) room.queueInput(hero.p, input(seq++, { moveX: 1, moveZ: 0, toggleFlight: t % 7 === 0 }));
      room.step();
    }
    expect(room.entity(enemy)!.hp).toBe(maxHp);
    expect(events(hero.sink).some((e) => e.type === 'hit' && e.attacker === hero.p.handle)).toBe(false);
  });

  it('button flooding is bounded by the input buffer and cooldowns', () => {
    const run = (perTick: number) => {
      const room = new ZoneRoom(roomOptions());
      const { p, sink } = joinAt(room, 'pl_x', 0, 0);
      const enemy = room.spawnEnemyAt('stoneGolem', 2.4, 0);
      const d = new Driver(room, p);
      const buttons: CombatButton[] = ['skill1', 'attack', 'skill2', 'attack'];
      for (let t = 0; t < 450; t++) {
        for (let k = 0; k < perTick; k++) {
          const { dx, dz } = aimAt(room, p, enemy);
          d.send(STILL, { aim: [dx, dz], press: buttons[(t + k) % buttons.length]! });
        }
        room.step();
      }
      const starts = events(sink).filter((e) => e.type === 'skillStart' && e.caster === p.handle);
      let damage = 0;
      for (const e of events(sink)) if (e.type === 'hit' && e.attacker === p.handle) damage += e.damage;
      return {
        damage,
        dash: starts.filter((e) => e.type === 'skillStart' && e.skillId === 'thunder.dashSlash').length,
        heaven: starts.filter((e) => e.type === 'skillStart' && e.skillId === 'thunder.heavenCall').length,
      };
    };
    const honest = run(1);
    const flood = run(12);
    expect(honest.damage).toBeGreaterThan(0);
    expect(flood.damage).toBeLessThanOrEqual(honest.damage * 1.25);
    expect(flood.dash).toBeLessThanOrEqual(Math.ceil(450 / 150));
    expect(flood.heaven).toBeLessThanOrEqual(Math.ceil(450 / 300));
  });

  it('`you` carries own cooldowns in ticks', () => {
    const { room, hero } = arena();
    const d = new Driver(room, hero.p);
    d.send(STILL, { aim: [1, 0], press: 'dodge' });
    for (let t = 0; t < 4; t++) room.step();
    const cd = hero.sink.lastSnap()!.you.cooldowns;
    expect(cd.dodge).toBeGreaterThan(0);
    expect(cd.dodge).toBeLessThanOrEqual(24);
    expect(cd.skill1).toBe(0);
  });

  it('a dead player respawns after respawnSeconds at a safe point with full HP', () => {
    const room = new ZoneRoom(
      roomOptions({ pvp: { mode: 'duel' }, respawnSeconds: 2, spawn: { x: 0, z: 0, radius: 5 } }),
    );
    const killer = joinAt(room, 'pl_k', 0, 0);
    const victim = joinAt(room, 'pl_v', 1.5, 0);
    expect(room.pvpMode).toBe('duel');
    const d = new Driver(room, killer.p);
    let diedAt = -1;
    for (let t = 0; t < 3000 && diedAt < 0; t++) {
      d.fight('pl_v', t % 40 < 30 ? 'attack' : 'skill1');
      room.step();
      if (room.entity('pl_v')!.action === 'dead') diedAt = room.tick;
    }
    expect(diedAt).toBeGreaterThan(0);
    while (room.tick < diedAt + 2 * 30 - 1) {
      room.step();
      expect(room.entity('pl_v')!.action).toBe('dead');
    }
    room.step();
    const v = room.entity('pl_v')!;
    expect(v.action).not.toBe('dead');
    expect(v.hp).toBe(v.maxHp);
    expect(victim.p.live).toBe(v);
    room.step();
    room.step();
    const spawns = events(victim.sink).filter((e) => e.type === 'spawn' && e.h === victim.p.handle);
    expect(spawns.length).toBe(2);
    expect(victim.sink.lastSnap()!.you.combat.hp).toBe(v.maxHp);
  });

  it('PvE rooms: players cannot hurt each other', () => {
    const room = new ZoneRoom(roomOptions());
    const a = joinAt(room, 'pl_a', 0, 0);
    joinAt(room, 'pl_b', 1.5, 0);
    const d = new Driver(room, a.p);
    for (let t = 0; t < 120; t++) {
      d.fight('pl_b');
      room.step();
    }
    expect(room.entity('pl_b')!.hp).toBe(room.entity('pl_b')!.maxHp);
  });
});

describe('server-side autoplay (挂機)', () => {
  function autoplayRoom() {
    const room = new ZoneRoom(roomOptions({ aoiEnterRadius: 30, aoiLeaveRadius: 35, autoplayLeash: 12 }));
    const hero = joinAt(room, 'pl_hero', 0, 0);
    return { room, hero };
  }

  it('an autoplaying player kills a pack of inklings without sending any input', () => {
    const { room, hero } = autoplayRoom();
    const pack = [room.spawnEnemyAt('inkling', 5, 0), room.spawnEnemyAt('inkling', 5, 2), room.spawnEnemyAt('inkling', 6, -1)];
    expect(room.setAutoplay(hero.p, true).result).toBe('on');
    const alive = () => pack.filter((id) => room.entity(id) && room.entity(id)!.action !== 'dead').length;
    for (let t = 0; t < 60 * 30 && alive() > 0; t++) room.step();
    expect(alive()).toBe(0);
    for (let t = 0; t < 4; t++) room.step();
    expect(hero.p.live.action).not.toBe('dead');
    expect(hero.p.autoplay).toBeDefined();
    const handles = new Set(pack.map((id) => room.replica(id)?.handle));
    const deaths = events(hero.sink).filter((e) => e.type === 'death' && handles.has(e.target));
    expect(deaths).toHaveLength(3);
    expect(hero.sink.of('snap').at(-1)!.you.auto).toBe(true);
    expect(Math.hypot(hero.p.state.x, hero.p.state.z)).toBeLessThanOrEqual(12);
  });

  it('keeps fighting while the connection is detached, and stays on after attach', () => {
    const { room, hero } = autoplayRoom();
    const enemy = room.spawnEnemyAt('inkling', 4, 0);
    room.setAutoplay(hero.p, true);
    room.detach('pl_hero');
    for (let t = 0; t < 40 * 30 && room.entity(enemy)?.action !== 'dead'; t++) room.step();
    expect(room.entity(enemy)?.action).toBe('dead');
    const sink = new RecordingSink();
    room.attach('pl_hero', sink);
    for (let t = 0; t < 4; t++) room.step();
    expect(sink.of('snap').at(-1)!.you.auto).toBe(true);
  });

  it('manual movement or an attack turns autoplay off; aim alone does not', () => {
    const { room, hero } = autoplayRoom();
    const d = new Driver(room, hero.p);
    room.setAutoplay(hero.p, true);
    d.send(STILL, { aim: [1, 0] });
    room.step();
    expect(hero.p.autoplay).toBeDefined();
    d.send(RIGHT);
    room.step();
    expect(hero.p.autoplay).toBeUndefined();
    for (let t = 0; t < 2; t++) room.step();
    expect(hero.sink.of('snap').at(-1)!.you.auto).toBeUndefined();

    room.setAutoplay(hero.p, true);
    d.send(STILL, { press: 'attack' });
    room.step();
    expect(hero.p.autoplay).toBeUndefined();
  });

  it('death turns autoplay off, and a dead player cannot turn it on', () => {
    const room = new ZoneRoom(roomOptions({ pvp: { mode: 'duel' }, autoplayLeash: 12 }));
    const victim = joinAt(room, 'pl_victim', 0, 0);
    const killer = joinAt(room, 'pl_killer', 1.5, 0);
    room.setAutoplay(victim.p, true);
    const d = new Driver(room, killer.p);
    for (let t = 0; t < 1200 && victim.p.live.action !== 'dead'; t++) {
      d.fight('pl_victim');
      room.step();
    }
    expect(victim.p.live.action).toBe('dead');
    expect(victim.p.autoplay).toBeUndefined();
    expect(room.setAutoplay(victim.p, true).result).toBe('dead');
  });

  it('toggle spam is rate limited and strikes', () => {
    const { room, hero } = autoplayRoom();
    const results = Array.from({ length: 8 }, (_, i) => room.setAutoplay(hero.p, i % 2 === 0));
    expect(results.slice(0, 6).every((r) => r.strike === undefined)).toBe(true);
    expect(results[6]).toEqual({ result: 'rate_limited', strike: 'autoplay toggle rate' });
    for (let t = 0; t < 3 * 30; t++) room.step();
    expect(room.setAutoplay(hero.p, true).result).toBe('on');
  });
});

describe('connection lifecycle', () => {
  it('detach keeps the character in the world (no disconnect healing); attach resumes with a fresh view', () => {
    const room = new ZoneRoom(roomOptions());
    const a = joinAt(room, 'pl_a', 0, 0);
    const b = joinAt(room, 'pl_b', 4, 0);
    const enemy = room.spawnEnemyAt('inkling', 1, 0);
    for (let t = 0; t < 120; t++) room.step();
    const hp = room.entity('pl_a')!.hp;
    expect(hp).toBeLessThan(room.entity('pl_a')!.maxHp);

    expect(room.detach('pl_a')).toBe(a.p);
    expect(room.detach('pl_a')).toBeUndefined();
    a.sink.clear();
    for (let t = 0; t < 30; t++) room.step();
    expect(a.sink.messages).toEqual([]);
    expect(room.entity('pl_a')!.hp).toBeLessThanOrEqual(hp);
    expect(room.size).toBe(2);
    expect(b.sink.left()).toEqual([]);

    const sink2 = new RecordingSink();
    expect(room.attach('pl_a', sink2)).toBe(a.p);
    room.step();
    room.step();
    const entered = sink2.entered().map((e) => e.id);
    expect(entered).toEqual(expect.arrayContaining(['pl_b', enemy]));
    expect(sink2.lastSnap()!.you.combat.hp).toBe(room.entity('pl_a')!.hp);

    room.leave('pl_a');
    expect(room.entity('pl_a')).toBeUndefined();
    expect(room.size).toBe(1);
  });
});

describe('lag compensation clamp and input strikes', () => {
  it('rewind allowance follows measured RTT and jitter, capped by the sim', () => {
    const room = new ZoneRoom(roomOptions());
    const { p } = joinAt(room, 'pl_a', 0, 0);
    expect(room.rewindAllowance(p)).toBe(COMBAT.maxRewindTicks);
    p.rttMs = 10;
    p.jitterMs = 1;
    expect(room.rewindAllowance(p)).toBe(Math.ceil((10 + 100 + 50) / (1000 / 30)) + 3);
    p.jitterMs = 200;
    expect(room.rewindAllowance(p)).toBe(Math.min(COMBAT.maxRewindTicks, Math.ceil((10 + 250 + 50) / (1000 / 30)) + 3));
    p.rttMs = 400;
    expect(room.rewindAllowance(p)).toBe(COMBAT.maxRewindTicks);
  });

  it('view ticks older than the allowance are clamped; future claims strike, stale ones are only counted', () => {
    const counters = new (class {
      readonly v = new Map<string, number>();
      inc(k: string, by = 1) {
        this.v.set(k, (this.v.get(k) ?? 0) + by);
      }
    })();
    const room = new ZoneRoom(roomOptions({ counters: counters as never }));
    const { p } = joinAt(room, 'pl_a', 0, 0);
    p.rttMs = 10;
    const d = new Driver(room, p);
    for (let t = 0; t < 60; t++) room.step();

    expect(d.send(STILL, { vt: room.tick - 4 }).strike).toBeUndefined();
    room.step();
    expect(counters.v.get('lagcomp.clamped')).toBeUndefined();

    expect(d.send(STILL, { vt: room.tick - 11 }).strike).toBeUndefined();
    room.step();
    expect(counters.v.get('lagcomp.clamped')).toBe(1);

    expect(d.send(STILL, { vt: room.tick + 30 }).strike).toBe('viewTick in the future');
    expect(d.send(STILL, { vt: room.tick + 30 }).strike).toBeUndefined();
    for (let t = 0; t < 30; t++) room.step();
    expect(d.send(STILL, { vt: 0 }).strike).toBeUndefined();
    expect(counters.v.get('input.viewtick_strike')).toBe(1);
    expect(counters.v.get('input.viewtick_behind')).toBe(1);
  });

  it('the repeated input of a starved tick keeps its view tick', () => {
    const room = new ZoneRoom(roomOptions());
    const { p } = joinAt(room, 'pl_a', 0, 0);
    for (let t = 0; t < 30; t++) room.step();
    const d = new Driver(room, p);
    d.send(RIGHT, { vt: room.tick - 3 });
    room.step();
    const vt = room.tick - 4;
    expect(p.queue.next().viewTick).toBe(vt);
  });

  it('input rates far beyond the tick rate strike (but are still bounded by the queue)', () => {
    const room = new ZoneRoom(roomOptions());
    const { p } = joinAt(room, 'pl_a', 0, 0);
    const d = new Driver(room, p);
    const strikes: string[] = [];
    for (let t = 0; t < 90; t++) {
      for (let k = 0; k < 3; k++) {
        const r = d.send(STILL);
        if (r.strike) strikes.push(r.strike);
      }
      room.step();
    }
    expect(strikes).toContain('input rate');
    const calm = new Driver(room, joinAt(room, 'pl_b', 3, 0).p);
    for (let t = 0; t < 300; t++) {
      expect(calm.send(STILL).strike).toBeUndefined();
      if (t % 30 === 0) expect(calm.send(STILL).strike).toBeUndefined();
      room.step();
    }
  });
});

describe('spawner in the room', () => {
  it('fills packs on land, away from players, and respawns a cleared pack after its timer', () => {
    const room = spawnerRoom();
    const { p } = joinAt(room, 'pl_a', 0, 0);
    for (let t = 0; t < 10; t++) room.step();
    expect(room.regionAlive('r')).toEqual({ packs: 1, enemies: 3, golems: 0 });
    const ids = [...room.world.entities.values()].filter((v) => v.team === 'enemy').map((v) => v.id);
    for (const id of ids) {
      const m = room.entity(id)!.movement;
      expect(Math.hypot(m.x - 30, m.z)).toBeLessThanOrEqual(6 + 2.5 + 1e-9);
    }

    const d = new Driver(room, p);
    for (let t = 0; t < 3000 && room.aliveEnemies() > 0; t++) {
      const target = ids.find((id) => room.entity(id) && room.entity(id)!.action !== 'dead');
      if (target) d.fight(target);
      room.step();
    }
    expect(room.aliveEnemies()).toBe(0);
    const clearedAt = room.tick;
    while (room.tick < clearedAt + 2 * 30 + 10) room.step();
    expect(room.regionAlive('r')!.enemies).toBe(0);
    expect(room.spawnerStats!.blocked).toBeGreaterThan(0);
    while (p.state.x > 2) {
      d.send(LEFT);
      room.step();
    }
    for (let t = 0; t < 10; t++) room.step();
    expect(room.regionAlive('r')!.enemies).toBe(3);
  });

  it('respects the monster cap and never spawns on top of players', () => {
    const room = spawnerRoom({}, [region({ packs: 10, packSize: [5, 5] })]);
    const capped = new ZoneRoom(
      roomOptions({ spawner: { regions: [region({ packs: 10, packSize: [5, 5] })], playerClearance: 10, monsterCap: 12, checkEveryTicks: 5 } }),
    );
    for (let t = 0; t < 30; t++) capped.step();
    expect(capped.aliveEnemies()).toBeLessThanOrEqual(12);
    expect(capped.aliveEnemies()).toBeGreaterThan(0);

    joinAt(room, 'pl_camp', 30, 0);
    for (let t = 0; t < 30; t++) room.step();
    expect(room.aliveEnemies()).toBe(0);
    expect(room.spawnerStats!.blocked).toBeGreaterThan(0);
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
        expect(snap.ack).toBe(seq);
        expect(snap.you.state).toBe(p.state);
        expect(snap.you.combat).toBe(p.combat);
        checked++;
      }
    }
    expect(checked).toBe(5);
  });

  it('each player gets snapshots at snapshotRate, staggered across ticks', () => {
    const room = new ZoneRoom(roomOptions({ ticksPerSnapshot: 2 }));
    const a = joinAt(room, 'pl_a', 0, 0);
    const b = joinAt(room, 'pl_b', 1, 0);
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
    expect(a.sink.of('snap').every((s) => s.ents.length === 0 && s.cs.length === 0 && s.ev.length === 0)).toBe(true);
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

  it('each event is delivered exactly once per observer', () => {
    const room = new ZoneRoom(roomOptions());
    const a = joinAt(room, 'pl_a', 0, 0);
    const enemy = room.spawnEnemyAt('stoneGolem', 2, 0);
    const d = new Driver(room, a.p);
    for (let t = 0; t < 200; t++) {
      d.fight(enemy, 'attack', 2.4);
      room.step();
    }
    const ev = events(a.sink);
    expect(ev.length).toBeGreaterThan(5);
    expect(new Set(ev).size).toBe(ev.length);
    const snaps = a.sink.of('snap');
    for (const s of snaps) for (const e of s.ev) expect(e.tick).toBeGreaterThan(s.tick - 2);
  });
});

describe('distance-based update rates', () => {
  const RATES = { nearRadius: 10, midRadius: 20, midEvery: 2, farEvery: 3 };

  function scenario(ticks: number) {
    const room = new ZoneRoom(roomOptions({ updateRates: RATES, aoiEnterRadius: 45, aoiLeaveRadius: 50 }));
    const observer = joinAt(room, 'pl_obs', 0, 0);
    const movers = [
      { id: 'pl_near', at: [4, 0], radius: 4 },
      { id: 'pl_mid', at: [15, 0], radius: 15 },
      { id: 'pl_far', at: [30, 0], radius: 30 },
      { id: 'pl_cross', at: [5, 5], radius: 0 },
    ].map((m) => ({ ...m, p: joinAt(room, m.id, m.at[0]!, m.at[1]!).p }));
    const drivers = movers.map((m) => new Driver(room, m.p));
    const truth = new Map<number, Map<number, EntityView>>();
    for (let t = 0; t < ticks; t++) {
      movers.forEach((m, i) => {
        const { x, z } = m.p.state;
        if (m.radius === 0) {
          const out = Math.floor(t / 150) % 2 === 0 ? 1 : -1;
          const d = Math.hypot(x, z) || 1;
          drivers[i]!.send({ moveX: (out * x) / d, moveZ: (out * z) / d, toggleFlight: false });
        } else {
          drivers[i]!.send({ moveX: -z / m.radius, moveZ: x / m.radius, toggleFlight: false });
        }
      });
      room.step();
      truth.set(room.tick, new Map(movers.map((m) => [m.p.handle, m.p.view])));
    }
    return { room, observer, movers, truth };
  }

  it('far entities are sent less often, and every sample the client keeps is the true state at that tick', () => {
    const { room, observer, movers, truth } = scenario(600);
    const tps = room.opts.ticksPerSnapshot;
    const known = new Map<number, { view: EntityView; every: number; samples: number; rates: Set<number> }>();
    let snaps = 0;
    for (const m of observer.sink.messages) {
      if (m.t !== 'snap') continue;
      for (const e of m.en ?? []) known.set(e.view.h, { view: e.view, every: 1, samples: 0, rates: new Set([1]) });
      snaps++;
      for (const r of m.rt ?? []) {
        known.get(r.h)!.every = r.every;
        known.get(r.h)!.rates.add(r.every);
      }
      const sent = new Map(m.ents.map((v) => [v.h, v]));
      for (const [h, k] of known) {
        const v = sent.get(h);
        if (v) k.view = v;
        else if (!isUpdateDue(m.tick, tps, h, k.every)) continue;
        k.samples++;
        const real = truth.get(m.tick)?.get(h);
        if (real) expect({ x: k.view.x, z: k.view.z, facing: k.view.facing }, `h${h} @${m.tick}`).toEqual({ x: real.x, z: real.z, facing: real.facing });
      }
      expect(m.ents.map((v) => v.h)).toEqual([...m.ents.map((v) => v.h)].sort((a, b) => a - b));
    }
    const of = (id: string) => known.get(movers.find((m) => m.id === id)!.p.handle)!;
    expect(of('pl_near').samples).toBeGreaterThan(snaps * 0.95);
    expect(of('pl_mid').samples / snaps).toBeCloseTo(1 / 2, 1);
    expect(of('pl_far').samples / snaps).toBeCloseTo(1 / 3, 1);
    expect([...of('pl_cross').rates].sort()).toEqual([1, 2, 3]);
  });

  it('cuts the snapshot bytes of a crowd roughly by the average rate', () => {
    const bytes = (rates: boolean) => {
      const room = new ZoneRoom(roomOptions({ ...(rates ? { updateRates: RATES } : {}), aoiEnterRadius: 45, aoiLeaveRadius: 50 }));
      const observer = joinAt(room, 'pl_obs', 0, 0);
      const crowd = Array.from({ length: 30 }, (_, i) => {
        const a = i * 2.4;
        const r = 3 + i;
        return new Driver(room, joinAt(room, `pl_${i}`, Math.cos(a) * r, Math.sin(a) * r).p);
      });
      for (let t = 0; t < 300; t++) {
        crowd.forEach((d, i) => d.send({ moveX: Math.cos(t / 20 + i), moveZ: Math.sin(t / 20 + i), toggleFlight: false }));
        room.step();
      }
      return observer.sink.of('snap').reduce((n, m) => n + (binaryCodec.encode(m) as Uint8Array).length, 0);
    };
    const ratio = bytes(true) / bytes(false);
    expect(ratio).toBeLessThan(0.7);
    expect(ratio).toBeGreaterThan(0.3);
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
    expect(a.sink.entered()).toEqual([]);

    let seq = 0;
    let enteredAt = Number.NaN;
    steps(room, 300, () => {
      room.queueInput(b.p, input(seq++, LEFT));
      if (Number.isNaN(enteredAt) && a.sink.entered().length > 0) enteredAt = b.p.state.x;
    });
    expect(enteredAt).toBeLessThanOrEqual(60 + MOVEMENT.groundSpeed * 2 * MOVEMENT_DT);
    expect(enteredAt).toBeGreaterThan(55);
    const enter = a.sink.entered()[0]!;
    expect(enter).toMatchObject({ id: 'pl_b', kind: 'cultivator', team: 'player', name: 'pl_b' });
    expect(enter.view.h).toBe(b.p.handle);
    expect(enter.combat).toMatchObject({ h: b.p.handle, hp: 1000, maxHp: 1000 });
    expect(b.sink.entered()[0]!.id).toBe('pl_a');

    let leftAt = Number.NaN;
    let seenAt65 = false;
    steps(room, 600, () => {
      room.queueInput(b.p, input(seq++, RIGHT));
      const x = b.p.state.x;
      if (x > 62 && x < 68 && a.sink.left().length === 0) seenAt65 = true;
      if (Number.isNaN(leftAt) && a.sink.left().length > 0) leftAt = x;
    });
    expect(seenAt65).toBe(true);
    expect(leftAt).toBeGreaterThan(70);
    expect(leftAt).toBeLessThan(70 + MOVEMENT.groundSpeed * 3 * MOVEMENT_DT);
    expect(a.sink.left()).toEqual([b.p.handle]);
  });

  it('snapshots only ever mention entities currently in view', () => {
    const room = spawnerRoom({ spawn: { x: 0, z: 0, radius: 120 }, random: seededRandom(3) }, [
      region({ x: 40, packs: 3 }),
      region({ id: 'w', x: -60, packs: 3 }),
    ]);
    const sinks = new Map<string, RecordingSink>();
    const drivers: Driver[] = [];
    for (let i = 0; i < 40; i++) {
      const sink = new RecordingSink();
      const p = room.join(`pl_${i}`, `p${i}`, sink)!;
      sinks.set(p.id, sink);
      drivers.push(new Driver(room, p));
    }
    const rnd = seededRandom(9);
    steps(room, 300, () =>
      drivers.forEach((d) => d.send({ moveX: rnd() * 2 - 1, moveZ: rnd() * 2 - 1, toggleFlight: false })),
    );
    for (const sink of sinks.values()) {
      const known = new Set<number>();
      for (const m of sink.messages) {
        if (m.t === 'snap') {
          for (const h of m.lv ?? []) expect(known.delete(h)).toBe(true);
          for (const e of m.en ?? []) known.add(e.view.h);
          for (const e of m.ents) expect(known.has(e.h)).toBe(true);
          for (const c of m.cs) expect(known.has(c.h)).toBe(true);
        }
      }
    }
  });

  it('caps the number of entities per client to the nearest ones', () => {
    const room = new ZoneRoom(roomOptions({ aoiMaxEntities: 5 }));
    const a = joinAt(room, 'pl_a', 0, 0);
    for (let i = 1; i <= 20; i++) joinAt(room, `pl_${i}`, i * 2, 0);
    steps(room, 2);
    const entered = a.sink.entered().map((e) => e.id).sort();
    expect(entered).toEqual(['pl_1', 'pl_2', 'pl_3', 'pl_4', 'pl_5']);
  });

  it('at the cap, an entity already in view is kept against a slightly nearer newcomer', () => {
    const room = new ZoneRoom(roomOptions({ aoiMaxEntities: 2 }));
    const a = joinAt(room, 'pl_a', 0, 0);
    joinAt(room, 'pl_near', 10, 0);
    const edge = joinAt(room, 'pl_edge', 20, 0);
    steps(room, 2);
    joinAt(room, 'pl_close', 0, 19);
    steps(room, 4);
    expect(a.sink.entered().map((e) => e.id).sort()).toEqual(['pl_edge', 'pl_near']);
    expect(a.sink.left()).toEqual([]);

    room.leave('pl_close');
    joinAt(room, 'pl_closer', 0, 15);
    steps(room, 4);
    expect(a.sink.entered().map((e) => e.id).sort()).toEqual(['pl_closer', 'pl_edge', 'pl_near']);
    expect(a.sink.left()).toEqual([edge.p.handle]);
  });

  it('sends one frame per observer per snapshot, carrying that snapshot\'s leaves and enters', () => {
    const room = new ZoneRoom(roomOptions());
    const a = joinAt(room, 'pl_a', 0, 0);
    const b = joinAt(room, 'pl_b', 3, 0);
    steps(room, 4);
    room.leave('pl_b');
    const c = joinAt(room, 'pl_c', -3, 0);
    steps(room, 4);
    expect(a.sink.messages.map((m) => m.t)).toEqual(['snap', 'snap', 'snap', 'snap']);
    const merged = a.sink.messages.find((m) => m.t === 'snap' && m.lv !== undefined);
    expect(merged).toMatchObject({ lv: [b.p.handle], en: [{ id: 'pl_c', view: { h: c.p.handle } }] });
    expect(a.sink.entered().map((e) => e.id)).toEqual(['pl_b', 'pl_c']);
  });

  it('a player leaving the zone is removed from every observer, and its handle is not reused at once', () => {
    const room = new ZoneRoom(roomOptions());
    const a = joinAt(room, 'pl_a', 0, 0);
    const b = joinAt(room, 'pl_b', 3, 0);
    steps(room, 2);
    const hb = b.p.handle;
    room.leave('pl_b');
    steps(room, 2);
    expect(a.sink.left()).toEqual([hb]);
    const c = joinAt(room, 'pl_c', 3, 0);
    expect(c.p.handle).not.toBe(hb);
  });
});
