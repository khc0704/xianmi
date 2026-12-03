export interface GridItem {
  cellKey: number;
}

const CELL_COORD_OFFSET = 0x8000;

function key(cx: number, cz: number): number {
  return (cx + CELL_COORD_OFFSET) * 0x10000 + (cz + CELL_COORD_OFFSET);
}

export class SpatialGrid<T extends GridItem> {
  private readonly cells = new Map<number, Set<T>>();

  constructor(readonly cellSize: number) {
    if (!(cellSize > 0)) throw new Error('cellSize must be > 0');
  }

  private cellOf(v: number): number {
    const c = Math.floor(v / this.cellSize);
    return Math.max(-CELL_COORD_OFFSET, Math.min(CELL_COORD_OFFSET - 1, c));
  }

  insert(item: T, x: number, z: number): void {
    const k = key(this.cellOf(x), this.cellOf(z));
    item.cellKey = k;
    let set = this.cells.get(k);
    if (!set) this.cells.set(k, (set = new Set()));
    set.add(item);
  }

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

  query(x: number, z: number, radius: number, out: T[]): number {
    const x0 = this.cellOf(x - radius);
    const x1 = this.cellOf(x + radius);
    const z0 = this.cellOf(z - radius);
    const z1 = this.cellOf(z + radius);
    let n = 0;
    for (let cx = x0; cx <= x1; cx++) {
      for (let cz = z0; cz <= z1; cz++) {
        const set = this.cells.get(key(cx, cz));
        if (set) for (const item of set) out[n++] = item;
      }
    }
    return n;
  }

  get cellCount(): number {
    return this.cells.size;
  }
}

export function selectNearest<T>(items: T[], dist: Float64Array, count: number, k: number): void {
  let lo = 0;
  let hi = count - 1;
  while (lo < hi) {
    const pivot = dist[(lo + hi) >> 1]!;
    let i = lo;
    let j = hi;
    while (i <= j) {
      while (dist[i]! < pivot) i++;
      while (dist[j]! > pivot) j--;
      if (i <= j) {
        const d = dist[i]!;
        dist[i] = dist[j]!;
        dist[j] = d;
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
