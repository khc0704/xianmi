// Wire protocol message types (client <-> realtime server). Owner: backend engineer.
//
// These are the *semantic* messages game code works with. How they are laid out on the wire is the
// codec's business (see codec.ts): the JSON codec packs hot messages into tuples, a future binary
// codec can do bit-packing — neither changes these types or the code that uses them.
//
// Rules:
// - The client only ever sends *intents* (inputs, pings). It never sends positions, speeds or results.
// - Entity identity is a globally-unique string id (D-006). `h` (handle) is a small integer that is
//   only valid inside one zone line and only for compactness on the wire; it is announced with
//   `enter` and retired with `leave`, which are delivered in order before any snapshot that uses it.
import { sanitizeMovementInput, type MovementInput, type MovementState } from '../movement';

/** Bump on any incompatible wire change. The server refuses other versions (close code VersionMismatch). */
export const PROTOCOL_VERSION = 1;

// ---------------------------------------------------------------------------------------------
// Limits shared by both ends (validation uses these; the server may be configured stricter).
// ---------------------------------------------------------------------------------------------

export const LIMITS = {
  /** Largest accepted client message, bytes (encoded). */
  maxClientMessageBytes: 512,
  /** Input sequence numbers are integers in [0, maxSeq]. 2^31-1 ≈ 2.2 years at 30 Hz; never wraps. */
  maxSeq: 0x7fffffff,
  /** Movement axes travel as integers in [-axisSteps, axisSteps] (fits an i8). */
  axisSteps: 127,
  /** Display name length in Unicode code points. */
  nameMinLength: 1,
  nameMaxLength: 16,
  /** Resume tokens are this many lowercase hex characters. */
  resumeTokenLength: 32,
  /** Ping ids are integers in [0, maxPingId]. */
  maxPingId: 0x7fffffff,
  /** Client clock values (ms) echoed by pong must be finite and within ±this. */
  maxClientTimeMs: 1e13,
  /** Wire handles are u16; 0 is never used. */
  maxHandle: 0xffff,
  /** Most entities one snapshot / enter message may carry (validation upper bound). */
  maxEntitiesPerMessage: 1024,
} as const;

/** WebSocket close codes the server uses (4000–4999 are application-defined). */
export const CloseCode = {
  Normal: 1000,
  /** Server is going down; reconnect later. */
  Shutdown: 4000,
  /** Client protocol version differs — reload the client. Do not auto-reconnect. */
  VersionMismatch: 4001,
  /** The same session was resumed by another connection. Do not auto-reconnect. */
  Replaced: 4002,
  /** Too many malformed / illegal messages. Do not auto-reconnect. */
  PolicyViolation: 4003,
  /** Sustained message flooding. */
  RateLimited: 4004,
  /** No `hello` within the handshake window. */
  HandshakeTimeout: 4005,
  /** Server or zone at capacity; retry with backoff. */
  ServerFull: 4006,
  /** Nothing received for too long. */
  IdleTimeout: 4007,
  /** Client could not keep up with the snapshot stream (send buffer overflow). */
  SlowConsumer: 4008,
} as const;
export type CloseCode = (typeof CloseCode)[keyof typeof CloseCode];

/** Close codes after which a client must NOT reconnect automatically. */
export const NO_RECONNECT_CODES: readonly number[] = [
  CloseCode.VersionMismatch,
  CloseCode.Replaced,
  CloseCode.PolicyViolation,
];

// ---------------------------------------------------------------------------------------------
// Movement modes and state fields (kept in lock-step with movement.ts by compile-time checks)
// ---------------------------------------------------------------------------------------------

export type MovementMode = MovementState['mode'];

/** Wire order of movement modes (binary/tuple encodings send the index). */
export const MOVEMENT_MODES = ['ground', 'takeoff', 'flight', 'landing'] as const satisfies readonly MovementMode[];

/** Wire order of the full movement state (the own-player state is sent exactly, field by field). */
export const MOVEMENT_STATE_FIELDS = [
  'x',
  'z',
  'altitude',
  'facing',
  'mode',
  'vx',
  'vz',
  'vy',
  'modeTime',
] as const satisfies readonly (keyof MovementState)[];

// If movement.ts gains a mode or a state field, one of these fails to compile: add it above (and to
// the codec / validation) so snapshots keep carrying the *full* state for exact reconciliation.
type AssertNever<T extends never> = T;
export type _AllModesCovered = AssertNever<Exclude<MovementMode, (typeof MOVEMENT_MODES)[number]>>;
export type _AllStateFieldsCovered = AssertNever<
  Exclude<keyof MovementState, (typeof MOVEMENT_STATE_FIELDS)[number]>
>;

// ---------------------------------------------------------------------------------------------
// Payload shapes
// ---------------------------------------------------------------------------------------------

/**
 * Replicated view of a *remote* entity, quantized (see `quantizeView`): good enough to render and
 * interpolate, not to re-simulate. The own player gets the exact `MovementState` instead.
 */
export interface EntityView {
  /** Wire handle (see file header). */
  h: number;
  x: number;
  z: number;
  altitude: number;
  facing: number;
  mode: MovementMode;
  /** Planar velocity (m/s): animation speed and short extrapolation. */
  vx: number;
  vz: number;
}

export type EntityKind = 'player';

/** First sight of an entity: identity + static presentation data + its current view. */
export interface EntityEnter {
  /** Globally-unique id (D-006). */
  id: string;
  kind: EntityKind;
  name: string;
  view: EntityView;
}

// ---------------------------------------------------------------------------------------------
// Client -> server
// ---------------------------------------------------------------------------------------------

export interface HelloMsg {
  t: 'hello';
  /** Must equal PROTOCOL_VERSION. */
  v: number;
  /** Display name (placeholder until accounts / characters exist). */
  name: string;
  /** Token from a previous `welcome`, to resume the same character after a reconnect. */
  resume?: string;
}

/**
 * One simulation tick of intent. Exactly one input is consumed per server tick per player, so
 * sending more, or faster, never moves anyone faster.
 */
export interface InputMsg {
  t: 'input';
  /** Strictly increasing per connection. Acknowledged back as `snap.ack`. */
  seq: number;
  /** Movement axes as integers in [-LIMITS.axisSteps, LIMITS.axisSteps]; see `encodeMovementInput`. */
  mx: number;
  mz: number;
  /** Edge-triggered flight toggle for this tick. */
  fl: boolean;
}

export interface PingMsg {
  t: 'ping';
  id: number;
  /** Client clock (ms), echoed back untouched. */
  ct: number;
}

export type C2SMessage = HelloMsg | InputMsg | PingMsg;
export type C2SType = C2SMessage['t'];

// ---------------------------------------------------------------------------------------------
// Server -> client
// ---------------------------------------------------------------------------------------------

export interface WelcomeMsg {
  t: 'welcome';
  v: number;
  /** Your entity's globally-unique id. */
  id: string;
  /** Your wire handle in this zone line. */
  h: number;
  zone: string;
  line: number;
  /** Simulation tick rate (Hz) and snapshot rate (Hz). */
  tickRate: number;
  snapshotRate: number;
  /** Current server tick and server clock (ms). Tick k happens at server time k * 1000 / tickRate. */
  tick: number;
  time: number;
  /** Exact authoritative state to start predicting from. */
  state: MovementState;
  /** Secret token to resume this character after a dropped connection. */
  resume: string;
  /** AOI radii (m): entities enter view inside `aoiEnter` and leave beyond `aoiLeave`. */
  aoiEnter: number;
  aoiLeave: number;
}

export interface SnapshotMsg {
  t: 'snap';
  /** Server tick this snapshot describes. */
  tick: number;
  /** Seq of the last input the server *applied* for you (-1 if none yet). */
  ack: number;
  /** Your exact authoritative state after `tick` (for reconciliation). */
  you: MovementState;
  /**
   * Remote entities in your AOI whose view changed since the previous snapshot you received.
   * Known entities that are absent are unchanged (the stream is reliable and ordered).
   */
  ents: EntityView[];
}

export interface EnterMsg {
  t: 'enter';
  tick: number;
  ents: EntityEnter[];
}

export interface LeaveMsg {
  t: 'leave';
  tick: number;
  /** Handles that left your AOI (or the zone). They may be reused by a later `enter`. */
  hs: number[];
}

export interface PongMsg {
  t: 'pong';
  id: number;
  /** Echo of `ping.ct`. */
  ct: number;
  /** Server clock (ms) when the ping was handled. */
  st: number;
}

export interface ErrorMsg {
  t: 'error';
  /** A CloseCode value; the connection is closed right after. */
  code: number;
  msg: string;
}

export type S2CMessage = WelcomeMsg | SnapshotMsg | EnterMsg | LeaveMsg | PongMsg | ErrorMsg;
export type S2CType = S2CMessage['t'];

// ---------------------------------------------------------------------------------------------
// Quantization (protocol-level precision; every codec must honour it)
// ---------------------------------------------------------------------------------------------

/**
 * Movement input as it travels on the wire. The client must predict with `wireMovementInput(input)`
 * — exactly what the server will apply — so prediction and authority stay bit-identical whatever
 * codec is in use.
 */
export function encodeMovementInput(seq: number, input: MovementInput): InputMsg {
  return {
    t: 'input',
    seq,
    mx: quantizeAxis(input.moveX),
    mz: quantizeAxis(input.moveZ),
    fl: input.toggleFlight === true,
  };
}

/** Inverse of `encodeMovementInput` (both ends use this, so the division is the same everywhere). */
export function decodeMovementInput(msg: Pick<InputMsg, 'mx' | 'mz' | 'fl'>): MovementInput {
  return {
    moveX: msg.mx / LIMITS.axisSteps,
    moveZ: msg.mz / LIMITS.axisSteps,
    toggleFlight: msg.fl,
  };
}

/**
 * The exact `MovementInput` the server simulates for an input message (decode + sanitize). The
 * server uses this, and client prediction must too, so both feed `stepMovement` identical values.
 */
export function simulatedInput(msg: Pick<InputMsg, 'mx' | 'mz' | 'fl'>): MovementInput {
  return sanitizeMovementInput(decodeMovementInput(msg));
}

/** What the server will simulate for a local `input`: quantize round-trip + sanitize. Predict with this. */
export function wireMovementInput(input: MovementInput): MovementInput {
  return simulatedInput(encodeMovementInput(0, input));
}

function quantizeAxis(v: number): number {
  if (!Number.isFinite(v)) return 0;
  const c = v < -1 ? -1 : v > 1 ? 1 : v;
  // `+ 0` turns -0 into 0 so the wire never carries "-0".
  return Math.round(c * LIMITS.axisSteps) + 0;
}

/** Precision of replicated remote views (steps per unit). */
export const VIEW_PRECISION = {
  position: 100, // 1 cm
  altitude: 100,
  facing: 100, // 0.01 rad
  velocity: 10, // 0.1 m/s
} as const;

function q(v: number, steps: number): number {
  return Math.round(v * steps) / steps + 0;
}

/** Quantized remote view of a movement state. Deterministic; equal inputs give equal views. */
export function quantizeView(h: number, s: MovementState): EntityView {
  return {
    h,
    x: q(s.x, VIEW_PRECISION.position),
    z: q(s.z, VIEW_PRECISION.position),
    altitude: q(s.altitude, VIEW_PRECISION.altitude),
    facing: q(s.facing, VIEW_PRECISION.facing),
    mode: s.mode,
    vx: q(s.vx, VIEW_PRECISION.velocity),
    vz: q(s.vz, VIEW_PRECISION.velocity),
  };
}

export function viewsEqual(a: EntityView, b: EntityView): boolean {
  return (
    a.x === b.x &&
    a.z === b.z &&
    a.altitude === b.altitude &&
    a.facing === b.facing &&
    a.mode === b.mode &&
    a.vx === b.vx &&
    a.vz === b.vz
  );
}
