// Small TSL helpers shared by scenery shaders.
// Owner: technical artist (render team).
import type { Node } from 'three/webgpu';
import { dot, float, fract, vec3 } from 'three/tsl';

type FloatNode = Node<'float'>;
type Vec2Node = Node<'vec2'>;

/** Hash a 2D point to [0, 1) (Dave Hoskins' hash12 — no sin(), stable on mobile GPUs). */
export function hash12(p: Vec2Node): FloatNode {
  let p3 = fract(vec3(p.x, p.y, p.x).mul(0.1031));
  p3 = p3.add(dot(p3, vec3(p3.y, p3.z, p3.x).add(33.33)));
  return fract(p3.x.add(p3.y).mul(p3.z));
}

/** Hash a scalar to [0, 1). */
export function hash11(x: FloatNode | number): FloatNode {
  let p = fract(float(x).mul(0.1031));
  p = p.mul(p.add(33.33));
  p = p.mul(p.add(p));
  return fract(p);
}
