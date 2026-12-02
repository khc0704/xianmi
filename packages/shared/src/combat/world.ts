// Combat world API (contract owned by the director; internals owned by the combat engineer).
// The exported function names/signatures are the contract; everything else may change.
//
// Pure and deterministic: fixed 30 Hz tick, seeded RNG in the world, no Date/Math.random/DOM.
// Same seed + same spawn calls + same inputs ⇒ bit-identical state and events (same JS engine).
//
// Tick pipeline (stepCombat). All iteration is in spawn order.
//   0. Intents   sanitise each CombatInput; enemies without an explicit input run their AI against
//                the start-of-tick state.
//   1. Actions   per entity: CC expiry, 雷印 decay, poise regen → skill end → input buffer
//                (start / cancel) → move-cancel → motion (root motion while casting/dodging,
//                knockback while staggered or dead, stepMovement otherwise).
//   2. Hits      every live hitbox of every caster vs. every opposing entity (post-motion positions).
//   3. Cleanup   corpses whose time is up are removed; views are synced.
//
// Event order inside one step's array:
//   spawn events from spawn* calls since the last step (call order)
//   → phase 1 per entity: thunderMark{0} (decay), skillStart, telegraph
//   → phase 2 per caster, per hitbox, per target:
//        evade
//      | hit, [death]                                              (killing blow)
//      | hit, [thunderMark{n}], [thunderBurst, thunderMark{0}, [death]], [poiseBreak], [stun]
import {
  MOVEMENT,
  createMovementState,
  sanitizeMovementInput,
  stepMovement,
  type MovementInput,
} from '../movement';
import { CC_PRIORITY, clearIntent, isFree, type Actor, type Intent } from './actor';
import { thinkEnemy } from './ai';
import { circleHitsShape, placeShape, toGroundShape, type PlacedShape } from './geometry';
import { createRng, rngInt, rngNext, type Rng } from './rng';
import { SKILLS, skillPhaseAt, type HitboxDef, type SkillDef } from './skills';
import { COMBAT, ENTITY_STATS, WEIGHT_RANK } from './stats';
import type {
  ActionState,
  CombatButton,
  CombatEntityView,
  CombatEvent,
  CombatInput,
  CombatWorldOptions,
  EnemyKind,
  EntityId,
  EntityKind,
  GroundShape,
  SkillId,
  Team,
} from './types';

/** Mutable world state. Treat as opaque outside `combat/`; read entities through the views. */
export interface CombatWorld {
  readonly options: CombatWorldOptions;
  /** Index of the next step; events emitted by a step carry the tick value it started with. */
  tick: number;
  nextId: number;
  /** Live views keyed by id (same keys and order as `actors`). */
  entities: Map<EntityId, CombatEntityView>;
  pendingEvents: CombatEvent[];
  /** Internal entity records. */
  actors: Map<EntityId, Actor>;
  /** Seeded RNG (crits, damage variance, AI jitter). */
  rng: Rng;
  /** Spawn counter (iteration order / tie-breaks). */
  nextSerial: number;
}

/** Slot order; when several buttons arrive on one tick the last one here wins. */
const BUTTONS: readonly CombatButton[] = ['attack', 'skill1', 'skill2', 'dodge'];
const TICK_RATE = MOVEMENT.tickRate;
const DT = 1 / TICK_RATE;
const ZERO_MOVE: MovementInput = { moveX: 0, moveZ: 0, toggleFlight: false };
/** |move| above this counts as "the player is steering" (dodge direction, move-cancel). */
const MOVE_DEADZONE2 = 0.1 * 0.1;
/** Aim vectors shorter than this mean "no explicit aim". */
const AIM_EPSILON = 1e-6;
const KB_TICKS = COMBAT.knockbackTicks;
const KB_SUM = (KB_TICKS * (KB_TICKS + 1)) / 2;
const GOLDEN_ANGLE = 2.399963229728653;

export function createCombatWorld(options: CombatWorldOptions): CombatWorld {
  return {
    options,
    tick: 0,
    nextId: 1,
    entities: new Map(),
    pendingEvents: [],
    actors: new Map(),
    rng: createRng(options.seed),
    nextSerial: 0,
  };
}

function newId(world: CombatWorld): EntityId {
  let id: EntityId;
  do id = `${world.options.idPrefix}:${world.nextId++}`;
  while (world.actors.has(id));
  return id;
}

/** Spawn a player (cultivator). Re-using an existing id replaces that entity. */
export function spawnPlayer(
  world: CombatWorld,
  opts: { id?: EntityId; x: number; z: number },
): EntityId {
  const id = opts.id ?? newId(world);
  if (world.actors.has(id)) removeEntity(world, id);
  addActor(world, id, 'player', 'cultivator', opts.x, opts.z);
  return id;
}

export function spawnEnemy(world: CombatWorld, kind: EnemyKind, x: number, z: number): EntityId {
  const id = newId(world);
  const a = addActor(world, id, 'enemy', kind, x, z);
  // Stagger first attacks so a freshly spawned pack does not bite in perfect unison.
  a.aiNextAttack = world.tick + rngInt(world.rng, 0, 20);
  return id;
}

function addActor(
  world: CombatWorld,
  id: EntityId,
  team: Team,
  kind: EntityKind,
  x: number,
  z: number,
): Actor {
  x = Number.isFinite(x) ? x : 0;
  z = Number.isFinite(z) ? z : 0;
  const stats = ENTITY_STATS[kind];
  const m = createMovementState(x, z);
  const view: CombatEntityView = {
    id,
    team,
    kind,
    movement: m,
    hp: stats.maxHp,
    maxHp: stats.maxHp,
    action: 'idle',
    actionTime: 0,
    thunderMarks: 0,
    invulnerable: false,
    ...(stats.maxPoise > 0 ? { poise: stats.maxPoise, maxPoise: stats.maxPoise } : {}),
    ...(team === 'player' ? { cooldowns: { attack: 0, skill1: 0, skill2: 0, dodge: 0 } } : {}),
  };
  const serial = world.nextSerial++;
  const a: Actor = {
    id,
    serial,
    team,
    kind,
    stats,
    view,
    intent: clearIntent({} as Intent),
    m,
    hp: stats.maxHp,
    action: 'idle',
    actionStart: world.tick,
    skill: undefined,
    dirX: 0,
    dirZ: 1,
    castFacing: 0,
    moved: 0,
    hitSets: [],
    telegraph: undefined,
    ccEnd: 0,
    kbX: 0,
    kbZ: 0,
    kbDist: 0,
    kbStart: 0,
    marks: 0,
    markExpire: 0,
    poise: stats.maxPoise,
    poiseHitTick: 0,
    cooldownReady: { attack: 0, skill1: 0, skill2: 0, dodge: 0 },
    buf: undefined,
    bufTick: 0,
    bufAimX: 0,
    bufAimZ: 0,
    bufMoveX: 0,
    bufMoveZ: 0,
    comboNext: undefined,
    comboExpire: 0,
    removeAt: -1,
    aiNextAttack: 0,
    sepX: Math.sin(serial * GOLDEN_ANGLE),
    sepZ: Math.cos(serial * GOLDEN_ANGLE),
  };
  world.actors.set(id, a);
  world.entities.set(id, view);
  world.pendingEvents.push({ type: 'spawn', tick: world.tick, id, kind, x, z });
  return a;
}

export function removeEntity(world: CombatWorld, id: EntityId): void {
  world.actors.delete(id);
  world.entities.delete(id);
}

/**
 * Live view of an entity: the same object is updated in place every step (its `movement` is a new
 * object each step, so keep the previous one for interpolation). Undefined once removed.
 */
export function getEntity(world: CombatWorld, id: EntityId): CombatEntityView | undefined {
  return world.entities.get(id);
}

export function getEntities(world: CombatWorld): Iterable<CombatEntityView> {
  return world.entities.values();
}

/**
 * Server-side input validation (anti-cheat §7.3): non-finite numbers become 0, the aim becomes a
 * unit vector (or 0,0 = no explicit aim), only literal `true` presses of known buttons survive.
 */
export function sanitizeCombatInput(raw: unknown): CombatInput {
  const it = readIntent(raw, clearIntent({} as Intent));
  const pressed: Partial<Record<CombatButton, boolean>> = {};
  const r = isObject(raw) ? (raw as { pressed?: unknown }).pressed : undefined;
  if (isObject(r)) {
    for (const b of BUTTONS) if ((r as Record<string, unknown>)[b] === true) pressed[b] = true;
  }
  return {
    move: { moveX: it.moveX, moveZ: it.moveZ, toggleFlight: it.toggleFlight },
    aimX: it.aimX,
    aimZ: it.aimZ,
    pressed,
  };
}

/** Advance exactly one tick (MOVEMENT_DT). Returns the events produced during this tick. */
export function stepCombat(
  world: CombatWorld,
  inputs: ReadonlyMap<EntityId, CombatInput>,
): CombatEvent[] {
  const now = world.tick;
  const ev = world.pendingEvents;
  world.pendingEvents = [];

  // --- 0. Intents (start-of-tick state) -------------------------------------------------------
  const players: Actor[] = [];
  const enemies: Actor[] = [];
  for (const a of world.actors.values()) {
    if (a.action === 'dead') continue;
    (a.team === 'player' ? players : enemies).push(a);
  }
  for (const a of world.actors.values()) {
    const raw = inputs.get(a.id);
    if (a.action === 'dead') clearIntent(a.intent);
    else if (raw !== undefined) readIntent(raw, a.intent);
    else if (a.team === 'enemy') thinkEnemy(a, players, enemies, world.rng, now, a.intent);
    else clearIntent(a.intent);
  }

  // --- 1. Actions + motion --------------------------------------------------------------------
  for (const a of world.actors.values()) updateActor(world, a, a.intent, now, ev);

  // --- 2. Hits --------------------------------------------------------------------------------
  for (const a of world.actors.values()) if (a.skill) resolveHits(world, a, now, ev);

  // --- 3. Cleanup + views ---------------------------------------------------------------------
  for (const a of world.actors.values()) {
    if (a.action === 'dead' && a.removeAt >= 0 && now >= a.removeAt) removeEntity(world, a.id);
    else syncView(a, now);
  }
  world.tick = now + 1;
  return ev;
}

/**
 * Debug: the hitboxes that were live on the last simulated tick, as ground shapes
 * (rect x/z = centre). For drawing hitboxes in a dev overlay; not needed for gameplay.
 */
export function getActiveHitShapes(
  world: CombatWorld,
): Array<{ caster: EntityId; skillId: SkillId; shape: GroundShape }> {
  const now = world.tick - 1;
  const out: Array<{ caster: EntityId; skillId: SkillId; shape: GroundShape }> = [];
  for (const a of world.actors.values()) {
    const sk = a.skill;
    if (!sk) continue;
    const st = now - a.actionStart;
    for (const hb of sk.hitboxes) {
      if (st < hb.from || st >= hb.to) continue;
      const p = placeShape(hb.shape, a.m.x, a.m.z, a.dirX, a.dirZ, a.moved);
      out.push({ caster: a.id, skillId: sk.id, shape: toGroundShape(p) });
    }
  }
  return out;
}

// =============================================================================================
// Input
// =============================================================================================

function isObject(v: unknown): v is object {
  return typeof v === 'object' && v !== null;
}

function finiteOr0(v: unknown): number {
  return typeof v === 'number' && Number.isFinite(v) ? v : 0;
}

/** Sanitise an untrusted CombatInput into `out`. Never throws on garbage. */
function readIntent(raw: unknown, out: Intent): Intent {
  clearIntent(out);
  if (!isObject(raw)) return out;
  const r = raw as Partial<Record<keyof CombatInput, unknown>>;
  if (isObject(r.move)) {
    const mv = r.move as Partial<Record<keyof MovementInput, unknown>>;
    const s = sanitizeMovementInput({
      moveX: finiteOr0(mv.moveX),
      moveZ: finiteOr0(mv.moveZ),
      toggleFlight: mv.toggleFlight === true,
    });
    out.moveX = s.moveX;
    out.moveZ = s.moveZ;
    out.toggleFlight = s.toggleFlight;
  }
  let ax = finiteOr0(r.aimX);
  let az = finiteOr0(r.aimZ);
  const big = Math.max(Math.abs(ax), Math.abs(az));
  if (big > AIM_EPSILON) {
    ax /= big; // pre-scale so huge finite values cannot overflow
    az /= big;
    const len = Math.sqrt(ax * ax + az * az);
    out.aimX = ax / len;
    out.aimZ = az / len;
  }
  if (isObject(r.pressed)) {
    const p = r.pressed as Record<string, unknown>;
    for (const b of BUTTONS) if (p[b] === true) out.press = b;
  }
  return out;
}

// =============================================================================================
// Phase 1: actions and motion
// =============================================================================================

function setAction(a: Actor, action: ActionState, now: number): void {
  a.action = action;
  a.actionStart = now;
}

function endSkill(a: Actor, now: number): void {
  a.skill = undefined;
  a.telegraph = undefined;
  a.moved = 0;
  setAction(a, 'idle', now);
}

function updateActor(w: CombatWorld, a: Actor, it: Intent, now: number, ev: CombatEvent[]): void {
  if (a.action === 'dead') {
    moveStaggered(a, now);
    return;
  }

  // Timers.
  if (CC_PRIORITY[a.action] !== undefined && now >= a.ccEnd) {
    if (a.action === 'knockdown') a.poise = a.stats.maxPoise;
    setAction(a, 'idle', now);
  }
  if (a.marks > 0 && now >= a.markExpire) {
    a.marks = 0;
    ev.push({ type: 'thunderMark', tick: now, target: a.id, stacks: 0 });
  }
  const st = a.stats;
  if (
    st.maxPoise > 0 &&
    a.action !== 'knockdown' &&
    a.poise < st.maxPoise &&
    now - a.poiseHitTick >= st.poiseRegenDelay
  ) {
    a.poise = Math.min(st.maxPoise, a.poise + st.poiseRegen);
  }

  // Natural end of the current skill.
  if (a.skill && now - a.actionStart >= a.skill.total) endSkill(a, now);

  // Input buffer: newest press wins; it waits up to inputBufferTicks for a window to open.
  if (it.press !== undefined) {
    a.buf = it.press;
    a.bufTick = now;
    a.bufAimX = it.aimX;
    a.bufAimZ = it.aimZ;
    a.bufMoveX = it.moveX;
    a.bufMoveZ = it.moveZ;
  }
  if (a.buf !== undefined) consumeBuffer(w, a, it, now, ev);

  // Movement cancels late recovery.
  if (
    a.skill &&
    now - a.actionStart >= a.skill.moveCancelFrom &&
    it.moveX * it.moveX + it.moveZ * it.moveZ > MOVE_DEADZONE2
  ) {
    endSkill(a, now);
  }

  // Motion.
  if (a.skill) rootMotion(a, now);
  else if (CC_PRIORITY[a.action] !== undefined) moveStaggered(a, now);
  else freeMove(a, it, now);
}

function consumeBuffer(w: CombatWorld, a: Actor, it: Intent, now: number, ev: CombatEvent[]) {
  const slot = a.buf;
  if (slot === undefined) return;
  // Expired, or airborne (flying disables attacks, skills and dodge).
  if (now - a.bufTick > COMBAT.inputBufferTicks || a.m.mode !== 'ground') {
    a.buf = undefined;
    return;
  }
  const canAct = isFree(a) || (a.skill !== undefined && now - a.actionStart >= a.skill.cancelFrom);
  if (!canAct || a.cooldownReady[slot] > now) return; // keep it buffered
  const skill = slotSkill(a, slot, now);
  a.buf = undefined;
  if (skill) startSkill(w, a, skill, slot, it, now, ev);
}

function slotSkill(a: Actor, slot: CombatButton, now: number): SkillDef | undefined {
  if (slot === 'attack' && a.comboNext !== undefined && now <= a.comboExpire) {
    return SKILLS[a.comboNext];
  }
  const id = a.stats.kit[slot];
  return id === undefined ? undefined : SKILLS[id];
}

function startSkill(
  w: CombatWorld,
  a: Actor,
  skill: SkillDef,
  slot: CombatButton,
  it: Intent,
  now: number,
  ev: CombatEvent[],
): void {
  // Direction.
  let dx = 0;
  let dz = 0;
  if (skill.direction === 'move') {
    if (it.moveX * it.moveX + it.moveZ * it.moveZ > MOVE_DEADZONE2) {
      dx = it.moveX;
      dz = it.moveZ;
    } else if (a.bufMoveX * a.bufMoveX + a.bufMoveZ * a.bufMoveZ > MOVE_DEADZONE2) {
      dx = a.bufMoveX;
      dz = a.bufMoveZ;
    }
  } else if (it.aimX !== 0 || it.aimZ !== 0) {
    dx = it.aimX;
    dz = it.aimZ;
  } else if (a.bufAimX !== 0 || a.bufAimZ !== 0) {
    dx = a.bufAimX;
    dz = a.bufAimZ;
  } else {
    const t = autoTarget(w, a);
    if (t) {
      dx = t.m.x - a.m.x;
      dz = t.m.z - a.m.z;
    }
  }
  const len = Math.sqrt(dx * dx + dz * dz);
  if (len > 0) {
    dx /= len;
    dz /= len;
  } else {
    dx = Math.sin(a.m.facing);
    dz = Math.cos(a.m.facing);
  }

  a.skill = skill;
  setAction(a, skill.action, now);
  a.dirX = dx;
  a.dirZ = dz;
  a.castFacing = Math.atan2(dx, dz);
  a.moved = 0;
  a.hitSets = skill.hitboxes.map(() => new Set<EntityId>());
  if (skill.cooldown > 0) a.cooldownReady[slot] = now + skill.cooldown;
  if (slot === 'attack') {
    a.comboNext = skill.next;
    a.comboExpire = now + skill.total + (skill.comboWindow ?? 0);
  } else {
    a.comboNext = undefined;
  }

  ev.push({
    type: 'skillStart',
    tick: now,
    caster: a.id,
    skillId: skill.id,
    x: a.m.x,
    z: a.m.z,
    facing: a.castFacing,
  });
  if (skill.telegraph) {
    const shape = toGroundShape(placeShape(skill.telegraph, a.m.x, a.m.z, dx, dz));
    const total = skill.activeFrom / TICK_RATE;
    a.telegraph = { shape, remaining: total, total };
    ev.push({ type: 'telegraph', tick: now, caster: a.id, shape, duration: total });
  } else {
    a.telegraph = undefined;
  }
}

/** Nearest living opponent within the auto-aim range and forward cone (ties: spawn order). */
function autoTarget(w: CombatWorld, a: Actor): Actor | undefined {
  const fx = Math.sin(a.m.facing);
  const fz = Math.cos(a.m.facing);
  const cos = COMBAT.autoAimCos;
  let best: Actor | undefined;
  let bestD2 = COMBAT.autoAimRange * COMBAT.autoAimRange;
  for (const t of w.actors.values()) {
    if (t.team === a.team || t.action === 'dead') continue;
    const dx = t.m.x - a.m.x;
    const dz = t.m.z - a.m.z;
    const d2 = dx * dx + dz * dz;
    if (d2 > bestD2 || (best !== undefined && d2 === bestD2)) continue;
    if (d2 > 0 && dx * fx + dz * fz < cos * Math.sqrt(d2)) continue;
    best = t;
    bestD2 = d2;
  }
  return best;
}

function rootMotion(a: Actor, now: number): void {
  const skill = a.skill!;
  const st = now - a.actionStart;
  let d = 0;
  for (const seg of skill.motion) {
    if (st >= seg.from && st < seg.to) d += seg.distance / (seg.to - seg.from);
  }
  const cap = COMBAT.maxRootSpeed / TICK_RATE;
  if (d > cap) d = cap;
  const m = a.m;
  a.moved = d;
  a.m = {
    x: m.x + a.dirX * d,
    z: m.z + a.dirZ * d,
    altitude: m.altitude,
    facing: a.castFacing,
    mode: m.mode,
    vx: a.dirX * d * TICK_RATE,
    vz: a.dirZ * d * TICK_RATE,
    vy: m.vy,
    modeTime: m.modeTime + DT,
  };
}

/** Hitstun / stun / knockdown / dead: no control; altitude bookkeeping + knockback slide. */
function moveStaggered(a: Actor, now: number): void {
  const m = stepMovement(a.m, ZERO_MOVE, DT);
  let kx = 0;
  let kz = 0;
  const k = now - a.kbStart;
  if (a.kbDist > 0 && k >= 0) {
    if (k < KB_TICKS) {
      const d = (a.kbDist * (KB_TICKS - k)) / KB_SUM;
      kx = a.kbX * d;
      kz = a.kbZ * d;
    } else {
      a.kbDist = 0;
    }
  }
  a.moved = 0;
  a.m = { ...m, x: a.m.x + kx, z: a.m.z + kz, vx: kx * TICK_RATE, vz: kz * TICK_RATE };
}

function freeMove(a: Actor, it: Intent, now: number): void {
  a.m = stepMovement(a.m, it, DT);
  a.moved = 0;
  const t = COMBAT.moveThreshold;
  const next = a.m.vx * a.m.vx + a.m.vz * a.m.vz > t * t ? 'move' : 'idle';
  if (a.action !== next) setAction(a, next, now);
}

// =============================================================================================
// Phase 2: hits
// =============================================================================================

function isInvulnerable(a: Actor, now: number): boolean {
  const f = a.skill?.iframes;
  if (!f) return false;
  const st = now - a.actionStart;
  return st >= f[0] && st < f[1];
}

function resolveHits(w: CombatWorld, a: Actor, now: number, ev: CombatEvent[]): void {
  const skill = a.skill!;
  const st = now - a.actionStart;
  if (st < skill.activeFrom || st >= skill.activeTo) return;
  for (let i = 0; i < skill.hitboxes.length; i++) {
    const hb = skill.hitboxes[i]!;
    if (st < hb.from || st >= hb.to) continue;
    const shape = placeShape(hb.shape, a.m.x, a.m.z, a.dirX, a.dirZ, a.moved);
    const done = a.hitSets[i]!;
    for (const t of w.actors.values()) {
      if (t.team === a.team || t.action === 'dead' || done.has(t.id)) continue;
      if (t.m.altitude > COMBAT.hitMaxAltitude) continue;
      if (!circleHitsShape(shape, t.m.x, t.m.z, t.stats.radius)) continue;
      done.add(t.id); // hit or evaded: this instance is spent on this target
      if (isInvulnerable(t, now)) {
        ev.push({ type: 'evade', tick: now, target: t.id, attacker: a.id });
        continue;
      }
      applyHit(a, t, hb, shape, w.rng, now, ev);
    }
  }
}

function roll(rng: Rng): number {
  return 1 + (rngNext(rng) * 2 - 1) * COMBAT.damageVariance;
}

function applyHit(
  a: Actor,
  t: Actor,
  hb: HitboxDef,
  shape: PlacedShape,
  rng: Rng,
  now: number,
  ev: CombatEvent[],
): void {
  // Damage (always two RNG draws per hit, so the stream does not depend on crit chances).
  const variance = roll(rng);
  const crit = rngNext(rng) < a.stats.critChance;
  let raw = a.stats.attack * hb.power * variance;
  if (crit) raw *= COMBAT.critMultiplier;
  if (t.action === 'knockdown') raw *= COMBAT.knockdownDamageTaken;
  const damage = Math.max(1, Math.round(raw));

  // 雷印: thunder hits add marks; reaching max, or a detonating hit on ≥ 1 mark, bursts.
  const prevMarks = t.marks;
  const addsMarks = hb.element === 'thunder' && (hb.marks ?? 0) > 0;
  const marks = addsMarks ? Math.min(COMBAT.maxMarks, prevMarks + hb.marks!) : prevMarks;
  const burstStacks =
    (addsMarks && marks >= COMBAT.maxMarks) || (hb.detonate && marks > 0) ? marks : 0;

  const killedByHit = damage >= t.hp;
  const hpAfterHit = killedByHit ? 0 : t.hp - damage;
  let burstDamage = 0;
  if (burstStacks > 0 && !killedByHit) {
    burstDamage = Math.max(
      1,
      Math.round(a.stats.attack * COMBAT.burstPowerPerStack * burstStacks * roll(rng)),
    );
  }
  const killedByBurst = burstDamage > 0 && burstDamage >= hpAfterHit;
  const alive = !killedByHit && !killedByBurst;

  // Poise (elites).
  let broke = false;
  if (alive && t.stats.maxPoise > 0 && t.action !== 'knockdown') {
    const pd = hb.poiseDamage + (burstStacks > 0 ? COMBAT.burstPoisePerStack * burstStacks : 0);
    if (pd > 0) {
      t.poise = Math.max(0, t.poise - pd);
      t.poiseHitTick = now;
      broke = t.poise === 0;
    }
  }

  // Super armour: intact poise, lying on the ground, or a hit too light for this target.
  const armored =
    alive &&
    !broke &&
    (t.action === 'knockdown' ||
      t.stats.maxPoise > 0 ||
      WEIGHT_RANK[hb.weight] < WEIGHT_RANK[t.stats.staggerFrom]);

  // Knockback direction.
  let dirX: number;
  let dirZ: number;
  if (hb.knockbackDir === 'forward') {
    dirX = a.dirX;
    dirZ = a.dirZ;
  } else if (hb.knockbackDir === 'side') {
    const side = (t.m.x - a.m.x) * a.dirZ - (t.m.z - a.m.z) * a.dirX;
    const s = side < 0 ? -1 : 1;
    dirX = a.dirZ * s;
    dirZ = -a.dirX * s;
  } else {
    const rx = t.m.x - shape.x;
    const rz = t.m.z - shape.z;
    const rl = Math.sqrt(rx * rx + rz * rz);
    if (rl > 1e-9) {
      dirX = rx / rl;
      dirZ = rz / rl;
    } else {
      dirX = a.dirX;
      dirZ = a.dirZ;
    }
  }
  const kb = armored ? 0 : hb.knockback * t.stats.knockbackScale;

  // Impact point: the target's body edge facing the attacker.
  let ix = t.m.x;
  let iz = t.m.z;
  const ax = a.m.x - t.m.x;
  const az = a.m.z - t.m.z;
  const al = Math.sqrt(ax * ax + az * az);
  if (al > 1e-9) {
    const k = Math.min(t.stats.radius, al) / al;
    ix += ax * k;
    iz += az * k;
  }

  t.hp = hpAfterHit;
  ev.push({
    type: 'hit',
    tick: now,
    attacker: a.id,
    target: t.id,
    skillId: a.skill!.id,
    damage,
    crit,
    element: hb.element,
    weight: burstStacks > 0 && !killedByHit ? 'burst' : hb.weight,
    x: ix,
    z: iz,
    dirX,
    dirZ,
    knockback: kb,
  });
  if (kb > 0) {
    t.kbX = dirX;
    t.kbZ = dirZ;
    t.kbDist = kb;
    t.kbStart = now + 1;
  }
  if (killedByHit) {
    kill(t, now, ev);
    return;
  }

  if (marks !== prevMarks) {
    t.marks = marks;
    ev.push({ type: 'thunderMark', tick: now, target: t.id, stacks: marks });
  }
  if (addsMarks) t.markExpire = now + COMBAT.markDurationTicks;
  if (burstStacks > 0) {
    t.marks = 0;
    t.hp = killedByBurst ? 0 : t.hp - burstDamage;
    ev.push({
      type: 'thunderBurst',
      tick: now,
      target: t.id,
      attacker: a.id,
      damage: burstDamage,
      x: t.m.x,
      z: t.m.z,
    });
    ev.push({ type: 'thunderMark', tick: now, target: t.id, stacks: 0 });
    if (killedByBurst) {
      kill(t, now, ev);
      return;
    }
  }

  if (broke) {
    ev.push({ type: 'poiseBreak', tick: now, target: t.id });
    setCc(t, 'knockdown', t.stats.knockdownTicks, now);
  }
  if (burstStacks > 0) {
    let ticks = COMBAT.burstStunBaseTicks + COMBAT.burstStunPerStackTicks * burstStacks;
    if (t.stats.maxPoise > 0) ticks = Math.round(ticks * COMBAT.eliteStunScale);
    if (setCc(t, 'stunned', ticks, now)) {
      ev.push({ type: 'stun', tick: now, target: t.id, duration: ticks / TICK_RATE });
    }
  } else if (!armored) {
    setCc(t, 'hitstun', COMBAT.hitstunTicks[hb.weight], now);
  }
}

/**
 * Apply crowd control for `ticks` ticks after this one (free again on now + 1 + ticks).
 * Priority knockdown > stunned > hitstun: a weaker CC never overrides a stronger one.
 * Returns whether it was applied or extended.
 */
function setCc(
  t: Actor,
  kind: 'hitstun' | 'stunned' | 'knockdown',
  ticks: number,
  now: number,
): boolean {
  if (t.action === 'dead') return false;
  const p = CC_PRIORITY[kind]!;
  const cur = CC_PRIORITY[t.action] ?? 0;
  const end = now + 1 + ticks;
  if (cur > p) return false;
  if (cur === p) {
    if (kind === 'hitstun') {
      t.actionStart = now; // replay the flinch
      t.ccEnd = Math.max(t.ccEnd, end);
      return true;
    }
    if (end <= t.ccEnd) return false;
    t.ccEnd = end;
    return true;
  }
  // Interrupt whatever it was doing.
  t.skill = undefined;
  t.telegraph = undefined;
  t.comboNext = undefined;
  setAction(t, kind, now);
  t.ccEnd = end;
  return true;
}

function kill(t: Actor, now: number, ev: CombatEvent[]): void {
  t.hp = 0;
  t.marks = 0;
  t.skill = undefined;
  t.telegraph = undefined;
  t.buf = undefined;
  t.comboNext = undefined;
  setAction(t, 'dead', now);
  t.removeAt = t.team === 'enemy' ? now + COMBAT.corpseTicks : -1;
  ev.push({ type: 'death', tick: now, target: t.id, kind: t.kind, x: t.m.x, z: t.m.z });
}

// =============================================================================================
// Phase 3: views
// =============================================================================================

function syncView(a: Actor, now: number): void {
  const v = a.view;
  v.movement = a.m;
  v.hp = a.hp;
  v.action = a.action;
  v.actionTime = (now - a.actionStart) / TICK_RATE;
  const sk = a.skill;
  if (sk) {
    const st = now - a.actionStart;
    v.skillId = sk.id;
    v.skillPhase = skillPhaseAt(sk, st);
    if (a.telegraph && st < sk.activeFrom) {
      a.telegraph.remaining = (sk.activeFrom - st) / TICK_RATE;
      v.telegraph = a.telegraph;
    } else {
      v.telegraph = undefined;
    }
  } else {
    v.skillId = undefined;
    v.skillPhase = undefined;
    v.telegraph = undefined;
  }
  v.thunderMarks = a.marks;
  if (a.stats.maxPoise > 0) v.poise = a.poise;
  v.invulnerable = isInvulnerable(a, now);
  const cd = v.cooldowns;
  if (cd) {
    // Seconds until a press arriving on the next step would be accepted (0 = ready).
    for (const b of BUTTONS) cd[b] = Math.max(0, a.cooldownReady[b] - now - 1) / TICK_RATE;
  }
}
