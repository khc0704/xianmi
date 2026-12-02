import {
  InstancedBufferGeometry,
  InstancedInterleavedBuffer,
  Mesh,
  PlaneGeometry,
  Vector3,
  type Material,
  type Node,
  type UniformNode,
} from 'three/webgpu';
import { instancedDynamicBufferAttribute, uniform } from 'three/tsl';

const FREE_SLOT_SCAN = 24;

export interface VfxClock {
  readonly node: UniformNode<'float'>;
  now: number;
}

export function createClock(): VfxClock {
  const node = uniform(0);
  return {
    node,
    get now() {
      return node.value;
    },
    set now(v: number) {
      node.value = v;
    },
  };
}

export interface CameraBasis {
  right: UniformNode<'vec3'>;
  up: UniformNode<'vec3'>;
}

export function createCameraBasis(): CameraBasis {
  const right = uniform(new Vector3(1, 0, 0)).onRenderUpdate(({ camera }, self) => {
    if (camera) (self.value as Vector3).setFromMatrixColumn(camera.matrixWorld, 0);
  });
  const up = uniform(new Vector3(0, 1, 0)).onRenderUpdate(({ camera }, self) => {
    if (camera) (self.value as Vector3).setFromMatrixColumn(camera.matrixWorld, 1);
  });
  return { right, up };
}

export function quadGeometry(size: number, capacity: number): InstancedBufferGeometry {
  const plane = new PlaneGeometry(size, size);
  const g = new InstancedBufferGeometry();
  g.setIndex(plane.getIndex());
  g.setAttribute('position', plane.getAttribute('position'));
  g.setAttribute('uv', plane.getAttribute('uv'));
  g.instanceCount = capacity;
  plane.dispose();
  return g;
}

/**
 * Fixed-capacity ring of GPU instances backed by one interleaved buffer. Slots are reused
 * oldest-first; only the range written since the last flush is uploaded.
 */
export class InstancePool {
  readonly data: Float32Array;
  readonly buffer: InstancedInterleavedBuffer;
  readonly geometry: InstancedBufferGeometry;
  mesh: Mesh | null = null;
  live = 0;
  private readonly deathAt: Float32Array;
  private cursor = 0;
  private dirtyLo = Number.MAX_SAFE_INTEGER;
  private dirtyHi = -1;
  private lastDeath = -1;
  private readonly range = { start: 0, count: 0 };

  constructor(
    readonly capacity: number,
    readonly stride: number,
    quadSize = 1,
  ) {
    this.data = new Float32Array(capacity * stride);
    this.deathAt = new Float32Array(capacity);
    this.buffer = new InstancedInterleavedBuffer(this.data, stride);
    this.geometry = quadGeometry(quadSize, capacity);
    for (let i = 0; i < capacity; i++) this.data[i * stride + 3] = -1e6;
  }

  vec4(index: number): Node<'vec4'> {
    return instancedDynamicBufferAttribute(this.buffer, 'vec4', this.stride, index * 4);
  }

  attach(material: Material, name: string, renderOrder: number): Mesh {
    const mesh = new Mesh(this.geometry, material);
    mesh.name = name;
    mesh.frustumCulled = false;
    mesh.renderOrder = renderOrder;
    mesh.visible = false;
    this.mesh = mesh;
    return mesh;
  }

  /** Reserve a slot alive until `now + life`; returns the slot index. Evicts the oldest if full. */
  alloc(now: number, life: number): number {
    let slot = this.cursor;
    for (let i = 0; i < FREE_SLOT_SCAN; i++) {
      const s = (this.cursor + i) % this.capacity;
      if (this.deathAt[s]! <= now) {
        slot = s;
        break;
      }
    }
    this.cursor = (slot + 1) % this.capacity;
    if (this.deathAt[slot]! <= now) this.live++;
    const death = now + life;
    this.deathAt[slot] = death;
    if (death > this.lastDeath) this.lastDeath = death;
    this.touch(slot);
    return slot;
  }

  extend(slot: number, until: number): void {
    this.deathAt[slot] = until;
    if (until > this.lastDeath) this.lastDeath = until;
  }

  kill(slot: number, now: number): void {
    this.deathAt[slot] = now;
    this.data[slot * this.stride + 3] = -1e6;
    this.touch(slot);
  }

  isAlive(slot: number, now: number): boolean {
    return this.deathAt[slot]! > now;
  }

  touch(slot: number): void {
    if (slot < this.dirtyLo) this.dirtyLo = slot;
    if (slot > this.dirtyHi) this.dirtyHi = slot;
  }

  /** Fraction of the pool that is free (0..1). */
  headroom(): number {
    return 1 - this.live / this.capacity;
  }

  /** Recount live slots and hide the mesh once everything has expired. */
  refresh(now: number): void {
    let live = 0;
    for (let i = 0; i < this.capacity; i++) if (this.deathAt[i]! > now) live++;
    this.live = live;
    if (this.mesh) this.mesh.visible = now < this.lastDeath;
  }

  /** Upload the slots written since the last flush. */
  flush(now: number): void {
    if (this.dirtyHi < this.dirtyLo) return;
    if (this.mesh) this.mesh.visible = now < this.lastDeath;
    this.range.start = this.dirtyLo * this.stride;
    this.range.count = (this.dirtyHi - this.dirtyLo + 1) * this.stride;
    this.buffer.updateRanges.length = 0;
    this.buffer.updateRanges.push(this.range);
    this.buffer.needsUpdate = true;
    this.dirtyLo = Number.MAX_SAFE_INTEGER;
    this.dirtyHi = -1;
  }

  dispose(): void {
    this.geometry.dispose();
    this.mesh?.removeFromParent();
  }
}
