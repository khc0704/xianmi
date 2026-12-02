import type { GroundShape } from './types';

export type ShapeDef =
  | { readonly kind: 'circle'; readonly radius: number; readonly offset?: number }
  | {
      readonly kind: 'arc';
      readonly radius: number;
      readonly angle: number;
      readonly offset?: number;
    }
  | {
      readonly kind: 'rect';
      readonly back: number;
      readonly front: number;
      readonly width: number;
      readonly sweep?: boolean;
    };

export interface PlacedShape {
  kind: 'circle' | 'arc' | 'rect';
  x: number;
  z: number;
  dirX: number;
  dirZ: number;
  radius: number;
  angle: number;
  cosHalf: number;
  sinHalf: number;
  back: number;
  front: number;
  width: number;
}

export function placeShape(
  def: ShapeDef,
  anchorX: number,
  anchorZ: number,
  dirX: number,
  dirZ: number,
  sweptDistance = 0,
): PlacedShape {
  const p: PlacedShape = {
    kind: def.kind,
    x: anchorX,
    z: anchorZ,
    dirX,
    dirZ,
    radius: 0,
    angle: 0,
    cosHalf: 1,
    sinHalf: 0,
    back: 0,
    front: 0,
    width: 0,
  };
  switch (def.kind) {
    case 'circle': {
      const offset = def.offset ?? 0;
      p.x = anchorX + dirX * offset;
      p.z = anchorZ + dirZ * offset;
      p.radius = def.radius;
      break;
    }
    case 'arc': {
      const offset = def.offset ?? 0;
      p.x = anchorX + dirX * offset;
      p.z = anchorZ + dirZ * offset;
      p.radius = def.radius;
      p.angle = def.angle;
      p.cosHalf = Math.cos(def.angle / 2);
      p.sinHalf = Math.sin(def.angle / 2);
      break;
    }
    case 'rect':
      p.back = def.back - (def.sweep ? sweptDistance : 0);
      p.front = def.front;
      p.width = def.width;
      break;
  }
  return p;
}

export function circleHitsShape(s: PlacedShape, cx: number, cz: number, r: number): boolean {
  const dx = cx - s.x;
  const dz = cz - s.z;
  switch (s.kind) {
    case 'circle': {
      const reach = s.radius + r;
      return dx * dx + dz * dz <= reach * reach;
    }
    case 'rect': {
      const along = dx * s.dirX + dz * s.dirZ;
      const side = dx * s.dirZ - dz * s.dirX;
      const halfWidth = s.width / 2;
      const nearAlong = clamp(along, s.back, s.front);
      const nearSide = clamp(side, -halfWidth, halfWidth);
      const ea = along - nearAlong;
      const es = side - nearSide;
      return ea * ea + es * es <= r * r;
    }
    case 'arc': {
      const d2 = dx * dx + dz * dz;
      const reach = s.radius + r;
      if (d2 > reach * reach) return false;
      if (d2 <= r * r || s.angle >= 2 * Math.PI) return true;
      if (dx * s.dirX + dz * s.dirZ >= s.cosHalf * Math.sqrt(d2)) return true;
      const c = s.cosHalf;
      const sn = s.sinHalf;
      return (
        segmentHits(dx, dz, s.dirX * c - s.dirZ * sn, s.dirX * sn + s.dirZ * c, s.radius, r) ||
        segmentHits(dx, dz, s.dirX * c + s.dirZ * sn, s.dirZ * c - s.dirX * sn, s.radius, r)
      );
    }
  }
}

function segmentHits(px: number, pz: number, ex: number, ez: number, len: number, r: number) {
  const t = clamp(px * ex + pz * ez, 0, len);
  const qx = px - ex * t;
  const qz = pz - ez * t;
  return qx * qx + qz * qz <= r * r;
}

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

export function toGroundShape(p: PlacedShape): GroundShape {
  switch (p.kind) {
    case 'circle':
      return { kind: 'circle', x: p.x, z: p.z, radius: p.radius };
    case 'arc':
      return {
        kind: 'arc',
        x: p.x,
        z: p.z,
        facing: Math.atan2(p.dirX, p.dirZ),
        radius: p.radius,
        angle: p.angle,
      };
    case 'rect': {
      const mid = (p.back + p.front) / 2;
      return {
        kind: 'rect',
        x: p.x + p.dirX * mid,
        z: p.z + p.dirZ * mid,
        facing: Math.atan2(p.dirX, p.dirZ),
        length: p.front - p.back,
        width: p.width,
      };
    }
  }
}

export function fromGroundShape(g: GroundShape): PlacedShape {
  switch (g.kind) {
    case 'circle':
      return placeShape({ kind: 'circle', radius: g.radius }, g.x, g.z, 0, 1);
    case 'arc':
      return placeShape(
        { kind: 'arc', radius: g.radius, angle: g.angle },
        g.x,
        g.z,
        Math.sin(g.facing),
        Math.cos(g.facing),
      );
    case 'rect':
      return placeShape(
        { kind: 'rect', back: -g.length / 2, front: g.length / 2, width: g.width },
        g.x,
        g.z,
        Math.sin(g.facing),
        Math.cos(g.facing),
      );
  }
}

export function groundShapeHitsCircle(g: GroundShape, cx: number, cz: number, r: number): boolean {
  return circleHitsShape(fromGroundShape(g), cx, cz, r);
}
