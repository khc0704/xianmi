import {
  getEntities,
  getEntity,
  removeEntity,
  type CombatButton,
  type CombatEntityView,
  type CombatEvent,
  type CombatWorld,
  type EntityId,
  type HitWeight,
  type MovementState,
} from '@xianmi/shared';
import type { InputFrame } from '../input/input';
import type { FollowCamera } from './camera';
import type { LinkState } from './online';
import type { OptimisticCounts } from './optimistic';

export interface GameStats {
  ticks: number;
  frames: number;
  wave: number;
  aliveEnemies: number;
  pressed: Record<CombatButton, number>;
  eventCounts: Record<string, number>;
  lastInput: InputFrame | null;
}

export interface DevAccess {
  world: CombatWorld;
  camera: FollowCamera;
  stats: GameStats;
  playerId(): EntityId;
  views(): Iterable<CombatEntityView>;
  online(): boolean;
  link(): LinkState | undefined;
  autoplay(): boolean;
  toggleAutoplay(): void;
  optimistic: OptimisticCounts;
  presentedSelf(): CombatEntityView | undefined;
  press(slot: CombatButton, count: number): void;
  inject(events: CombatEvent[]): void;
  muted(): boolean;
  screenOf(id: EntityId): { x: number; y: number } | undefined;
  project(x: number, y: number, z: number): { x: number; y: number } | undefined;
}

export type FakeKind =
  | 'light'
  | 'medium'
  | 'heavy'
  | 'crit'
  | 'thunder'
  | 'burst'
  | 'hurt'
  | 'evade'
  | 'stun'
  | 'break'
  | 'kill';

export interface XianmiDebugHook {
  readonly state: MovementState | undefined;
  readonly ticks: number;
  readonly frames: number;
  readonly lastInput: InputFrame | null;
  readonly cameraPosition: { x: number; y: number; z: number };
  readonly playerId: EntityId;
  readonly wave: number;
  readonly aliveEnemies: number;
  readonly pressed: Record<CombatButton, number>;
  readonly eventCounts: Record<string, number>;
  readonly muted: boolean;
  entities(): Array<
    Pick<CombatEntityView, 'id' | 'kind' | 'team' | 'hp' | 'maxHp' | 'action' | 'thunderMarks'> & {
      x: number;
      z: number;
    }
  >;
  shake(intensity: number, durationSec: number): void;
  press(slot: CombatButton, count?: number): void;
  fake(kind: FakeKind, target?: EntityId): EntityId | undefined;
  inject(events: CombatEvent[]): void;
  screenOf(id: EntityId): { x: number; y: number } | undefined;
  project(x: number, y: number, z: number): { x: number; y: number } | undefined;
  readonly cameraZoom: number;
  readonly online: boolean;
  readonly link: LinkState | undefined;
  readonly autoplay: boolean;
  toggleAutoplay(): void;
  readonly optimistic: OptimisticCounts;
  readonly presentedSelf:
    | (Pick<CombatEntityView, 'action' | 'skillId' | 'skillPhase' | 'actionTime'> & { x: number; z: number })
    | undefined;
  readonly cameraLookAt: { x: number; y: number; z: number };
}

type DebugWindow = { __xianmi?: XianmiDebugHook };

function nearestEnemy(
  world: CombatWorld,
  from: CombatEntityView | undefined,
): CombatEntityView | undefined {
  let best: CombatEntityView | undefined;
  let bestD = Infinity;
  for (const v of getEntities(world)) {
    if (v.team !== 'enemy' || v.action === 'dead') continue;
    const d = from ? Math.hypot(v.movement.x - from.movement.x, v.movement.z - from.movement.z) : 0;
    if (d < bestD) {
      bestD = d;
      best = v;
    }
  }
  return best;
}

function fakeEvents(
  kind: FakeKind,
  world: CombatWorld,
  player: CombatEntityView,
  target: CombatEntityView,
): CombatEvent[] {
  const tick = world.tick;
  const { x, z } = target.movement;
  const dx = x - player.movement.x;
  const dz = z - player.movement.z;
  const len = Math.hypot(dx, dz) || 1;
  const hit = (
    weight: HitWeight,
    extra: Partial<Extract<CombatEvent, { type: 'hit' }>> = {},
  ): CombatEvent => ({
    type: 'hit',
    tick,
    attacker: player.id,
    target: target.id,
    skillId: 'sword.basic1',
    damage: { light: 42, medium: 68, heavy: 120, burst: 260 }[weight],
    crit: false,
    element: 'none',
    weight,
    x,
    z,
    dirX: dx / len,
    dirZ: dz / len,
    knockback: 0,
    ...extra,
  });
  switch (kind) {
    case 'light':
    case 'medium':
    case 'heavy':
      return [hit(kind)];
    case 'crit':
      return [hit('medium', { crit: true, damage: 137 })];
    case 'thunder':
      return [
        hit('heavy', { skillId: 'thunder.heavenCall', element: 'thunder', damage: 188 }),
        {
          type: 'thunderMark',
          tick,
          target: target.id,
          stacks: Math.min(3, target.thunderMarks + 1),
        },
      ];
    case 'burst':
      return [
        { type: 'thunderBurst', tick, target: target.id, attacker: player.id, damage: 420, x, z },
      ];
    case 'hurt':
      return [
        {
          ...(hit('medium', { damage: 35 }) as Extract<CombatEvent, { type: 'hit' }>),
          attacker: target.id,
          target: player.id,
          x: player.movement.x,
          z: player.movement.z,
        },
      ];
    case 'evade':
      return [{ type: 'evade', tick, target: player.id, attacker: target.id }];
    case 'stun':
      return [{ type: 'stun', tick, target: target.id, duration: 1.5 }];
    case 'break':
      return [{ type: 'poiseBreak', tick, target: target.id }];
    case 'kill':
      removeEntity(world, target.id);
      return [{ type: 'death', tick, target: target.id, kind: target.kind, x, z }];
  }
}

export function installDevHook(access: DevAccess): () => void {
  const { world, camera, stats } = access;
  const player = () => {
    const id = access.playerId();
    for (const v of access.views()) if (v.id === id) return v;
    return undefined;
  };
  const hook: XianmiDebugHook = {
    get state() {
      const p = player();
      return p ? { ...p.movement } : undefined;
    },
    get ticks() {
      return stats.ticks;
    },
    get frames() {
      return stats.frames;
    },
    get lastInput() {
      return stats.lastInput;
    },
    get cameraPosition() {
      const p = camera.camera.position;
      return { x: p.x, y: p.y, z: p.z };
    },
    get playerId() {
      return access.playerId();
    },
    get wave() {
      return stats.wave;
    },
    get aliveEnemies() {
      return stats.aliveEnemies;
    },
    get pressed() {
      return { ...stats.pressed };
    },
    get eventCounts() {
      return { ...stats.eventCounts };
    },
    get muted() {
      return access.muted();
    },
    get online() {
      return access.online();
    },
    get link() {
      return access.link();
    },
    get autoplay() {
      return access.autoplay();
    },
    toggleAutoplay: () => access.toggleAutoplay(),
    get optimistic() {
      return { ...access.optimistic };
    },
    get presentedSelf() {
      const v = access.presentedSelf();
      return v
        ? {
            action: v.action,
            skillId: v.skillId,
            skillPhase: v.skillPhase,
            actionTime: v.actionTime,
            x: v.movement.x,
            z: v.movement.z,
          }
        : undefined;
    },
    entities: () =>
      [...access.views()].map((v) => ({
        id: v.id,
        kind: v.kind,
        team: v.team,
        hp: v.hp,
        maxHp: v.maxHp,
        action: v.action,
        thunderMarks: v.thunderMarks,
        x: v.movement.x,
        z: v.movement.z,
      })),
    shake: (i, d) => camera.shake(i, d),
    press: (slot, count = 1) => access.press(slot, count),
    fake: (kind, targetId) => {
      const p = player();
      const target = targetId ? getEntity(world, targetId) : nearestEnemy(world, p);
      if (!p || !target) return undefined;
      access.inject(fakeEvents(kind, world, p, target));
      return target.id;
    },
    inject: (events) => access.inject(events),
    screenOf: (id) => access.screenOf(id),
    project: (x, y, z) => access.project(x, y, z),
    get cameraZoom() {
      return camera.zoom;
    },
    get cameraLookAt() {
      const l = camera.lookAt;
      return { x: l.x, y: l.y, z: l.z };
    },
  };
  (window as unknown as DebugWindow).__xianmi = hook;
  return () => {
    delete (window as unknown as DebugWindow).__xianmi;
  };
}
