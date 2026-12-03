// Hero LOD switch: screen size and crowd size pick the level per main-camera pass. Owner: technical artist #2 (creatures).
// See docs/tech/char-pipeline.md §7.
import {
  Frustum,
  LOD,
  Matrix4,
  Sphere,
  Vector3,
  type Camera,
  type Object3D,
  type PerspectiveCamera,
} from 'three/webgpu';

export const LOD_TUNING = {
  heroHeight: 1.9,
  farFraction: 0.085,
  hysteresis: 0.1,
  crowd: 12,
  crowdKeep: 4,
};

const pass = {
  camera: null as Camera | null,
  seen: new Set<HeroLod>(),
  distances: [] as number[],
  crowded: false,
  promoteWithin: Infinity,
  stayWithin: Infinity,
};
const frustum = new Frustum();
const viewProjection = new Matrix4();
const bounds = new Sphere(new Vector3(), 1.3);
const eye = new Vector3();

function beginPass(camera: PerspectiveCamera): void {
  pass.distances.sort((a, b) => a - b);
  pass.crowded = pass.camera === camera && pass.distances.length > LOD_TUNING.crowd;
  pass.promoteWithin = pass.distances[LOD_TUNING.crowdKeep - 1] ?? Infinity;
  pass.stayWithin = pass.distances[LOD_TUNING.crowdKeep + 1] ?? Infinity;
  pass.distances.length = 0;
  pass.seen.clear();
  pass.camera = camera;
  viewProjection.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
  frustum.setFromProjectionMatrix(viewProjection, camera.coordinateSystem, camera.reversedDepth);
}

export class HeroLod extends LOD {
  constructor(
    private readonly near: Object3D,
    private readonly far: Object3D,
  ) {
    super();
    this.addLevel(near, 0);
    this.addLevel(far, Infinity);
  }

  override update(camera: Camera): void {
    const cam = camera as PerspectiveCamera;
    if (!cam.isPerspectiveCamera) return;
    if (pass.camera !== cam || pass.seen.has(this)) beginPass(cam);
    pass.seen.add(this);

    bounds.center.setFromMatrixPosition(this.matrixWorld);
    bounds.center.y += LOD_TUNING.heroHeight / 2;
    const distance = Math.max(
      1e-3,
      eye.setFromMatrixPosition(cam.matrixWorld).distanceTo(bounds.center),
    );
    if (frustum.intersectsSphere(bounds)) pass.distances.push(distance);

    const slack = this.near.visible ? 1 + LOD_TUNING.hysteresis : 1;
    const fraction =
      (LOD_TUNING.heroHeight * cam.zoom) /
      (2 * Math.tan((cam.getEffectiveFOV() * Math.PI) / 360) * distance);
    const large = fraction * slack >= LOD_TUNING.farFraction;
    const kept = !pass.crowded || distance <= (this.near.visible ? pass.stayWithin : pass.promoteWithin);
    this.near.visible = large && kept;
    this.far.visible = !this.near.visible;
  }

  release(): void {
    pass.seen.delete(this);
  }
}
