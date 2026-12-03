import { jsonCodec, type EntityEnter, type S2CMessage } from '@xianmi/shared/protocol';
import { DEFAULT_CONFIG, type ServerConfig } from './config';
import type { ClientSink, ZoneRoomOptions } from './zone-room';

export function seededRandom(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export class RecordingSink implements ClientSink {
  readonly messages: S2CMessage[] = [];
  readonly frames: string[] = [];
  isCongested = false;

  send(msg: S2CMessage): void {
    this.messages.push(msg);
    this.frames.push(jsonCodec.encode(msg) as string);
  }

  congested(): boolean {
    return this.isCongested;
  }

  of<T extends S2CMessage['t']>(t: T): Array<Extract<S2CMessage, { t: T }>> {
    return this.messages.filter((m): m is Extract<S2CMessage, { t: T }> => m.t === t);
  }

  entered(): EntityEnter[] {
    return this.of('snap').flatMap((m) => m.en ?? []);
  }

  left(): number[] {
    return this.of('snap').flatMap((m) => m.lv ?? []);
  }

  lastSnap(): Extract<S2CMessage, { t: 'snap' }> | undefined {
    const snaps = this.of('snap');
    return snaps[snaps.length - 1];
  }

  clear(): void {
    this.messages.length = 0;
    this.frames.length = 0;
  }
}

export function roomOptions(overrides: Partial<ZoneRoomOptions> = {}): ZoneRoomOptions {
  return {
    zoneId: 'test',
    line: 1,
    instanceId: 'zn_TEST',
    startTick: 0,
    ticksPerSnapshot: 2,
    capacity: 100,
    aoiEnterRadius: 60,
    aoiLeaveRadius: 70,
    aoiMaxEntities: 96,
    inputQueue: { max: 8, starveDecay: 0.7, starveMaxRepeat: 4 },
    spawn: { x: 0, z: 0, radius: 0 },
    seed: 7,
    respawnSeconds: 3,
    autoplayLeash: 15,
    random: seededRandom(1),
    ...overrides,
  };
}

export function testConfig(overrides: Partial<ServerConfig> = {}): ServerConfig {
  return {
    ...DEFAULT_CONFIG,
    host: '127.0.0.1',
    port: 0,
    logLevel: 'silent',
    statsIntervalMs: 0,
    spawners: false,
    combatSeed: 1,
    ...overrides,
  };
}
