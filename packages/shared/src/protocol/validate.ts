// Runtime validation of decoded messages. Owner: backend engineer.
//
// The server runs `validateC2S` on *every* client message and never looks at a field it did not
// validate: exact key set (no extras), exact types, finite numbers, integer and range checks.
// The client runs `validateS2C` defensively (extra keys are tolerated there for forward compat).
import type { MovementState } from '../movement';
import {
  LIMITS,
  MOVEMENT_MODES,
  MOVEMENT_STATE_FIELDS,
  type C2SMessage,
  type EntityEnter,
  type EntityView,
  type MovementMode,
  type S2CMessage,
} from './messages';

export type ValidationResult<T> = { ok: true; msg: T } | { ok: false; reason: string };

/** Thrown internally; turned into `{ ok: false }` at the API boundary. */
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

/** Every key of `o` must be in `required` or `optional`, and every `required` key must be present. */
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

// Control, format (bidi overrides, zero-width), surrogate, private-use and unassigned code points.
const FORBIDDEN_NAME_CHARS = /\p{C}/u;
const HEX_TOKEN = new RegExp(`^[0-9a-f]{${LIMITS.resumeTokenLength}}$`);

/** Display-name rule shared by both ends (the server is the one that enforces it). */
export function isValidName(v: unknown): v is string {
  if (typeof v !== 'string' || v.length > LIMITS.nameMaxLength * 2) return false;
  if (v !== v.trim()) return false;
  if (FORBIDDEN_NAME_CHARS.test(v)) return false;
  const codePoints = [...v].length;
  return codePoints >= LIMITS.nameMinLength && codePoints <= LIMITS.nameMaxLength;
}

function mode(v: unknown, what: string): MovementMode {
  if (typeof v !== 'string' || !(MOVEMENT_MODES as readonly string[]).includes(v)) {
    fail(`${what}: bad mode`);
  }
  return v as MovementMode;
}

// ---------------------------------------------------------------------------------------------
// Client -> server (strict)
// ---------------------------------------------------------------------------------------------

function checkC2S(raw: unknown): C2SMessage {
  const o = obj(raw, 'message');
  switch (o.t) {
    case 'input':
      exactKeys(o, ['t', 'seq', 'mx', 'mz', 'fl'], [], 'input');
      return {
        t: 'input',
        seq: int(o.seq, 0, LIMITS.maxSeq, 'input.seq'),
        mx: int(o.mx, -LIMITS.axisSteps, LIMITS.axisSteps, 'input.mx'),
        mz: int(o.mz, -LIMITS.axisSteps, LIMITS.axisSteps, 'input.mz'),
        fl: bool(o.fl, 'input.fl'),
      };
    case 'ping':
      exactKeys(o, ['t', 'id', 'ct'], [], 'ping');
      return {
        t: 'ping',
        id: int(o.id, 0, LIMITS.maxPingId, 'ping.id'),
        ct: num(o.ct, -LIMITS.maxClientTimeMs, LIMITS.maxClientTimeMs, 'ping.ct'),
      };
    case 'hello': {
      exactKeys(o, ['t', 'v', 'name'], ['resume'], 'hello');
      // Any integer version is *well-formed*; a mismatch is answered with a clean VersionMismatch
      // close by the gateway rather than counted as malicious.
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

/**
 * Validate an untrusted, already-decoded client message. Returns a fresh object containing only
 * validated fields (never the caller's object), so nothing unchecked can leak further in.
 */
export function validateC2S(raw: unknown): ValidationResult<C2SMessage> {
  try {
    return { ok: true, msg: checkC2S(raw) };
  } catch (e) {
    if (e instanceof Invalid) return { ok: false, reason: e.message };
    throw e;
  }
}

// ---------------------------------------------------------------------------------------------
// Server -> client (defensive; tolerates extra keys)
// ---------------------------------------------------------------------------------------------

export function checkMovementState(raw: unknown, what = 'state'): MovementState {
  const o = obj(raw, what);
  const out: Record<string, unknown> = {};
  for (const k of MOVEMENT_STATE_FIELDS) {
    out[k] = k === 'mode' ? mode(o[k], `${what}.mode`) : finite(o[k], `${what}.${k}`);
  }
  return out as unknown as MovementState;
}

function checkView(raw: unknown, what: string): EntityView {
  const o = obj(raw, what);
  return {
    h: int(o.h, 1, LIMITS.maxHandle, `${what}.h`),
    x: finite(o.x, `${what}.x`),
    z: finite(o.z, `${what}.z`),
    altitude: finite(o.altitude, `${what}.altitude`),
    facing: finite(o.facing, `${what}.facing`),
    mode: mode(o.mode, `${what}.mode`),
    vx: finite(o.vx, `${what}.vx`),
    vz: finite(o.vz, `${what}.vz`),
  };
}

function checkEnter(raw: unknown, what: string): EntityEnter {
  const o = obj(raw, what);
  if (o.kind !== 'player') fail(`${what}.kind: unknown`);
  return {
    id: str(o.id, 64, `${what}.id`),
    kind: 'player',
    name: str(o.name, LIMITS.nameMaxLength * 2, `${what}.name`),
    view: checkView(o.view, `${what}.view`),
  };
}

const MAX_TICK = Number.MAX_SAFE_INTEGER;

function checkS2C(raw: unknown): S2CMessage {
  const o = obj(raw, 'message');
  switch (o.t) {
    case 'snap':
      return {
        t: 'snap',
        tick: int(o.tick, 0, MAX_TICK, 'snap.tick'),
        ack: int(o.ack, -1, LIMITS.maxSeq, 'snap.ack'),
        you: checkMovementState(o.you, 'snap.you'),
        ents: arr(o.ents, LIMITS.maxEntitiesPerMessage, 'snap.ents').map((e, i) =>
          checkView(e, `snap.ents[${i}]`),
        ),
      };
    case 'enter':
      return {
        t: 'enter',
        tick: int(o.tick, 0, MAX_TICK, 'enter.tick'),
        ents: arr(o.ents, LIMITS.maxEntitiesPerMessage, 'enter.ents').map((e, i) =>
          checkEnter(e, `enter.ents[${i}]`),
        ),
      };
    case 'leave':
      return {
        t: 'leave',
        tick: int(o.tick, 0, MAX_TICK, 'leave.tick'),
        hs: arr(o.hs, LIMITS.maxEntitiesPerMessage, 'leave.hs').map((h, i) =>
          int(h, 1, LIMITS.maxHandle, `leave.hs[${i}]`),
        ),
      };
    case 'pong':
      return {
        t: 'pong',
        id: int(o.id, 0, LIMITS.maxPingId, 'pong.id'),
        ct: finite(o.ct, 'pong.ct'),
        st: finite(o.st, 'pong.st'),
      };
    case 'welcome':
      return {
        t: 'welcome',
        v: int(o.v, 0, 0xffff, 'welcome.v'),
        id: str(o.id, 64, 'welcome.id'),
        h: int(o.h, 1, LIMITS.maxHandle, 'welcome.h'),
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

/** Validate a decoded server message (client side). Returns a fresh, validated object. */
export function validateS2C(raw: unknown): ValidationResult<S2CMessage> {
  try {
    return { ok: true, msg: checkS2C(raw) };
  } catch (e) {
    if (e instanceof Invalid) return { ok: false, reason: e.message };
    throw e;
  }
}
