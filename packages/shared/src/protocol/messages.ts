// Wire protocol messages. See docs/tech/netcode.md.
import { sanitizeMovementInput, type MovementInput, type MovementState } from '../movement';

export const PROTOCOL_VERSION = 1;

export const LIMITS = {
  maxClientMessageBytes: 512,
  maxSeq: 0x7fffffff,
  axisSteps: 127,
  nameMinLength: 1,
  nameMaxLength: 16,
  resumeTokenLength: 32,
  maxPingId: 0x7fffffff,
  maxClientTimeMs: 1e13,
  maxHandle: 0xffff,
  maxEntitiesPerMessage: 1024,
} as const;

export const CloseCode = {
  Normal: 1000,
  Shutdown: 4000,
  VersionMismatch: 4001,
  Replaced: 4002,
  PolicyViolation: 4003,
  RateLimited: 4004,
  HandshakeTimeout: 4005,
  ServerFull: 4006,
  IdleTimeout: 4007,
  SlowConsumer: 4008,
} as const;
export type CloseCode = (typeof CloseCode)[keyof typeof CloseCode];

export const NO_RECONNECT_CODES: readonly number[] = [
  CloseCode.VersionMismatch,
  CloseCode.Replaced,
  CloseCode.PolicyViolation,
];

export type MovementMode = MovementState['mode'];

export const MOVEMENT_MODES = ['ground', 'takeoff', 'flight', 'landing'] as const satisfies readonly MovementMode[];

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

// Compile errors here mean movement.ts gained a mode or a state field: add it to the lists above.
type AssertNever<T extends never> = T;
export type _AllModesCovered = AssertNever<Exclude<MovementMode, (typeof MOVEMENT_MODES)[number]>>;
export type _AllStateFieldsCovered = AssertNever<
  Exclude<keyof MovementState, (typeof MOVEMENT_STATE_FIELDS)[number]>
>;

export interface EntityView {
  readonly h: number;
  readonly x: number;
  readonly z: number;
  readonly altitude: number;
  readonly facing: number;
  readonly mode: MovementMode;
  readonly vx: number;
  readonly vz: number;
}

export type EntityKind = 'player';

export interface EntityEnter {
  id: string;
  kind: EntityKind;
  name: string;
  view: EntityView;
}

export interface HelloMsg {
  t: 'hello';
  v: number;
  name: string;
  resume?: string;
}

export interface InputMsg {
  t: 'input';
  seq: number;
  mx: number;
  mz: number;
  fl: boolean;
}

export interface PingMsg {
  t: 'ping';
  id: number;
  ct: number;
}

export type C2SMessage = HelloMsg | InputMsg | PingMsg;
export type C2SType = C2SMessage['t'];

export interface WelcomeMsg {
  t: 'welcome';
  v: number;
  id: string;
  h: number;
  zone: string;
  line: number;
  tickRate: number;
  snapshotRate: number;
  tick: number;
  time: number;
  state: MovementState;
  resume: string;
  aoiEnter: number;
  aoiLeave: number;
}

export interface SnapshotMsg {
  t: 'snap';
  tick: number;
  ack: number;
  you: MovementState;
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
  hs: number[];
}

export interface PongMsg {
  t: 'pong';
  id: number;
  ct: number;
  st: number;
}

export interface ErrorMsg {
  t: 'error';
  code: number;
  msg: string;
}

export type S2CMessage = WelcomeMsg | SnapshotMsg | EnterMsg | LeaveMsg | PongMsg | ErrorMsg;
export type S2CType = S2CMessage['t'];

export function encodeMovementInput(seq: number, input: MovementInput): InputMsg {
  return {
    t: 'input',
    seq,
    mx: quantizeAxis(input.moveX),
    mz: quantizeAxis(input.moveZ),
    fl: input.toggleFlight === true,
  };
}

export function decodeMovementInput(msg: Pick<InputMsg, 'mx' | 'mz' | 'fl'>): MovementInput {
  return {
    moveX: msg.mx / LIMITS.axisSteps,
    moveZ: msg.mz / LIMITS.axisSteps,
    toggleFlight: msg.fl,
  };
}

export function simulatedInput(msg: Pick<InputMsg, 'mx' | 'mz' | 'fl'>): MovementInput {
  return sanitizeMovementInput(decodeMovementInput(msg));
}

export function wireMovementInput(input: MovementInput): MovementInput {
  return simulatedInput(encodeMovementInput(0, input));
}

function quantizeAxis(v: number): number {
  if (!Number.isFinite(v)) return 0;
  const clamped = v < -1 ? -1 : v > 1 ? 1 : v;
  return withoutNegativeZero(Math.round(clamped * LIMITS.axisSteps));
}

export const VIEW_PRECISION = {
  position: 100,
  altitude: 100,
  facing: 100,
  velocity: 10,
} as const;

function quantize(v: number, steps: number): number {
  return withoutNegativeZero(Math.round(v * steps) / steps);
}

function withoutNegativeZero(v: number): number {
  return v + 0;
}

export function quantizeView(h: number, s: MovementState): EntityView {
  return {
    h,
    x: quantize(s.x, VIEW_PRECISION.position),
    z: quantize(s.z, VIEW_PRECISION.position),
    altitude: quantize(s.altitude, VIEW_PRECISION.altitude),
    facing: quantize(s.facing, VIEW_PRECISION.facing),
    mode: s.mode,
    vx: quantize(s.vx, VIEW_PRECISION.velocity),
    vz: quantize(s.vz, VIEW_PRECISION.velocity),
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
