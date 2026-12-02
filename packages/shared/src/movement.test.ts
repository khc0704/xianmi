import { describe, expect, it } from 'vitest';
import {
  MOVEMENT,
  MOVEMENT_DT,
  createMovementState,
  isWithinMovementBounds,
  maxPlanarSpeed,
  planarSpeed,
  sanitizeMovementInput,
  stepMovement,
  wrapAngle,
  type MovementInput,
  type MovementState,
} from './movement';

const DT = MOVEMENT_DT;
const IDLE: MovementInput = { moveX: 0, moveZ: 0, toggleFlight: false };
const TOGGLE: MovementInput = { moveX: 0, moveZ: 0, toggleFlight: true };

function run(
  s: MovementState,
  input: MovementInput,
  seconds: number,
  onTick?: (s: MovementState) => void,
): MovementState {
  const ticks = Math.round(seconds / DT);
  for (let i = 0; i < ticks; i++) {
    s = stepMovement(s, input, DT);
    onTick?.(s);
  }
  return s;
}

/** Take off from the ground and run until cruising. */
function airborne(s = createMovementState()): MovementState {
  s = stepMovement(s, TOGGLE, DT);
  return run(s, IDLE, 2);
}

describe('speed caps', () => {
  it('ground: reaches but never exceeds groundSpeed', () => {
    let max = 0;
    const s = run(createMovementState(), { moveX: 1, moveZ: 0, toggleFlight: false }, 3, (t) => {
      max = Math.max(max, planarSpeed(t));
    });
    expect(planarSpeed(s)).toBeCloseTo(MOVEMENT.groundSpeed, 9);
    expect(max).toBeLessThanOrEqual(MOVEMENT.groundSpeed + 1e-9);
    // 3 s at ~6 m/s minus a short ramp.
    expect(s.x).toBeGreaterThan(MOVEMENT.groundSpeed * 3 - 0.5);
    expect(s.x).toBeLessThanOrEqual(MOVEMENT.groundSpeed * 3);
  });

  it('flight: reaches but never exceeds flightSpeed', () => {
    let max = 0;
    const s = run(airborne(), { moveX: 0, moveZ: -1, toggleFlight: false }, 3, (t) => {
      max = Math.max(max, planarSpeed(t));
    });
    expect(s.mode).toBe('flight');
    expect(planarSpeed(s)).toBeCloseTo(MOVEMENT.flightSpeed, 9);
    expect(max).toBeLessThanOrEqual(MOVEMENT.flightSpeed + 1e-9);
  });

  it('diagonal input is not faster than straight input', () => {
    const straight = run(createMovementState(), { moveX: 1, moveZ: 0, toggleFlight: false }, 2);
    const diagonal = run(createMovementState(), { moveX: 1, moveZ: 1, toggleFlight: false }, 2);
    const oversized = run(createMovementState(), { moveX: 50, moveZ: -50, toggleFlight: false }, 2);
    expect(planarSpeed(diagonal)).toBeCloseTo(planarSpeed(straight), 9);
    expect(planarSpeed(oversized)).toBeCloseTo(planarSpeed(straight), 9);
    expect(Math.hypot(diagonal.x, diagonal.z)).toBeCloseTo(straight.x, 6);
  });

  it('analog input below 1 moves proportionally slower', () => {
    const half = run(createMovementState(), { moveX: 0.5, moveZ: 0, toggleFlight: false }, 2);
    expect(planarSpeed(half)).toBeCloseTo(MOVEMENT.groundSpeed / 2, 9);
  });

  it('every tick stays within the server-side bounds (landing included)', () => {
    let s = createMovementState();
    const script: Array<[MovementInput, number]> = [
      [{ moveX: 1, moveZ: 0, toggleFlight: false }, 1],
      [{ moveX: 1, moveZ: 0, toggleFlight: true }, DT],
      [{ moveX: 1, moveZ: 0.3, toggleFlight: false }, 2],
      [{ moveX: -1, moveZ: 0.3, toggleFlight: true }, DT], // land while at full flight speed
      [{ moveX: -1, moveZ: 0, toggleFlight: false }, 0.3],
      [{ moveX: 0, moveZ: 1, toggleFlight: true }, DT], // reverse mid-landing
      [{ moveX: 0, moveZ: 1, toggleFlight: false }, 2],
    ];
    for (const [input, seconds] of script) {
      s = run(s, input, seconds, (t) => expect(isWithinMovementBounds(t)).toBe(true));
    }
  });
});

describe('acceleration and deceleration', () => {
  it('ground start and stop are snappy (well under a quarter second)', () => {
    const fwd: MovementInput = { moveX: 1, moveZ: 0, toggleFlight: false };
    let s = createMovementState();
    let ticksToFull = 0;
    while (planarSpeed(s) < MOVEMENT.groundSpeed - 1e-9) {
      s = stepMovement(s, fwd, DT);
      ticksToFull++;
    }
    expect(ticksToFull).toBeGreaterThan(1); // not instant
    expect(ticksToFull * DT).toBeLessThan(0.15);

    let ticksToStop = 0;
    while (planarSpeed(s) > 0) {
      s = stepMovement(s, IDLE, DT);
      ticksToStop++;
    }
    expect(ticksToStop).toBeGreaterThan(1);
    expect(ticksToStop * DT).toBeLessThan(0.15);
  });

  it('reversing direction uses the stronger deceleration', () => {
    let s = run(createMovementState(), { moveX: 1, moveZ: 0, toggleFlight: false }, 1);
    s = stepMovement(s, { moveX: -1, moveZ: 0, toggleFlight: false }, DT);
    expect(s.vx).toBeCloseTo(MOVEMENT.groundSpeed - MOVEMENT.groundDecel * DT, 9);
  });
});

describe('facing', () => {
  it('turns toward the movement direction quickly but not instantly', () => {
    let s = createMovementState(); // facing 0 = +Z
    const back: MovementInput = { moveX: 0, moveZ: -1, toggleFlight: false };
    s = stepMovement(s, back, DT);
    expect(Math.abs(s.facing)).toBeGreaterThan(0);
    expect(Math.abs(s.facing)).toBeLessThan(Math.PI - 0.1);
    s = run(s, back, 0.3);
    expect(Math.abs(wrapAngle(s.facing - Math.PI))).toBeLessThan(1e-9);
  });

  it('keeps facing when there is no input and stays normalised', () => {
    let s = run(createMovementState(), { moveX: -1, moveZ: -0.01, toggleFlight: false }, 1);
    const facing = s.facing;
    s = run(s, IDLE, 1);
    expect(s.facing).toBe(facing);
    expect(s.facing).toBeGreaterThanOrEqual(-Math.PI);
    expect(s.facing).toBeLessThan(Math.PI);
  });

  it('faces +X when moving along +X (0 faces +Z)', () => {
    const s = run(createMovementState(), { moveX: 1, moveZ: 0, toggleFlight: false }, 1);
    expect(s.facing).toBeCloseTo(Math.PI / 2, 9);
  });
});

describe('flight', () => {
  it('takes off to flight altitude and lands back to exactly 0', () => {
    let s = stepMovement(createMovementState(), TOGGLE, DT);
    expect(s.mode).toBe('takeoff');
    expect(s.altitude).toBe(0); // sword-summon wind-up
    let prevAlt = s.altitude;
    s = run(s, IDLE, 2, (t) => {
      expect(t.altitude).toBeGreaterThanOrEqual(prevAlt); // monotonic, no overshoot
      expect(t.altitude).toBeLessThanOrEqual(MOVEMENT.flightAltitude);
      prevAlt = t.altitude;
    });
    expect(s.mode).toBe('flight');
    expect(s.altitude).toBe(MOVEMENT.flightAltitude);
    expect(s.vy).toBe(0);

    s = stepMovement(s, TOGGLE, DT);
    expect(s.mode).toBe('landing');
    prevAlt = s.altitude;
    s = run(s, IDLE, 2, (t) => {
      expect(t.altitude).toBeLessThanOrEqual(prevAlt);
      expect(t.altitude).toBeGreaterThanOrEqual(0);
      prevAlt = t.altitude;
    });
    expect(s.mode).toBe('ground');
    expect(s.altitude).toBe(0);
    expect(s.vy).toBe(0);
  });

  it('take-off and landing each finish in under a second', () => {
    let s = stepMovement(createMovementState(), TOGGLE, DT);
    let ticks = 1;
    while (s.mode !== 'flight') {
      s = stepMovement(s, IDLE, DT);
      ticks++;
    }
    expect(ticks * DT).toBeLessThan(1);
    s = stepMovement(s, TOGGLE, DT);
    ticks = 1;
    while (s.mode !== 'ground') {
      s = stepMovement(s, IDLE, DT);
      ticks++;
    }
    expect(ticks * DT).toBeLessThan(1);
  });

  it('can reverse a take-off mid-air without an altitude jump', () => {
    let s = stepMovement(createMovementState(), TOGGLE, DT);
    s = run(s, IDLE, 0.3);
    expect(s.altitude).toBeGreaterThan(0);
    const before = s.altitude;
    s = stepMovement(s, TOGGLE, DT);
    expect(s.mode).toBe('landing');
    expect(Math.abs(s.altitude - before)).toBeLessThanOrEqual(MOVEMENT.climbRate * DT + 1e-9);
    s = run(s, IDLE, 2);
    expect(s.mode).toBe('ground');
    expect(s.altitude).toBe(0);
  });

  it('speed cap blends from flight to ground while landing', () => {
    let s = run(airborne(), { moveX: 1, moveZ: 0, toggleFlight: false }, 2);
    expect(planarSpeed(s)).toBeCloseTo(MOVEMENT.flightSpeed, 9);
    s = stepMovement(s, { moveX: 1, moveZ: 0, toggleFlight: true }, DT);
    s = run(s, { moveX: 1, moveZ: 0, toggleFlight: false }, 2, (t) => {
      expect(planarSpeed(t)).toBeLessThanOrEqual(maxPlanarSpeed(t.altitude) + 1e-9);
    });
    expect(s.mode).toBe('ground');
    expect(planarSpeed(s)).toBeCloseTo(MOVEMENT.groundSpeed, 9);
  });
});

describe('input sanitisation', () => {
  it('rejects NaN / Infinity axes (treated as no input)', () => {
    const base = run(createMovementState(), { moveX: 1, moveZ: 0, toggleFlight: false }, 0.5);
    const idle = stepMovement(base, IDLE, DT);
    const bad: MovementInput[] = [
      { moveX: Number.NaN, moveZ: Number.NaN, toggleFlight: false },
      { moveX: Number.POSITIVE_INFINITY, moveZ: 0, toggleFlight: false },
      { moveX: 0, moveZ: Number.NEGATIVE_INFINITY, toggleFlight: false },
      { moveX: Number.NaN, moveZ: Number.POSITIVE_INFINITY, toggleFlight: false },
    ];
    for (const input of bad) {
      const s = stepMovement(base, input, DT);
      expect(s).toStrictEqual(idle);
      expect(isWithinMovementBounds(s)).toBe(true);
    }
  });

  it('a NaN axis does not poison the other axis', () => {
    expect(sanitizeMovementInput({ moveX: Number.NaN, moveZ: 0.5, toggleFlight: false })).toEqual({
      moveX: 0,
      moveZ: 0.5,
      toggleFlight: false,
    });
  });

  it('clamps magnitude to 1, including huge finite values without overflow', () => {
    for (const [x, z] of [
      [3, 4],
      [1e308, 1e308],
      [-Number.MAX_VALUE, 0],
      [1, 1],
    ] as const) {
      const out = sanitizeMovementInput({ moveX: x, moveZ: z, toggleFlight: false });
      expect(Math.hypot(out.moveX, out.moveZ)).toBeCloseTo(1, 12);
      expect(Math.sign(out.moveX)).toBe(Math.sign(x));
      expect(Math.sign(out.moveZ)).toBe(Math.sign(z));
    }
  });

  it('only a literal true toggles flight', () => {
    const s = stepMovement(
      createMovementState(),
      { moveX: 0, moveZ: 0, toggleFlight: 1 as unknown as boolean },
      DT,
    );
    expect(s.mode).toBe('ground');
  });

  it('ignores non-finite, zero or negative dt and clamps huge dt', () => {
    const s = run(createMovementState(), { moveX: 1, moveZ: 0, toggleFlight: false }, 0.5);
    for (const dt of [Number.NaN, Number.POSITIVE_INFINITY, 0, -1]) {
      expect(stepMovement(s, { moveX: 1, moveZ: 0, toggleFlight: true }, dt)).toStrictEqual(s);
    }
    const big = stepMovement(s, { moveX: 1, moveZ: 0, toggleFlight: false }, 100);
    expect(big.x - s.x).toBeLessThanOrEqual(MOVEMENT.groundSpeed * MOVEMENT.maxStepDt + 1e-9);
  });
});

describe('determinism and purity', () => {
  /** A long pseudo-random input script from a fixed-seed LCG (no Math.random). */
  function script(seed: number, ticks: number): MovementInput[] {
    let r = seed >>> 0;
    const next = () => {
      r = (Math.imul(r, 1664525) + 1013904223) >>> 0;
      return r / 0x100000000;
    };
    const out: MovementInput[] = [];
    for (let i = 0; i < ticks; i++) {
      out.push({ moveX: next() * 2 - 1, moveZ: next() * 2 - 1, toggleFlight: next() < 0.02 });
    }
    return out;
  }

  it('same inputs give bit-identical states', () => {
    const inputs = script(12345, 3000);
    const a: MovementState[] = [];
    const b: MovementState[] = [];
    let sa = createMovementState(3, -2);
    let sb = createMovementState(3, -2);
    for (const input of inputs) {
      sa = stepMovement(sa, input, DT);
      sb = stepMovement(sb, { ...input }, DT);
      a.push(sa);
      b.push(sb);
    }
    expect(b).toStrictEqual(a);
    for (let i = 0; i < a.length; i++) {
      for (const k of Object.keys(a[i]!) as Array<keyof MovementState>) {
        expect(Object.is(a[i]![k], b[i]![k])).toBe(true);
      }
      expect(isWithinMovementBounds(a[i]!)).toBe(true);
    }
  });

  it('does not mutate the previous state or the input', () => {
    const s = createMovementState();
    const input: MovementInput = { moveX: Number.NaN, moveZ: 5, toggleFlight: true };
    const sCopy = { ...s };
    const inputCopy = { ...input };
    const next = stepMovement(s, input, DT);
    expect(next).not.toBe(s);
    expect(s).toStrictEqual(sCopy);
    expect(input).toStrictEqual(inputCopy);
  });
});
