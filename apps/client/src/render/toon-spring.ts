// Damped spring chain for secondary hair motion (ponytail hair_1 → hair_2 → hair_3). Owner: technical artist #5 (toon).
// Model and tuning: docs/tech/toon.md §13.
import { Quaternion, Vector3, type Bone } from 'three/webgpu';

export interface SpringTuning {
  /** Angular frequency (1/s) pulling each tail toward its animated rest position; the tip uses `tipStiffness` × this. */
  stiffness: number;
  tipStiffness: number;
  /** Damping ratio against the rest motion (stops wobble). */
  damping: number;
  /** Air drag on world velocity (1/s): the tail streams back by about drag × speed / stiffness² metres. */
  drag: number;
  /** Extra gravity (m/s²) on top of the authored hanging shape. */
  gravity: number;
  /** Largest swing away from the rest direction, radians. */
  maxAngle: number;
}

export const PONYTAIL: SpringTuning = { stiffness: 9, tipStiffness: 0.75, damping: 0.7, drag: 2.5, gravity: 1.5, maxAngle: 1 };

const TELEPORT = 1.5;
const MAX_STEP = 1 / 120;

const head = new Vector3();
const target = new Vector3();
const subHead = new Vector3();
const subTarget = new Vector3();
const targetVel = new Vector3();
const restDir = new Vector3();
const dir = new Vector3();
const acc = new Vector3();
const before = new Vector3();
const parentRot = new Quaternion();
const delta = new Quaternion();

interface Link {
  bone: Bone;
  rest: Quaternion;
  tail: Vector3;
  length: number;
  stiffness: number;
  p: Vector3;
  v: Vector3;
  lastHead: Vector3;
  lastTarget: Vector3;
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
        v: new Vector3(),
        lastHead: new Vector3(),
        lastTarget: new Vector3(),
      };
    });
  }

  /** Call after the parent bones' world matrices are current; leaves the chain's world matrices updated. */
  update(dt: number): void {
    const t = this.tuning;
    const frame = Math.min(dt, 0.1);
    const steps = Math.max(1, Math.ceil(frame / MAX_STEP));
    const h = frame / steps;
    for (const link of this.links) {
      const { bone } = link;
      bone.quaternion.copy(link.rest);
      bone.updateMatrixWorld(true);
      head.setFromMatrixPosition(bone.matrixWorld);
      target.copy(link.tail).applyMatrix4(bone.matrixWorld);
      if (!this.primed || link.p.distanceTo(target) > TELEPORT) {
        link.p.copy(target);
        link.v.set(0, 0, 0);
      } else if (frame > 0) {
        const k = link.stiffness;
        targetVel.subVectors(target, link.lastTarget).divideScalar(frame);
        for (let i = 1; i <= steps; i++) {
          const s = i / steps;
          subHead.lerpVectors(link.lastHead, head, s);
          subTarget.lerpVectors(link.lastTarget, target, s);
          acc.subVectors(subTarget, link.p).multiplyScalar(k * k);
          acc.addScaledVector(link.v, -2 * t.damping * k).addScaledVector(targetVel, 2 * t.damping * k);
          acc.addScaledVector(link.v, -t.drag);
          acc.y -= t.gravity;
          link.v.addScaledVector(acc, h);
          link.p.addScaledVector(link.v, h);
          this.constrain(link, subHead, subTarget);
          link.v.addScaledVector(before.sub(link.p), -1 / h);
        }
      }
      link.lastHead.copy(head);
      link.lastTarget.copy(target);
      this.constrain(link, head, target);
      delta.setFromUnitVectors(restDir, dir);
      bone.parent!.getWorldQuaternion(parentRot);
      bone.quaternion.copy(parentRot).invert().multiply(delta).multiply(parentRot).multiply(link.rest);
      bone.updateMatrixWorld(true);
    }
    this.primed = true;
  }

  private constrain(link: Link, from: Vector3, rest: Vector3): void {
    const maxAngle = this.tuning.maxAngle;
    restDir.subVectors(rest, from).normalize();
    dir.subVectors(link.p, from).normalize();
    const angle = restDir.angleTo(dir);
    if (angle > maxAngle) dir.lerp(restDir, 1 - maxAngle / angle).normalize();
    before.copy(link.p);
    link.p.copy(from).addScaledVector(dir, link.length);
  }
}
