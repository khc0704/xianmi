// Wire protocol messages. See docs/tech/netcode.md.
import type {
  ActionState,
  CombatButton,
  ElementKind,
  EntityKind,
  GroundShape,
  HitWeight,
  PvpMode,
  SkillId,
  Team,
} from '../combat';
import { sanitizeMovementInput, type MovementInput, type MovementState } from '../movement';

export const PROTOCOL_VERSION = 2;

export const LIMITS = {
  maxClientMessageBytes: 512,
  maxSeq: 0x7fffffff,
  axisSteps: 127,
  aimSteps: 127,
  nameMinLength: 1,
  nameMaxLength: 16,
  resumeTokenLength: 32,
  maxPingId: 0x7fffffff,
  maxClientTimeMs: 1e13,
  maxHandle: 0xffff,
  maxEntitiesPerMessage: 1024,
  maxEventsPerMessage: 4096,
  maxTick: Number.MAX_SAFE_INTEGER,
  maxFactionLength: 32,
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

export const ACTION_STATES = [
  'idle',
  'move',
  'cast',
  'dodge',
  'hitstun',
  'knockdown',
  'stunned',
  'dead',
] as const satisfies readonly ActionState[];

export const ENTITY_KINDS = ['cultivator', 'inkling', 'stoneGolem'] as const satisfies readonly EntityKind[];
export const TEAMS = ['player', 'enemy'] as const satisfies readonly Team[];
export const ELEMENTS = ['none', 'thunder', 'fire', 'water', 'wind', 'wood', 'earth'] as const satisfies readonly ElementKind[];
export const HIT_WEIGHTS = ['light', 'medium', 'heavy', 'burst'] as const satisfies readonly HitWeight[];
export const COMBAT_BUTTONS = ['attack', 'skill1', 'skill2', 'dodge'] as const satisfies readonly CombatButton[];
export const PVP_MODES = ['duel', 'teams'] as const satisfies readonly PvpMode[];
export const SHAPE_KINDS = ['circle', 'arc', 'rect'] as const satisfies readonly GroundShape['kind'][];

export const NET_EVENT_TYPES = [
  'spawn',
  'skillStart',
  'hit',
  'evade',
  'thunderMark',
  'thunderBurst',
  'stun',
  'poiseBreak',
  'telegraph',
  'death',
] as const;

// Compile errors here mean the movement or combat contract gained a member: add it to the lists above
// (and to the codec / validation / replication if it carries new fields).
type AssertNever<T extends never> = T;
export type _AllModesCovered = AssertNever<Exclude<MovementMode, (typeof MOVEMENT_MODES)[number]>>;
export type _AllStateFieldsCovered = AssertNever<
  Exclude<keyof MovementState, (typeof MOVEMENT_STATE_FIELDS)[number]>
>;
export type _AllActionsCovered = AssertNever<Exclude<ActionState, (typeof ACTION_STATES)[number]>>;
export type _AllKindsCovered = AssertNever<Exclude<EntityKind, (typeof ENTITY_KINDS)[number]>>;
export type _AllTeamsCovered = AssertNever<Exclude<Team, (typeof TEAMS)[number]>>;
export type _AllElementsCovered = AssertNever<Exclude<ElementKind, (typeof ELEMENTS)[number]>>;
export type _AllWeightsCovered = AssertNever<Exclude<HitWeight, (typeof HIT_WEIGHTS)[number]>>;
export type _AllButtonsCovered = AssertNever<Exclude<CombatButton, (typeof COMBAT_BUTTONS)[number]>>;
export type _AllPvpModesCovered = AssertNever<Exclude<PvpMode, (typeof PVP_MODES)[number]>>;
export type _AllShapesCovered = AssertNever<Exclude<GroundShape['kind'], (typeof SHAPE_KINDS)[number]>>;
export type _AllEventsCovered = AssertNever<
  Exclude<import('../combat').CombatEvent['type'], (typeof NET_EVENT_TYPES)[number]>
>;

export type { EntityKind };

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

export interface WireTelegraph {
  readonly shape: GroundShape;
  readonly ticks: number;
}

/** `as` = tick the current action started; actionTime at tick T = (T - as) / tickRate. */
export interface CombatView {
  readonly h: number;
  readonly hp: number;
  readonly maxHp: number;
  readonly action: ActionState;
  readonly skillId?: SkillId;
  readonly as: number;
  readonly marks: number;
  readonly poise?: number;
  readonly maxPoise?: number;
  readonly telegraph?: WireTelegraph;
}

export type Cooldowns = Readonly<Record<CombatButton, number>>;

export interface SelfView {
  readonly state: MovementState;
  readonly combat: CombatView;
  /** Ticks until each slot accepts a press again. */
  readonly cooldowns: Cooldowns;
}

export interface EntityEnter {
  id: string;
  kind: EntityKind;
  team: Team;
  name: string;
  faction?: string;
  view: EntityView;
  combat: CombatView;
}

/** Participants are handles; 0 = an entity the server has no handle for. */
export type NetEvent =
  | { type: 'spawn'; tick: number; h: number; kind: EntityKind; x: number; z: number }
  | { type: 'skillStart'; tick: number; caster: number; skillId: SkillId; x: number; z: number; facing: number }
  | {
      type: 'hit';
      tick: number;
      attacker: number;
      target: number;
      skillId: SkillId;
      damage: number;
      crit: boolean;
      element: ElementKind;
      weight: HitWeight;
      x: number;
      z: number;
      dirX: number;
      dirZ: number;
      knockback: number;
    }
  | { type: 'evade'; tick: number; target: number; attacker: number }
  | { type: 'thunderMark'; tick: number; target: number; stacks: number }
  | { type: 'thunderBurst'; tick: number; target: number; attacker: number; damage: number; x: number; z: number }
  | { type: 'stun'; tick: number; target: number; ticks: number }
  | { type: 'poiseBreak'; tick: number; target: number }
  | { type: 'telegraph'; tick: number; caster: number; shape: GroundShape; ticks: number }
  | { type: 'death'; tick: number; target: number; kind: EntityKind; x: number; z: number };

export type NetEventType = NetEvent['type'];

export interface HelloMsg {
  t: 'hello';
  v: number;
  name: string;
  resume?: string;
}

/**
 * mx/mz: movement axes; ax/az: aim direction (both or neither); b: buttons pressed since the previous
 * input (bit per COMBAT_BUTTONS index); vt: snapshot tick the client was showing other entities at.
 */
export interface InputMsg {
  t: 'input';
  seq: number;
  mx: number;
  mz: number;
  fl: boolean;
  ax?: number;
  az?: number;
  b?: number;
  vt?: number;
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
  pvp?: PvpMode;
  faction?: string;
}

export interface SnapshotMsg {
  t: 'snap';
  tick: number;
  ack: number;
  you: SelfView;
  ents: EntityView[];
  cs: CombatView[];
  ev: NetEvent[];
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

export interface ClientInput {
  move: MovementInput;
  aimX: number;
  aimZ: number;
  pressed: Partial<Record<CombatButton, boolean>>;
  viewTick?: number;
}

export interface DecodedInput {
  move: MovementInput;
  aimX: number;
  aimZ: number;
  buttons: number;
  viewTick: number | undefined;
}

export const NO_BUTTONS = 0;
export const ALL_BUTTONS = (1 << COMBAT_BUTTONS.length) - 1;

export function buttonBits(pressed: Partial<Record<CombatButton, boolean>> | undefined): number {
  let bits = 0;
  if (!pressed) return bits;
  COMBAT_BUTTONS.forEach((b, i) => {
    if (pressed[b] === true) bits |= 1 << i;
  });
  return bits;
}

export function pressedFromBits(bits: number): Partial<Record<CombatButton, boolean>> {
  const out: Partial<Record<CombatButton, boolean>> = {};
  COMBAT_BUTTONS.forEach((b, i) => {
    if (bits & (1 << i)) out[b] = true;
  });
  return out;
}

export function encodeInput(seq: number, input: ClientInput): InputMsg {
  const msg: InputMsg = {
    t: 'input',
    seq,
    mx: quantizeAxis(input.move.moveX),
    mz: quantizeAxis(input.move.moveZ),
    fl: input.move.toggleFlight === true,
  };
  const ax = quantizeAim(input.aimX);
  const az = quantizeAim(input.aimZ);
  if (ax !== 0 || az !== 0) {
    msg.ax = ax;
    msg.az = az;
  }
  const b = buttonBits(input.pressed);
  if (b !== NO_BUTTONS) msg.b = b;
  const vt = input.viewTick;
  if (vt !== undefined && Number.isFinite(vt) && vt >= 0) msg.vt = Math.min(LIMITS.maxTick, Math.floor(vt));
  return msg;
}

export function encodeMovementInput(seq: number, input: MovementInput): InputMsg {
  return encodeInput(seq, { move: input, aimX: 0, aimZ: 0, pressed: {} });
}

export function decodeMovementInput(msg: Pick<InputMsg, 'mx' | 'mz' | 'fl'>): MovementInput {
  return {
    moveX: msg.mx / LIMITS.axisSteps,
    moveZ: msg.mz / LIMITS.axisSteps,
    toggleFlight: msg.fl,
  };
}

/** Unsanitised on purpose: the combat sim sanitises it exactly once, like `wireMovementInput` does. */
export function decodeInput(msg: InputMsg): DecodedInput {
  return {
    move: decodeMovementInput(msg),
    aimX: (msg.ax ?? 0) / LIMITS.aimSteps,
    aimZ: (msg.az ?? 0) / LIMITS.aimSteps,
    buttons: msg.b ?? NO_BUTTONS,
    viewTick: msg.vt,
  };
}

export function simulatedInput(msg: Pick<InputMsg, 'mx' | 'mz' | 'fl'>): MovementInput {
  return sanitizeMovementInput(decodeMovementInput(msg));
}

/** The movement intent the server's combat sim derives from this raw input. */
export function wireMovementInput(input: MovementInput): MovementInput {
  return simulatedInput(encodeMovementInput(0, input));
}

function quantizeAxis(v: number): number {
  if (!Number.isFinite(v)) return 0;
  const clamped = v < -1 ? -1 : v > 1 ? 1 : v;
  return withoutNegativeZero(Math.round(clamped * LIMITS.axisSteps));
}

function quantizeAim(v: number): number {
  if (!Number.isFinite(v)) return 0;
  const clamped = v < -1 ? -1 : v > 1 ? 1 : v;
  return withoutNegativeZero(Math.round(clamped * LIMITS.aimSteps));
}

export const VIEW_PRECISION = {
  position: 100,
  altitude: 100,
  facing: 100,
  velocity: 10,
  poise: 10,
  direction: 1000,
  shapeAngle: 1000,
  distance: 100,
} as const;

export function quantize(v: number, steps: number): number {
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
