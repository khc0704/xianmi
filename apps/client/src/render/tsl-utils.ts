import type { Node } from 'three/webgpu';
import { dot, fract, vec3 } from 'three/tsl';

type FloatNode = Node<'float'>;
type Vec2Node = Node<'vec2'>;

export function hash12(p: Vec2Node): FloatNode {
  let p3 = fract(vec3(p.x, p.y, p.x).mul(0.1031));
  p3 = p3.add(dot(p3, vec3(p3.y, p3.z, p3.x).add(33.33)));
  return fract(p3.x.add(p3.y).mul(p3.z));
}

export function hash11(x: FloatNode): FloatNode {
  let p = fract(x.mul(0.1031));
  p = p.mul(p.add(33.33));
  p = p.mul(p.add(p));
  return fract(p);
}
