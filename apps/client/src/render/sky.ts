import { BackSide, Mesh, MeshBasicNodeMaterial, PMREMGenerator, Scene, SphereGeometry, type Node, type Texture } from 'three/webgpu';
import { Fn, dot, float, max, mix, normalize, positionWorld, positionWorldDirection, pow, smoothstep, vec3 } from 'three/tsl';
import { renderState, towardSun } from './context';
import { colorUniform } from './materials';
import { worldColor } from './palette';

type Vec3Node = Node<'vec3'>;

const zenith = colorUniform(worldColor('skyZenith'));
const horizon = colorUniform(worldColor('skyHorizon'));
const cloud = colorUniform(worldColor('cloud'));
const cloudShade = colorUniform(worldColor('cloudShade'));
const sunGlow = colorUniform(worldColor('sunGlow'));
const sunColor = colorUniform(worldColor('sun'));

export const skyColor = Fn(([dirIn]: [Vec3Node]) => {
  const dir = normalize(dirIn);
  const up = dir.y;
  const above = mix(horizon, zenith, pow(max(up, 0), float(0.55)));
  const sea = mix(cloud, cloudShade, smoothstep(-0.25, -0.9, up));
  let col: Vec3Node = mix(above, sea, smoothstep(0.02, -0.12, up));
  const toSun = max(dot(dir, towardSun), 0);
  col = col.add(sunGlow.mul(pow(toSun, float(6)).mul(0.22).add(pow(toSun, float(48)).mul(0.5))));
  col = col.add(sunColor.mul(smoothstep(0.9993, 0.9997, toSun).mul(12)));
  return col;
});

export const skyReflection = (dir: Vec3Node): Vec3Node => {
  const up = max(dir.y, 0);
  const toSun = max(dot(dir, towardSun), 0);
  return mix(horizon, zenith, up.mul(up.mul(-0.6).add(1.6)).min(1)).add(sunGlow.mul(toSun.mul(toSun).mul(toSun).mul(0.25)));
};

export function skyBackgroundNode(): Vec3Node {
  return skyColor(positionWorldDirection).mul(1.3);
}

export function createSkyEnvironment(): Texture | null {
  const renderer = renderState.renderer;
  if (!renderer) return null;
  const material = new MeshBasicNodeMaterial({ side: BackSide, depthWrite: false });
  material.colorNode = skyColor(positionWorld);
  const dome = new Mesh(new SphereGeometry(1, 48, 24), material);
  const envScene = new Scene();
  envScene.add(dome);
  const pmrem = new PMREMGenerator(renderer);
  const target = pmrem.fromScene(envScene, 0.03, 0.1, 10);
  dome.geometry.dispose();
  material.dispose();
  pmrem.dispose();
  return target.texture;
}

export const hazeColor = (): Vec3Node => mix(horizon, cloud, 0.45).mul(vec3(0.98, 1.0, 1.02));
