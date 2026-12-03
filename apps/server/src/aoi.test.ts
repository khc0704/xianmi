import { describe, expect, it } from 'vitest';
import { SpatialGrid, selectNearest } from './aoi';
import { seededRandom } from './test-util';

interface Item {
  cellKey: number;
  name: string;
}

const item = (name: string): Item => ({ cellKey: Number.NaN, name });

function names(g: SpatialGrid<Item>, x: number, z: number, r: number): string[] {
  const out = [item('stale'), item('stale')];
  const n = g.query(x, z, r, out);
  return out.slice(0, n).map((i) => i.name).sort();
}

describe('SpatialGrid', () => {
  it('returns items in overlapping cells and tracks moves', () => {
    const g = new SpatialGrid<Item>(10);
    const a = item('a');
    const b = item('b');
    const c = item('c');
    g.insert(a, 1, 1);
    g.insert(b, 15, -3);
    g.insert(c, 200, 200);
    const near = names(g, 0, 0, 10);
    expect(near).toEqual(['a', 'b']);
    g.update(c, 5, 5);
    expect(names(g, 0, 0, 10)).toEqual(['a', 'b', 'c']);
    g.remove(a);
    expect(names(g, 0, 0, 10)).toEqual(['b', 'c']);
    expect(Number.isNaN(a.cellKey)).toBe(true);
  });

  it('handles negative coordinates and cell borders', () => {
    const g = new SpatialGrid<Item>(10);
    const a = item('a');
    g.insert(a, -0.0001, -10);
    expect(names(g, -5, -5, 1)).toEqual(['a']);
    expect(names(g, 5, 5, 1)).toEqual([]);
  });

  it('frees empty cells', () => {
    const g = new SpatialGrid<Item>(10);
    const a = item('a');
    g.insert(a, 0, 0);
    for (let x = 0; x < 1000; x += 7) g.update(a, x, x);
    expect(g.cellCount).toBe(1);
  });
});

describe('selectNearest', () => {
  it('puts the k nearest in the first k slots', () => {
    const rnd = seededRandom(7);
    for (let trial = 0; trial < 50; trial++) {
      const n = 1 + Math.floor(rnd() * 200);
      const k = 1 + Math.floor(rnd() * n);
      const dist = Float64Array.from({ length: n + 5 }, (_, i) => (i < n ? Math.floor(rnd() * 50) : -1));
      const items = Array.from(dist, (d, i) => ({ d, i }));
      const sorted = [...dist.slice(0, n)].sort((a, b) => a - b);
      selectNearest(items, dist, n, k);
      const firstK = items.slice(0, k).map((x) => x.d).sort((a, b) => a - b);
      expect(firstK).toEqual(sorted.slice(0, k));
      items.forEach((x, i) => expect(dist[i]).toBe(x.d));
      expect([...dist.slice(n)]).toEqual([-1, -1, -1, -1, -1]);
    }
  });
});
