// Toon creatures: the toon lighting of toon-material.ts with creature albedo, looks, glow and dissolve, plus an
// inverted-hull outline kept to a distance and count budget. Owner: technical artist #7. Concepts: docs/tech/creatures.md §4.
import {
  BackSide,
  Color,
  Frustum,
  FrontSide,
  LOD,
  Matrix4,
  SkinnedMesh,
  Sphere,
  Vector3,
  Vector4,
  type BufferGeometry,
  type Camera,
  type LightingModel,
  type Node,
  type PerspectiveCamera,
} from 'three/webgpu';
import { cameraViewMatrix, dot, float, mix, normalView, positionView, positionWorld, smoothstep, vec3, vec4 } from 'three/tsl';
import { FX_KEY, GLOW_KEY, creatureDissolve, objectVec4, surfaceInput, vcol, type SurfaceInput } from './character-material';
import type { Rig } from './character-rig';
import { renderState, towardSun } from './context';
import { outlineGeometry } from './toon-assets';
import {
  TOON_KNOBS,
  ToonLightingModel,
  ToonNodeMaterial,
  flatAmbientNormal,
  outlineColor,
  outlineExtrusion,
  outlineShading,
  surfaceShading,
  toonMRT,
  type ToonLook,
} from './toon-material';

type FloatNode = Node<'float'>;
type Vec3Node = Node<'vec3'>;

export const OUTLINE_KEY = 'creatureOutline';

export interface CreatureLook {
  edge: number;
  soft: number;
  rim: number;
  unlit: number;
  gloss: number;
  metal?: number;
  bleed: number;
  /** Shadow-side multiplier, sRGB hex. */
  shade: string;
}

export function lookNodes(l: CreatureLook): ToonLook {
  const shade = new Color(l.shade);
  return {
    a: vec4(l.edge, l.soft, l.rim, l.unlit),
    b: vec4(0, l.metal ?? 0, l.gloss, l.bleed),
    shade: vec3(shade.r, shade.g, shade.b),
    keyToCamera: TOON_KNOBS.keyToCamera,
  };
}

export const mixLook = (x: ToonLook, y: ToonLook, t: FloatNode): ToonLook => ({
  a: mix(x.a, y.a, t),
  b: mix(x.b, y.b, t),
  shade: mix(x.shade, y.shade, t),
  keyToCamera: x.keyToCamera,
});

export interface CreatureToonSurface {
  albedo: Vec3Node;
  /** Scaled by the per-object glow gain (`creatureGlow.x`). */
  emissive: Vec3Node;
  look: ToonLook;
  /** Outline colour; defaults to the darkened vertex colour. */
  line?: Vec3Node;
  /** Per-vertex outline width scale; defaults to 1. */
  outlineWidth?: FloatNode;
}

export interface CreatureToonOptions {
  name: string;
  height: number;
  dissolveScale: number;
  emberColor: string;
  /** Emissive fresnel band (blooms): colour, gain, and the 1 − N·V where it starts. */
  aura?: { color: string; gain: number; edge: number };
  /** Multiplier on the toon self-shadow offset; large creatures need more to keep their limbs from blotching the body. */
  selfShadow?: number;
  surface: (i: SurfaceInput) => CreatureToonSurface;
}

class CreatureToonBody extends ToonNodeMaterial {
  constructor(
    o: CreatureToonOptions,
    private readonly surface: CreatureToonSurface,
    fade: { visible: Node<'bool'>; ember: FloatNode },
  ) {
    super();
    this.name = o.name;
    this.side = FrontSide;
    const fx = objectVec4(FX_KEY);
    const glow = objectVec4(GLOW_KEY);
    this.normalNode = flatAmbientNormal();
    this.receivedShadowPositionNode = positionWorld.add(towardSun.mul(TOON_KNOBS.selfShadowDepth.mul(o.selfShadow ?? 1)));
    this.maskNode = fade.visible;
    let emissive = surface.emissive
      .mul(glow.x)
      .add(vec3(1, 0.95, 0.86).mul(fx.x.mul(1.4)))
      .add(vcol(o.emberColor).mul(fade.ember.mul(2.5)));
    if (o.aura) {
      const fresnel = float(1).sub(dot(normalView, positionView.negate().normalize()).clamp(0, 1));
      const band = smoothstep(o.aura.edge, o.aura.edge + 0.2, fresnel).mul(glow.y).mul(o.aura.gain);
      emissive = emissive.add(vcol(o.aura.color).mul(band));
    }
    this.emissiveNode = emissive;
  }

  protected override shading(): { model: LightingModel } {
    const { albedo, look } = this.surface;
    return { model: new ToonLightingModel((sun, irradiance) => surfaceShading(albedo, sun, irradiance, look), albedo) };
  }
}

class CreatureToonOutline extends ToonNodeMaterial {
  constructor(
    name: string,
    private readonly line: Vec3Node,
    width: FloatNode,
    fade: { visible: Node<'bool'> },
  ) {
    super();
    this.name = name;
    this.side = BackSide;
    this.mrtNode = toonMRT(vec3(0, 0, 0));
    const extrusion = outlineExtrusion(width.mul(objectVec4(OUTLINE_KEY).x));
    this.positionNode = extrusion.position;
    this.normalNode = cameraViewMatrix.mul(vec4(0, 1, 0, 0)).xyz;
    this.maskNode = fade.visible.and(extrusion.shown.greaterThan(0.02));
  }

  protected override shading(): { model: LightingModel } {
    return { model: new ToonLightingModel(outlineShading(this.line), this.line) };
  }
}

/**
 * Body and outline materials for one creature kind. Vertex `color` / `surf` as in character-geometry.ts; per object
 * `creatureFx`, `creatureGlow` (see character-material.ts) and, on the outline, `creatureOutline.x` = width fade.
 */
export function createCreatureToonMaterials(o: CreatureToonOptions): { body: ToonNodeMaterial; outline: ToonNodeMaterial } {
  const input = surfaceInput();
  const surface = o.surface(input);
  const fade = creatureDissolve(o.height, o.dissolveScale);
  const line = surface.line ?? outlineColor(input.color);
  return {
    body: new CreatureToonBody(o, surface, fade),
    outline: new CreatureToonOutline(`${o.name}-outline`, line, surface.outlineWidth ?? float(1), fade),
  };
}

/** Outline geometry for faceted bodies: same buffers, normals averaged over coincident vertices so the hull stays closed. */
export function smoothHullGeometry(body: BufferGeometry): BufferGeometry {
  const pos = body.getAttribute('position');
  const nrm = body.getAttribute('normal');
  const sums = new Map<string, Vector3>();
  const keys: string[] = [];
  for (let i = 0; i < pos.count; i++) {
    const key = `${Math.round(pos.getX(i) * 1e4)},${Math.round(pos.getY(i) * 1e4)},${Math.round(pos.getZ(i) * 1e4)}`;
    keys.push(key);
    const sum = sums.get(key) ?? sums.set(key, new Vector3()).get(key)!;
    sum.x += nrm.getX(i);
    sum.y += nrm.getY(i);
    sum.z += nrm.getZ(i);
  }
  const out = new Float32Array(pos.count * 3);
  keys.forEach((key, i) => {
    const n = sums.get(key)!.clone().normalize();
    out.set([n.x, n.y, n.z], i * 3);
  });
  return outlineGeometry(body, out);
}

/** Outline budget: elites always (within fade distance), others only the nearest `nearest` on screen. */
export const OUTLINE_BUDGET = {
  nearest: 10,
  elites: true,
  fadeFrames: 6,
};

const pass = {
  camera: null as Camera | null,
  seen: new Set<CreatureOutline>(),
  distances: [] as number[],
  keepWithin: Infinity,
  stayWithin: Infinity,
};
const frustum = new Frustum();
const viewProjection = new Matrix4();
const bounds = new Sphere();
const eye = new Vector3();

function beginPass(camera: PerspectiveCamera): void {
  pass.distances.sort((a, b) => a - b);
  const n = OUTLINE_BUDGET.nearest;
  pass.keepWithin = n > 0 ? (pass.distances[n - 1] ?? Infinity) : -1;
  pass.stayWithin = n > 0 ? (pass.distances[n + 1] ?? Infinity) : -1;
  pass.distances.length = 0;
  pass.seen.clear();
  pass.camera = camera;
  viewProjection.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
  frustum.setFromProjectionMatrix(viewProjection, camera.coordinateSystem, camera.reversedDepth);
}

class CreatureOutline extends LOD {
  readonly fade = new Vector4();

  constructor(
    private readonly hull: SkinnedMesh,
    private readonly elite: boolean,
    private readonly sphere: Sphere,
  ) {
    super();
    this.add(hull);
    hull.userData[OUTLINE_KEY] = this.fade;
    hull.visible = false;
  }

  override update(camera: Camera): void {
    const cam = camera as PerspectiveCamera;
    if (!cam.isPerspectiveCamera) return;
    if (pass.camera !== cam || pass.seen.has(this)) beginPass(cam);
    pass.seen.add(this);

    bounds.copy(this.sphere).applyMatrix4(this.matrixWorld);
    const distance = eye.setFromMatrixPosition(cam.matrixWorld).distanceTo(bounds.center);
    const onScreen = frustum.intersectsSphere(bounds);
    if (onScreen && !this.elite) pass.distances.push(distance);

    const inRange = distance < TOON_KNOBS.outlineFadeFar.value;
    const ranked = this.elite ? OUTLINE_BUDGET.elites : distance <= (this.hull.visible ? pass.stayWithin : pass.keepWithin);
    const target = onScreen && inRange && ranked ? 1 : 0;
    const step = 1 / Math.max(1, OUTLINE_BUDGET.fadeFrames);
    this.fade.x = target > this.fade.x ? Math.min(1, this.fade.x + step) : Math.max(0, this.fade.x - step);
    this.hull.visible = this.fade.x > 0;
  }

  release(): void {
    pass.seen.delete(this);
    this.removeFromParent();
  }
}

/**
 * Adds an outline hull that shares the rig's skeleton and per-object fx data. None on the low tier.
 * Returns a release function for the creature's dispose.
 */
export function attachCreatureOutline(rig: Rig, geometry: BufferGeometry, material: ToonNodeMaterial, elite: boolean): () => void {
  if (renderState.tier === 'low') return () => {};
  const body = rig.mesh;
  const hull = new SkinnedMesh(geometry, material);
  hull.name = 'creature-outline';
  hull.bind(body.skeleton, body.bindMatrix);
  hull.boundingSphere = body.boundingSphere;
  hull.castShadow = false;
  hull.receiveShadow = false;
  hull.userData.castShadow = false;
  hull.userData[FX_KEY] = body.userData[FX_KEY];
  hull.userData[GLOW_KEY] = body.userData[GLOW_KEY];
  const outline = new CreatureOutline(hull, elite, body.boundingSphere!);
  body.add(outline);
  return () => outline.release();
}
