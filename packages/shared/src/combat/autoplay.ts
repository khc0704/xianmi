// Auto-battle (挂機) controller. Behaviour and tuning: docs/tech/combat-sim.md「自動戰鬥」.
import { MOVEMENT } from '../movement';
import { SWORD_THUNDER_AUTOPLAY, type AutoplayCondition, type AutoplayKit } from './autoplay-kit';
import {
  motionOf,
  predictHits,
  trajectoryClears,
  travelledAt,
  type HitTally,
  type Hittable,
  type Threat,
  type Trajectory,
} from './autoplay-predict';
import { circleHitsShape, fromGroundShape } from './geometry';
import { isHostile, pvpModeOf } from './hostility';
import { SKILLS, type SkillDef } from './skills';
import { COMBAT, ENTITY_STATS, WEIGHT_RANK, type EntityStats } from './stats';
import type {
  CombatButton,
  CombatEntityView,
  CombatInput,
  CombatWorldOptions,
  EntityId,
  SkillId,
} from './types';

/** What a client can see; a `CombatWorld` satisfies it. */
export interface AutoplayWorld {
  readonly tick: number;
  readonly entities: ReadonlyMap<EntityId, CombatEntityView>;
  readonly options: CombatWorldOptions;
}

export interface AutoplayOptions {
  readonly anchor: { readonly x: number; readonly z: number };
  readonly leashRadius: number;
  readonly kit?: AutoplayKit;
  /** 0 = cautious, 1 = reckless. */
  readonly aggressiveness?: number;
  /** Fractions of max HP. */
  readonly retreatBelowHp?: number;
  readonly resumeAboveHp?: number;
}

export interface Autoplay {
  decide(world: AutoplayWorld, playerId: EntityId): CombatInput;
}

const TICK_RATE = COMBAT.tickRate;
const WALK_PER_TICK = MOVEMENT.groundSpeed / TICK_RATE;

const TUNING = {
  threatWindowTicks: 6,
  threatMargin: 0.2,
  geometricMargin: 0.25,
  leashMargin: 0.3,
  standMargin: 1.6,
  scanRadius: 30,
  targetStickiness: 2,
  crowdRadius: 4,
  anchorArrive: 1,
  holdDistance: 0.25,
  kiteRadius: 8,
  kiteLookahead: 2.5,
  walkableMargin: 0.6,
  walkableCheckDistance: 2,
  approachProbe: 0.6,
  imminentTicks: 30,
  giveUpEscapeTicks: 30,
  stayNearTargetWeight: 0.25,
} as const;

const DIRECTIONS: readonly (readonly [number, number])[] = Array.from({ length: 16 }, (_, k) => {
  const angle = (k * Math.PI) / 8;
  return [Math.sin(angle), Math.cos(angle)] as const;
});

interface Config {
  readonly anchorX: number;
  readonly anchorZ: number;
  readonly leashRadius: number;
  readonly standRadius: number;
  readonly kit: AutoplayKit;
  readonly minDodgeDamageFraction: number;
  readonly eliteBias: number;
  readonly eliteSafeHp: number;
  readonly retreatBelowHp: number;
  readonly resumeAboveHp: number;
}

interface PendingEscape {
  readonly slot: CombatButton;
  readonly skillId: SkillId;
  readonly dirX: number;
  readonly dirZ: number;
  readonly aimed: boolean;
  readonly giveUpTick: number;
}

interface Memory {
  playerId: EntityId | undefined;
  targetId: EntityId | undefined;
  comboSkillId: SkillId | undefined;
  comboStartTick: number;
  retreating: boolean;
  escape: PendingEscape | undefined;
}

interface Foe extends Hittable {
  readonly view: CombatEntityView;
}

interface Sense {
  readonly me: CombatEntityView;
  readonly stats: EntityStats;
  readonly x: number;
  readonly z: number;
  readonly radius: number;
  readonly foes: Foe[];
  readonly threats: Threat[];
  readonly walkable: CombatWorldOptions['walkable'];
}

type EscapePlan =
  | { readonly kind: 'press'; readonly escape: Omit<PendingEscape, 'giveUpTick'> }
  | { readonly kind: 'wait'; readonly deadline: number }
  | { readonly kind: 'none' };

interface DirectionChoice {
  dirX: number;
  dirZ: number;
  safe: boolean;
}

const scratchThreats: Threat[] = [];
const tally: HitTally = { hits: 0, markedHits: 0, maxEliteMarks: -1, hitsTarget: false };

export function createAutoplay(options: AutoplayOptions): Autoplay {
  const cfg = resolveConfig(options);
  const mem: Memory = {
    playerId: undefined,
    targetId: undefined,
    comboSkillId: undefined,
    comboStartTick: 0,
    retreating: false,
    escape: undefined,
  };
  return {
    decide(world, playerId) {
      if (mem.playerId !== playerId) {
        mem.playerId = playerId;
        mem.targetId = undefined;
        mem.comboSkillId = undefined;
        mem.retreating = false;
        mem.escape = undefined;
      }
      return decide(world, playerId, cfg, mem);
    },
  };
}

function resolveConfig(o: AutoplayOptions): Config {
  const { x, z } = o.anchor;
  if (!Number.isFinite(x) || !Number.isFinite(z)) {
    throw new RangeError('autoplay anchor must be finite');
  }
  if (!Number.isFinite(o.leashRadius) || !(o.leashRadius > 0)) {
    throw new RangeError('autoplay leashRadius must be positive');
  }
  const a = clamp01(o.aggressiveness ?? 0.5);
  const retreatBelowHp = clamp01(o.retreatBelowHp ?? 0.45 - 0.3 * a);
  return {
    anchorX: x,
    anchorZ: z,
    leashRadius: o.leashRadius,
    standRadius: Math.max(0, o.leashRadius - TUNING.standMargin),
    kit: o.kit ?? SWORD_THUNDER_AUTOPLAY,
    minDodgeDamageFraction: 0.15 * a,
    eliteBias: 2 + 4 * a,
    eliteSafeHp: 0.7 - 0.4 * a,
    retreatBelowHp,
    resumeAboveHp: Math.max(retreatBelowHp, clamp01(o.resumeAboveHp ?? retreatBelowHp + 0.3)),
  };
}

function decide(world: AutoplayWorld, playerId: EntityId, cfg: Config, mem: Memory): CombatInput {
  const me = world.entities.get(playerId);
  if (!me || me.action === 'dead') {
    mem.escape = undefined;
    mem.comboSkillId = undefined;
    mem.targetId = undefined;
    return makeInput(0, 0, 0, 0);
  }
  const mode = me.movement.mode;
  if (mode === 'flight' || mode === 'takeoff') return makeInput(0, 0, 0, 0, undefined, true);
  if (mode !== 'ground') return makeInput(0, 0, 0, 0);

  const now = world.tick;
  const stats = ENTITY_STATS[me.kind];
  trackCombo(me, mem, now, stats, cfg.kit);
  updateRetreat(me, mem, cfg);
  const sense = perceive(world, me, stats);
  const lag = ticksUntilActionable(me);
  const minDodgeDamage = mem.retreating ? 0 : cfg.minDodgeDamageFraction * me.maxHp;
  const urgent = urgentThreat(sense.threats, minDodgeDamage);

  if (mem.escape) {
    const e = mem.escape;
    if (me.skillId === e.skillId || now > e.giveUpTick || !urgent) mem.escape = undefined;
    else return escapeInput(e);
  }

  const target = selectTarget(sense, cfg, mem);
  let deadline = Infinity;
  if (urgent && !(me.action === 'dodge' && lag !== 0)) {
    const plan = planEscape(sense, cfg, urgent, lag ?? 0, target);
    if (plan.kind === 'press') {
      mem.escape = { ...plan.escape, giveUpTick: now + TUNING.giveUpEscapeTicks };
      return escapeInput(mem.escape);
    }
    if (plan.kind === 'none') return walkOut(sense, cfg, urgent, lag ?? 0);
    deadline = plan.deadline;
  }

  if (mem.retreating) return kite(sense, cfg, minDodgeDamage);
  if (lag !== 0) return makeInput(0, 0, 0, 0);
  if (!target) return returnToAnchor(sense, cfg);

  const facing = me.movement.facing;
  const [dirX, dirZ] = unitOr(
    target.x - sense.x,
    target.z - sense.z,
    Math.sin(facing),
    Math.cos(facing),
  );
  for (const rule of cfg.kit.skills) {
    const skill = kitSkill(stats, rule.slot);
    if (!skill || cooldownTicks(me, rule.slot) > 0 || skill.cancelFromTick > deadline) continue;
    if (!endpointAllowed(sense, cfg, dirX, dirZ, motionOf(skill).total)) continue;
    predictHits(skill, sense.x, sense.z, dirX, dirZ, sense.foes, target, tally);
    if (rule.when.some((c) => conditionHolds(c, tally, target))) {
      return makeInput(0, 0, dirX, dirZ, rule.slot);
    }
  }

  const next = nextComboSkill(stats, cfg.kit, mem, now);
  if (next) {
    predictHits(next, sense.x, sense.z, dirX, dirZ, sense.foes, target, tally);
    if (tally.hitsTarget) {
      const allowed =
        next.cancelFromTick <= deadline &&
        endpointAllowed(sense, cfg, dirX, dirZ, motionOf(next).total);
      return allowed ? makeInput(0, 0, dirX, dirZ, cfg.kit.combo) : makeInput(0, 0, 0, 0);
    }
  }
  return approach(sense, cfg, target, minDodgeDamage);
}

function perceive(world: AutoplayWorld, me: CombatEntityView, stats: EntityStats): Sense {
  const pvp = pvpModeOf(world.options);
  const x = me.movement.x;
  const z = me.movement.z;
  const radius = stats.bodyRadius;
  const foes: Foe[] = [];
  const threats: Threat[] = [];
  const scan2 = TUNING.scanRadius * TUNING.scanRadius;
  for (const v of world.entities.values()) {
    if (v.action === 'dead' || !isHostile(pvp, me, v)) continue;
    const dx = v.movement.x - x;
    const dz = v.movement.z - z;
    const d2 = dx * dx + dz * dz;
    if (d2 > scan2) continue;
    const vs = ENTITY_STATS[v.kind];
    foes.push({
      view: v,
      x: v.movement.x,
      z: v.movement.z,
      radius: vs.bodyRadius,
      distance: Math.sqrt(d2),
      marks: v.thunderMarks,
      elite: (v.maxPoise ?? 0) > 0,
      hittable: v.movement.altitude <= COMBAT.maxHittableAltitude,
    });
    const threat = readThreat(v, vs, x, z, radius + TUNING.threatMargin, stats);
    if (threat) threats.push(threat);
  }
  threats.sort((a, b) => a.firstHit - b.firstHit);
  return { me, stats, x, z, radius, foes, threats, walkable: world.options.walkable };
}

function readThreat(
  v: CombatEntityView,
  vs: EntityStats,
  x: number,
  z: number,
  reach: number,
  myStats: EntityStats,
): Threat | undefined {
  const telegraph = v.telegraph;
  const skill = v.skillId === undefined ? undefined : SKILLS[v.skillId];
  if (!telegraph || !skill || skill.hitboxes.length === 0) return undefined;
  let endTick = 0;
  let power = 0;
  let rank = 0;
  for (const hb of skill.hitboxes) {
    endTick = Math.max(endTick, hb.toTick);
    power += hb.power;
    rank = Math.max(rank, WEIGHT_RANK[hb.weight]);
  }
  const firstHit = Math.max(1, Math.round(telegraph.remaining * TICK_RATE));
  const shape = fromGroundShape(telegraph.shape);
  let awayX: number;
  let awayZ: number;
  if (shape.kind === 'rect') {
    const side = (x - shape.x) * shape.dirZ - (z - shape.z) * shape.dirX;
    awayX = side >= 0 ? shape.dirZ : -shape.dirZ;
    awayZ = side >= 0 ? -shape.dirX : shape.dirX;
  } else {
    const facing = v.movement.facing;
    const [cx, cz] = unitOr(x - v.movement.x, z - v.movement.z, Math.sin(facing), Math.cos(facing));
    [awayX, awayZ] = unitOr(x - shape.x, z - shape.z, cx, cz);
  }
  return {
    shape,
    firstHit,
    lastHit: firstHit + endTick - 1 - skill.activeFromTick,
    damage: vs.attack * power,
    staggers: rank >= WEIGHT_RANK[myStats.staggeredFromWeight],
    coversMe: circleHitsShape(shape, x, z, reach),
    awayX,
    awayZ,
    boundRadius:
      shape.kind === 'rect'
        ? length((shape.front - shape.back) / 2, shape.width / 2)
        : shape.radius,
  };
}

function urgentThreat(threats: readonly Threat[], minDamage: number): Threat | undefined {
  for (const t of threats) {
    if (!t.coversMe) continue;
    if (t.staggers) return t;
    let damage = 0;
    for (const u of threats) {
      if (u.coversMe && Math.abs(u.firstHit - t.firstHit) <= TUNING.threatWindowTicks) {
        damage += u.damage;
      }
    }
    if (damage >= minDamage) return t;
  }
  return undefined;
}

function planEscape(
  sense: Sense,
  cfg: Config,
  urgent: Threat,
  lag: number,
  target: Foe | undefined,
): EscapePlan {
  for (const slot of cfg.kit.escapes) {
    const skill = kitSkill(sense.stats, slot);
    const iframes = skill?.iframeTicks;
    if (!skill || !iframes) continue;
    const latest = urgent.firstHit - 1 - iframes[0];
    const earliest = urgent.lastHit - iframes[1];
    const start = Math.max(lag, cooldownTicks(sense.me, slot));
    if (earliest > latest || start > latest) continue;
    const ideal = earliest + Math.floor((latest - earliest) / 2);
    if (start < ideal) return { kind: 'wait', deadline: ideal };
    const choice = bestDirection(sense, cfg, urgent, escapeTrajectory(sense, skill, start), target);
    if (choice.safe) return { kind: 'press', escape: pendingEscape(slot, skill, choice) };
  }
  for (const slot of cfg.kit.escapes) {
    const skill = kitSkill(sense.stats, slot);
    if (!skill) continue;
    const start = Math.max(lag, cooldownTicks(sense.me, slot));
    if (start >= urgent.firstHit) continue;
    const choice = bestDirection(sense, cfg, urgent, escapeTrajectory(sense, skill, start), target);
    if (choice.safe) return { kind: 'press', escape: pendingEscape(slot, skill, choice) };
  }
  return { kind: 'none' };
}

function escapeTrajectory(sense: Sense, skill: SkillDef, delay: number): Trajectory {
  const [startX, startZ] = positionAfterCurrentSkill(sense, delay);
  const motion = motionOf(skill);
  return {
    delay,
    startX,
    startZ,
    motion,
    iframes: skill.iframeTicks,
    walkPerTick: 0,
    reach: motion.total,
  };
}

function positionAfterCurrentSkill(sense: Sense, delay: number): [number, number] {
  const me = sense.me;
  const current = me.skillId === undefined ? undefined : SKILLS[me.skillId];
  if (!current || delay <= 0) return [sense.x, sense.z];
  const motion = motionOf(current);
  const st = Math.round(me.actionTime * TICK_RATE);
  const d = travelledAt(motion, st + delay) - travelledAt(motion, st);
  const facing = me.movement.facing;
  return [sense.x + Math.sin(facing) * d, sense.z + Math.cos(facing) * d];
}

function pendingEscape(
  slot: CombatButton,
  skill: SkillDef,
  choice: DirectionChoice,
): Omit<PendingEscape, 'giveUpTick'> {
  return {
    slot,
    skillId: skill.id,
    dirX: choice.dirX,
    dirZ: choice.dirZ,
    aimed: skill.aimSource === 'aim',
  };
}

function walkOut(sense: Sense, cfg: Config, urgent: Threat, delay: number): CombatInput {
  const [startX, startZ] = positionAfterCurrentSkill(sense, delay);
  const traj: Trajectory = {
    delay,
    startX,
    startZ,
    motion: undefined,
    iframes: undefined,
    walkPerTick: WALK_PER_TICK,
    reach: WALK_PER_TICK * urgent.lastHit,
  };
  const best = bestDirection(sense, cfg, urgent, traj, undefined);
  return makeInput(best.dirX, best.dirZ, 0, 0);
}

function bestDirection(
  sense: Sense,
  cfg: Config,
  urgent: Threat,
  traj: Trajectory,
  target: Foe | undefined,
): DirectionChoice {
  const best: DirectionChoice = { dirX: urgent.awayX, dirZ: urgent.awayZ, safe: false };
  let bestScore = Infinity;
  const r = sense.radius + TUNING.threatMargin + TUNING.geometricMargin;
  const horizon = urgent.lastHit + TUNING.threatWindowTicks;
  const relevant = scratchThreats;
  relevant.length = 0;
  for (const t of sense.threats) {
    if (t.firstHit > horizon) break;
    const reach = traj.reach + r + t.boundRadius;
    const bx = t.shape.x - traj.startX;
    const bz = t.shape.z - traj.startZ;
    if (bx * bx + bz * bz <= reach * reach) relevant.push(t);
  }
  for (const [dx, dz] of DIRECTIONS) {
    const ex = traj.startX + dx * traj.reach;
    const ez = traj.startZ + dz * traj.reach;
    const inLeash = insideLeash(cfg, ex, ez);
    const onGround = onWalkable(sense, ex, ez);
    let safe = true;
    let clean = true;
    for (const t of relevant) {
      if (!trajectoryClears(t, traj, dx, dz, r, true)) {
        safe = false;
        break;
      }
      if (clean && !trajectoryClears(t, traj, dx, dz, r, false)) clean = false;
    }
    let score = 0;
    if (!inLeash) score += 1000;
    if (!onGround) score += 150;
    if (!safe) score += 100;
    else if (!clean) score += 20;
    score -= dx * urgent.awayX + dz * urgent.awayZ;
    if (target) {
      score += TUNING.stayNearTargetWeight * length(target.x - ex, target.z - ez);
    }
    if (score < bestScore) {
      bestScore = score;
      best.dirX = dx;
      best.dirZ = dz;
      best.safe = safe && inLeash && onGround;
    }
  }
  return best;
}

function selectTarget(sense: Sense, cfg: Config, mem: Memory): Foe | undefined {
  const me = sense.me;
  let crowd = 0;
  for (const f of sense.foes) if (!f.elite && f.distance <= TUNING.crowdRadius) crowd++;
  const preferElites = me.hp >= cfg.eliteSafeHp * me.maxHp && crowd <= 1;
  const head = kitSkill(sense.stats, cfg.kit.combo);
  const engage = cfg.standRadius + (head ? motionOf(head).reach : 0) - TUNING.threatMargin;
  let best: Foe | undefined;
  let bestScore = Infinity;
  for (const f of sense.foes) {
    if (!f.hittable) continue;
    const ax = f.x - cfg.anchorX;
    const az = f.z - cfg.anchorZ;
    const reach = engage + f.radius;
    if (ax * ax + az * az > reach * reach) continue;
    let score = f.distance;
    if (f.view.id === mem.targetId) score -= TUNING.targetStickiness;
    if (f.elite && preferElites) score -= cfg.eliteBias;
    if (score < bestScore) {
      best = f;
      bestScore = score;
    }
  }
  mem.targetId = best?.view.id;
  return best;
}

function conditionHolds(c: AutoplayCondition, t: HitTally, target: Foe): boolean {
  return (
    (c.minHits === undefined || t.hits >= c.minHits) &&
    (c.minMarkedHits === undefined || t.markedHits >= c.minMarkedHits) &&
    (c.minEliteMarks === undefined || t.maxEliteMarks >= c.minEliteMarks) &&
    (c.hitsTarget !== true || t.hitsTarget) &&
    (c.eliteTarget !== true || target.elite) &&
    (c.minTargetDistance === undefined || target.distance >= c.minTargetDistance)
  );
}

function approach(sense: Sense, cfg: Config, target: Foe, minDodgeDamage: number): CombatInput {
  let gx = target.x;
  let gz = target.z;
  const ax = gx - cfg.anchorX;
  const az = gz - cfg.anchorZ;
  const fromAnchor = length(ax, az);
  if (fromAnchor > cfg.standRadius) {
    gx = cfg.anchorX + (ax / fromAnchor) * cfg.standRadius;
    gz = cfg.anchorZ + (az / fromAnchor) * cfg.standRadius;
  }
  const dx = gx - sense.x;
  const dz = gz - sense.z;
  const d = length(dx, dz);
  if (d < TUNING.holdDistance) return makeInput(0, 0, 0, 0);
  const ux = dx / d;
  const uz = dz / d;
  if (entersThreat(sense, ux, uz, minDodgeDamage)) return makeInput(0, 0, 0, 0);
  return makeInput(ux, uz, 0, 0);
}

function entersThreat(sense: Sense, ux: number, uz: number, minDamage: number): boolean {
  const px = sense.x + ux * TUNING.approachProbe;
  const pz = sense.z + uz * TUNING.approachProbe;
  const r = sense.radius + TUNING.threatMargin;
  for (const t of sense.threats) {
    if (t.firstHit > TUNING.imminentTicks) break;
    if (t.coversMe || (!t.staggers && t.damage < minDamage)) continue;
    if (circleHitsShape(t.shape, px, pz, r)) return true;
  }
  return false;
}

function kite(sense: Sense, cfg: Config, minDodgeDamage: number): CombatInput {
  let nearest = Infinity;
  for (const f of sense.foes) nearest = Math.min(nearest, f.distance - f.radius);
  if (nearest > TUNING.kiteRadius) return returnToAnchor(sense, cfg);
  const probe = TUNING.kiteRadius + TUNING.kiteLookahead;
  let bestX = 0;
  let bestZ = 0;
  let bestScore = Infinity;
  for (const [dx, dz] of DIRECTIONS) {
    const ex = sense.x + dx * TUNING.kiteLookahead;
    const ez = sense.z + dz * TUNING.kiteLookahead;
    let clearance: number = TUNING.kiteRadius;
    for (const f of sense.foes) {
      if (f.distance > probe + f.radius) continue;
      clearance = Math.min(clearance, length(f.x - ex, f.z - ez) - f.radius);
    }
    let score = -clearance;
    if (!insideStandArea(cfg, ex, ez)) score += 100;
    if (!onWalkable(sense, ex, ez)) score += 50;
    if (insideThreat(sense, ex, ez, minDodgeDamage)) score += 10;
    if (score < bestScore) {
      bestScore = score;
      bestX = dx;
      bestZ = dz;
    }
  }
  return makeInput(bestX, bestZ, 0, 0);
}

function insideThreat(sense: Sense, x: number, z: number, minDamage: number): boolean {
  for (const t of sense.threats) {
    if (!t.staggers && t.damage < minDamage) continue;
    if (circleHitsShape(t.shape, x, z, sense.radius)) return true;
  }
  return false;
}

function returnToAnchor(sense: Sense, cfg: Config): CombatInput {
  const dx = cfg.anchorX - sense.x;
  const dz = cfg.anchorZ - sense.z;
  const d = length(dx, dz);
  if (d <= TUNING.anchorArrive) return makeInput(0, 0, 0, 0);
  return makeInput(dx / d, dz / d, 0, 0);
}

function endpointAllowed(
  sense: Sense,
  cfg: Config,
  dirX: number,
  dirZ: number,
  distance: number,
): boolean {
  if (distance === 0) return true;
  const ex = sense.x + dirX * distance;
  const ez = sense.z + dirZ * distance;
  if (!insideLeash(cfg, ex, ez)) return false;
  return distance <= TUNING.walkableCheckDistance || onWalkable(sense, ex, ez);
}

function insideLeash(cfg: Config, x: number, z: number): boolean {
  return withinRadius(cfg, x, z, cfg.leashRadius - TUNING.leashMargin);
}

function insideStandArea(cfg: Config, x: number, z: number): boolean {
  return withinRadius(cfg, x, z, cfg.standRadius);
}

function withinRadius(cfg: Config, x: number, z: number, radius: number): boolean {
  const dx = x - cfg.anchorX;
  const dz = z - cfg.anchorZ;
  return dx * dx + dz * dz <= radius * radius;
}

function onWalkable(sense: Sense, x: number, z: number): boolean {
  return !sense.walkable || sense.walkable.distanceToEdge(x, z) >= TUNING.walkableMargin;
}

function trackCombo(
  me: CombatEntityView,
  mem: Memory,
  now: number,
  stats: EntityStats,
  kit: AutoplayKit,
): void {
  if (me.action === 'cast' && me.skillId !== undefined) {
    if (inCombo(stats, kit, me.skillId)) {
      mem.comboSkillId = me.skillId;
      mem.comboStartTick = now - 1 - Math.round(me.actionTime * TICK_RATE);
    } else {
      mem.comboSkillId = undefined;
    }
  } else if (me.action !== 'idle' && me.action !== 'move') {
    mem.comboSkillId = undefined;
  }
}

function inCombo(stats: EntityStats, kit: AutoplayKit, id: SkillId): boolean {
  let skill = kitSkill(stats, kit.combo);
  for (let i = 0; skill && i < 16; i++) {
    if (skill.id === id) return true;
    skill = skill.comboNext === undefined ? undefined : SKILLS[skill.comboNext];
  }
  return false;
}

function nextComboSkill(
  stats: EntityStats,
  kit: AutoplayKit,
  mem: Memory,
  now: number,
): SkillDef | undefined {
  const current = mem.comboSkillId === undefined ? undefined : SKILLS[mem.comboSkillId];
  if (current?.comboNext !== undefined) {
    const expires = mem.comboStartTick + current.durationTicks + (current.comboWindowTicks ?? 0);
    if (now <= expires) return SKILLS[current.comboNext];
  }
  return kitSkill(stats, kit.combo);
}

function updateRetreat(me: CombatEntityView, mem: Memory, cfg: Config): void {
  const hp = me.hp / me.maxHp;
  if (mem.retreating) {
    if (hp >= cfg.resumeAboveHp) mem.retreating = false;
  } else if (hp < cfg.retreatBelowHp) {
    mem.retreating = true;
  }
}

function ticksUntilActionable(me: CombatEntityView): number | undefined {
  if (me.action === 'idle' || me.action === 'move') return 0;
  if (me.action !== 'cast' && me.action !== 'dodge') return undefined;
  const skill = me.skillId === undefined ? undefined : SKILLS[me.skillId];
  if (!skill) return 0;
  const next = Math.round(me.actionTime * TICK_RATE) + 1;
  if (next >= skill.durationTicks || next >= skill.cancelFromTick) return 0;
  return skill.cancelFromTick - next;
}

function kitSkill(stats: EntityStats, slot: CombatButton): SkillDef | undefined {
  const id = stats.kit[slot];
  return id === undefined ? undefined : SKILLS[id];
}

function cooldownTicks(me: CombatEntityView, slot: CombatButton): number {
  return Math.round((me.cooldowns?.[slot] ?? 0) * TICK_RATE);
}

function escapeInput(e: PendingEscape): CombatInput {
  return e.aimed
    ? makeInput(0, 0, e.dirX, e.dirZ, e.slot)
    : makeInput(e.dirX, e.dirZ, 0, 0, e.slot);
}

function makeInput(
  moveX: number,
  moveZ: number,
  aimX: number,
  aimZ: number,
  press?: CombatButton,
  toggleFlight = false,
): CombatInput {
  return {
    move: { moveX, moveZ, toggleFlight },
    aimX,
    aimZ,
    pressed: press === undefined ? {} : { [press]: true },
  };
}

function unitOr(x: number, z: number, fallbackX: number, fallbackZ: number): [number, number] {
  const len = length(x, z);
  return len > 1e-9 ? [x / len, z / len] : [fallbackX, fallbackZ];
}

function length(x: number, z: number): number {
  return Math.sqrt(x * x + z * z);
}

function clamp01(v: number): number {
  return v >= 0 ? (v <= 1 ? v : 1) : 0;
}
