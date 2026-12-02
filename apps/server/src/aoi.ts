// Area of interest: a uniform grid over the XZ plane. Owner: backend engineer.
//
// Each observer only hears about entities within `enterRadius`; an entity already in view stays
// until it is beyond `leaveRadius` (hysteresis, so walking along the edge does not flicker
// enter/leave). With cellSize >= leaveRadius a query touches at most 3x3 cells.

export interface GridItem {
  /** Owned by the grid: current cell key, or NaN when not inserted. */
  cellKey: number;
}

const OFFSET = 0x8000; // cell coords in [-32768, 32767]

function key(cx: number, cz: number): number {
  return (cx + OFFSET) * 0x10000 + (cz + OFFSET);
}

export class SpatialGrid<T extends GridItem> {
  private readonly cells = new Map<number, Set<T>>();

  constructor(readonly cellSize: number) {
    if (!(cellSize > 0)) throw new Error('cellSize must be > 0');
  }

  private cellOf(v: number): number {
    const c = Math.floor(v / this.cellSize);
    return Math.max(-OFFSET, Math.min(OFFSET - 1, c));
  }

  insert(item: T, x: number, z: number): void {
    const k = key(this.cellOf(x), this.cellOf(z));
    item.cellKey = k;
    let set = this.cells.get(k);
    if (!set) this.cells.set(k, (set = new Set()));
    set.add(item);
  }

  /** Call after the item moved; cheap when it stays in its cell. */
  update(item: T, x: number, z: number): void {
    const k = key(this.cellOf(x), this.cellOf(z));
    if (k === item.cellKey) return;
    this.remove(item);
    this.insert(item, x, z);
  }

  remove(item: T): void {
    const set = this.cells.get(item.cellKey);
    if (set) {
      set.delete(item);
      if (set.size === 0) this.cells.delete(item.cellKey);
    }
    item.cellKey = Number.NaN;
  }

  /** Push every item in the cells overlapping the square of half-size `radius` around (x, z). */
  query(x: number, z: number, radius: number, out: T[]): T[] {
    const x0 = this.cellOf(x - radius);
    const x1 = this.cellOf(x + radius);
    const z0 = this.cellOf(z - radius);
    const z1 = this.cellOf(z + radius);
    for (let cx = x0; cx <= x1; cx++) {
      for (let cz = z0; cz <= z1; cz++) {
        const set = this.cells.get(key(cx, cz));
        if (set) for (const item of set) out.push(item);
      }
    }
    return out;
  }

  get cellCount(): number {
    return this.cells.size;
  }
}

/**
 * Keep the `k` smallest values of `dist` (and the matching `items`) in the first k slots, in O(n)
 * average (quickselect). Used when more entities are in range than one client may be sent.
 */
export function selectNearest<T>(items: T[], dist: number[], k: number): void {
  let lo = 0;
  let hi = items.length - 1;
  while (lo < hi) {
    const pivot = dist[(lo + hi) >> 1]!;
    let i = lo;
    let j = hi;
    while (i <= j) {
      while (dist[i]! < pivot) i++;
      while (dist[j]! > pivot) j--;
      if (i <= j) {
        swap(dist, i, j);
        swap(items, i, j);
        i++;
        j--;
      }
    }
    if (k - 1 <= j) hi = j;
    else if (k - 1 >= i) lo = i;
    else break;
  }
}

function swap<T>(a: T[], i: number, j: number): void {
  const t = a[i]!;
  a[i] = a[j]!;
  a[j] = t;
}
