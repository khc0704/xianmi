// 2.5D follow camera. Owner: gameplay engineer.
// CONTRACT: `createFollowCamera` + `FollowCamera` are consumed by main.ts and game/.
import { PerspectiveCamera, Vector3 } from 'three/webgpu';

export interface FollowCamera {
  readonly camera: PerspectiveCamera;
  /** Point the camera is looking at (smoothed player position). */
  readonly focus: Vector3;
  /** Track a target; called once per rendered frame. */
  update(dt: number, target: Vector3): void;
  setAspect(aspect: number): void;
}

/** STUB — rigid offset, no smoothing. */
export function createFollowCamera(aspect: number): FollowCamera {
  const camera = new PerspectiveCamera(40, aspect, 0.5, 600);
  const offset = new Vector3(0, 16, 14);
  const focus = new Vector3();
  return {
    camera,
    focus,
    update: (_dt, target) => {
      focus.copy(target);
      camera.position.copy(focus).add(offset);
      camera.lookAt(focus);
    },
    setAspect: (a) => {
      camera.aspect = a;
      camera.updateProjectionMatrix();
    },
  };
}
