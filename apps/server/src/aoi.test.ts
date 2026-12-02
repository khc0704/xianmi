import { describe, expect, it } from 'vitest';
import { SpatialGrid, selectNearest } from './aoi';
import { seededRandom } from './test-util';

interface Item {
  cellKey: number;
  name: string;
}

const item = (name: string): Item => ({ cellKey: Number.NaN, name });

describe('SpatialGrid', () => {
  it('returns items in overlapping cells and tracks moves', () => {
    const g = new SpatialGrid<Item>(10);
    const a = item('a');
    const b = item('b');
    const c = item('c');
    g.insert(a, 1, 1);
    g.insert(b, 15, -3);
    g.insert(c, 200, 200);
    const near = g.query(0, 0, 10, []).map((i) => i.name).sort();
    expect(near).toEqual(['a', 'b']);
    g.update(c, 5, 5);
    expect(g.query(0, 0, 10, []).map((i) => i.name).sort()).toEqual(['a', 'b', 'c']);
    g.remove(a);
    expect(g.query(0, 0, 10, []).map((i) => i.name).sort()).toEqual(['b', 'c']);
    expect(Number.isNaN(a.cellKey)).toBe(true);
  });

  it('handles negative coordinates and cell borders', () => {
    const g = new SpatialGrid<Item>(10);
    const a = item('a');
    g.insert(a, -0.0001, -10);
    expect(g.query(-5, -5, 1, []).length).toBe(1);
    expect(g.query(5, 5, 1, []).length).toBe(0);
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
      const dist = Array.from({ length: n }, () => Math.floor(rnd() * 50));
      const items = dist.map((d, i) => ({ d, i }));
      const sorted = [...dist].sort((a, b) => a - b);
      selectNearest(items, dist, k);
      const firstK = items.slice(0, k).map((x) => x.d).sort((a, b) => a - b);
      expect(firstK).toEqual(sorted.slice(0, k));
      // items and distances stay paired
      items.forEach((x, i) => expect(dist[i]).toBe(x.d));
    }
  });
});
