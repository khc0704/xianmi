// Damped spring chain for secondary hair motion (ponytail hair_1 → hair_2 → hair_3). Owner: technical artist #5 (toon).
// Tuning and behaviour: docs/tech/toon.md §12.
import { Quaternion, Vector3, type Bone } from 'three/webgpu';

export interface SpringTuning {
  /** Pull toward the animated rest direction, 1/s (root bone; the tip gets `tipStiffness` × this). */
  stiffness: number;
  tipStiffness: number;
  /** Velocity damping, 1/s. */
  drag: number;
  /** Extra gravity in m/s² on top of the rest shape. */
  gravity: number;
  /** Largest swing away from the rest direction, radians. */
  maxAngle: number;
}

export const PONYTAIL: SpringTuning = { stiffness: 14, tipStiffness: 0.55, drag: 5, gravity: 2, maxAngle: 1.2 };

const TELEPORT = 1.5;

const head = new Vector3();
const target = new Vector3();
const rest = new Vector3();
const now = new Vector3();
const step = new Vector3();
const parentRot = new Quaternion();
const delta = new Quaternion();

interface Link {
  bone: Bone;
  rest: Quaternion;
  tail: Vector3;
  length: number;
  stiffness: number;
  p: Vector3;
  prev: Vector3;
}

export class SpringChain {
  private readonly links: Link[];
  private primed = false;

  constructor(
    bones: readonly Bone[],
    private readonly tuning: SpringTuning = PONYTAIL,
  ) {
    this.links = bones.map((bone, i) => {
      const next = bones[i + 1];
      const tail = next ? next.position.clone() : bone.position.clone().applyQuaternion(bone.quaternion.clone().invert());
      const k = bones.length > 1 ? i / (bones.length - 1) : 0;
      return {
        bone,
        rest: bone.quaternion.clone(),
        tail,
        length: tail.length(),
        stiffness: tuning.stiffness * (1 + (tuning.tipStiffness - 1) * k),
        p: new Vector3(),
        prev: new Vector3(),
      };
    });
  }

  /** Call after the parent bones' world matrices are current; leaves the chain's world matrices updated. */
  update(dt: number): void {
    const h = Math.min(dt, 1 / 20);
    const keep = Math.exp(-this.tuning.drag * h);
    for (const link of this.links) {
      const { bone } = link;
      bone.quaternion.copy(link.rest);
      bone.updateMatrixWorld(true);
      head.setFromMatrixPosition(bone.matrixWorld);
      target.copy(link.tail).applyMatrix4(bone.matrixWorld);
      if (!this.primed || link.p.distanceTo(target) > TELEPORT || h <= 0) {
        link.p.copy(target);
        link.prev.copy(target);
      } else {
        const pull = 1 - Math.exp(-link.stiffness * h);
        step.subVectors(link.p, link.prev).multiplyScalar(keep);
        link.prev.copy(link.p);
        link.p.add(step).addScaledVector(now.subVectors(target, link.p), pull);
        link.p.y -= this.tuning.gravity * h * h;
      }
      rest.subVectors(target, head).normalize();
      now.subVectors(link.p, head).normalize();
      const angle = rest.angleTo(now);
      if (angle > this.tuning.maxAngle) now.lerp(rest, 1 - this.tuning.maxAngle / angle).normalize();
      link.p.copy(head).addScaledVector(now, link.length);
      delta.setFromUnitVectors(rest, now);
      bone.parent!.getWorldQuaternion(parentRot);
      bone.quaternion.copy(parentRot).invert().multiply(delta).multiply(parentRot).multiply(link.rest);
      bone.updateMatrixWorld(true);
    }
    this.primed = true;
  }
}
