import {
  BlendMode,
  MaterialBlending,
  PerspectiveCamera,
  RenderPipeline,
  type Camera,
  type Node,
  type Scene,
  type UniformNode,
  type WebGPURenderer,
} from 'three/webgpu';
import {
  Fn,
  packNormalToRGB,
  unpackRGBToNormal,
  clamp,
  dot,
  float,
  length,
  luminance,
  max,
  min,
  mix,
  mrt,
  normalView,
  output,
  pass,
  perspectiveDepthToViewZ,
  screenSize,
  smoothstep,
  texture,
  uniform,
  uv,
  vec2,
  vec3,
  vec4,
} from 'three/tsl';
import type { QualitySettings } from '../platform/quality';
import { inkColors, paperColor } from './palette';
import { noiseTexture, paperTexture } from './textures';
import { colorUniform } from './materials';

type FloatNode = Node<'float'>;
type Vec2Node = Node<'vec2'>;

export interface InkPostKnobs {
  outlineWidth: UniformNode<'float'>;
  outlineStrength: UniformNode<'float'>;
  depthThreshold: UniformNode<'float'>;
  normalThreshold: UniformNode<'float'>;
  widthVariation: UniformNode<'float'>;
  dryBrush: UniformNode<'float'>;
  jitter: UniformNode<'float'>;
  outlineFadeNear: UniformNode<'float'>;
  outlineFadeFar: UniformNode<'float'>;
  bleedRadius: UniformNode<'float'>;
  bleed: UniformNode<'float'>;
  edgeDarken: UniformNode<'float'>;
  paperStrength: UniformNode<'float'>;
  paperScale: UniformNode<'float'>;
  vignetteFade: UniformNode<'float'>;
  vignetteDark: UniformNode<'float'>;
}

export interface InkPost {
  readonly pipeline: RenderPipeline;
  readonly knobs: InkPostKnobs;
  render(): void;
  dispose(): void;
}

const CROSS: ReadonlyArray<readonly [number, number]> = [
  [1, 0],
  [-1, 0],
  [0, 1],
  [0, -1],
];
const RING: ReadonlyArray<readonly [number, number]> = [
  ...CROSS,
  [0.7071, 0.7071],
  [-0.7071, 0.7071],
  [0.7071, -0.7071],
  [-0.7071, -0.7071],
];

export function createInkPost(
  renderer: WebGPURenderer,
  scene: Scene,
  camera: Camera,
  quality: QualitySettings,
): InkPost {
  const knobs: InkPostKnobs = {
    outlineWidth: uniform(1.35),
    outlineStrength: uniform(0.92),
    depthThreshold: uniform(0.035),
    normalThreshold: uniform(0.32),
    widthVariation: uniform(0.85),
    dryBrush: uniform(0.35),
    jitter: uniform(0.7),
    outlineFadeNear: uniform(45),
    outlineFadeFar: uniform(220),
    bleedRadius: uniform(2.2),
    bleed: uniform(0.35),
    edgeDarken: uniform(1.4),
    paperStrength: uniform(1.0),
    paperScale: uniform(1.0),
    vignetteFade: uniform(0.55),
    vignetteDark: uniform(0.16),
  };

  const scenePass = pass(scene, camera);
  const sceneMRT = mrt({
    output,
    normal: vec4(packNormalToRGB(normalView), float(1)),
  });
  // Transparent materials write alpha 0 to `normal`; MaterialBlending makes that a no-op.
  sceneMRT.setBlendMode('normal', new BlendMode(MaterialBlending));
  scenePass.setMRT(sceneMRT);
  const colorTex = scenePass.getTextureNode('output');
  const normalTex = scenePass.getTextureNode('normal');
  const depthTex = scenePass.getTextureNode('depth');

  const nearU = uniform(0.5);
  const farU = uniform(600);
  const dprU = uniform(1);

  const inkLine = colorUniform(inkColors[0]!);
  const paper = colorUniform(paperColor);
  const paperLum = luminance(paper);
  const noiseTex = noiseTexture();
  const paperTex = paperTexture();
  const dirs = quality.tier === 'high' ? RING : CROSS;

  const viewDepth = (p: Vec2Node): FloatNode =>
    perspectiveDepthToViewZ(depthTex.sample(p).r, nearU, farU).negate();

  const composite = Fn(() => {
    const uv0 = uv();
    const px = vec2(1, 1).div(screenSize);
    const frag = uv0.mul(screenSize);
    const cssFrag = frag.div(dprU);

    const nLow = texture(noiseTex, cssFrag.div(700));
    const nMid = texture(noiseTex, cssFrag.div(160));

    const jitterOff = vec2(nMid.g.sub(0.5), nMid.b.sub(0.5)).mul(knobs.jitter.mul(dprU).mul(2)).mul(px);
    const uvC = uv0.add(jitterOff);

    const rawDepthC = depthTex.sample(uvC).r;
    const zC = viewDepth(uvC);
    const nC4 = normalTex.sample(uvC);
    const nC = unpackRGBToNormal(nC4.rgb);
    const weight = nC4.a;
    const isBg = smoothstep(0.99995, 1.0, rawDepthC);

    const pressure = float(1).add(nLow.r.sub(0.5).mul(2).mul(knobs.widthVariation));
    const distScale = clamp(float(24).div(zC), 0.55, 1.6);
    const heavy = mix(float(1), float(1.45), smoothstep(1.2, 2.0, weight));
    const radius = knobs.outlineWidth.mul(dprU).mul(pressure).mul(distScale).mul(heavy).max(0.5);

    let edge: FloatNode = float(0);
    const relT0 = knobs.depthThreshold;
    const relT1 = knobs.depthThreshold.mul(2.5);
    for (const [dx, dy] of dirs) {
      const uvN = uvC.add(vec2(dx, dy).mul(radius).mul(px));
      const zN = viewDepth(uvN);
      const nN = unpackRGBToNormal(normalTex.sample(uvN).rgb);
      const rel = zN.sub(zC).div(zC);
      const eDepth = smoothstep(relT0, relT1, rel);
      const eNormal = smoothstep(
        knobs.normalThreshold,
        knobs.normalThreshold.add(0.25),
        float(1).sub(dot(nC, nN)),
      ).mul(0.8);
      edge = max(edge, max(eDepth, eNormal));
    }
    edge = edge.mul(clamp(weight, 0, 1)).mul(float(1).sub(isBg));
    const dry = smoothstep(0.18, 0.62, texture(noiseTex, cssFrag.div(38)).b);
    edge = edge.mul(mix(float(1), dry, knobs.dryBrush));
    edge = edge.mul(
      float(1).sub(smoothstep(knobs.outlineFadeNear, knobs.outlineFadeFar, zC).mul(0.9)),
    );

    const base = colorTex.sample(uv0).rgb;
    const br = knobs.bleedRadius.mul(dprU).mul(nMid.r.mul(0.8).add(0.6));
    const o1 = vec2(0.82, 0.57).mul(br).mul(px);
    const o2 = vec2(-0.57, 0.82).mul(br).mul(px);
    const s1 = colorTex.sample(uv0.add(o1)).rgb;
    const s2 = colorTex.sample(uv0.sub(o1)).rgb;
    const s3 = colorTex.sample(uv0.add(o2)).rgb;
    const s4 = colorTex.sample(uv0.sub(o2)).rgb;
    const darkest = min(min(s1, s2), min(s3, s4));
    const avg = s1.add(s2).add(s3).add(s4).mul(0.25);
    let col = mix(base, min(base, darkest), knobs.bleed.mul(nLow.g.mul(0.9).add(0.3)));
    const pool = clamp(luminance(avg).sub(luminance(col)).mul(knobs.edgeDarken), 0, 0.3);
    col = col.mul(float(1).sub(pool));

    col = mix(col, inkLine, clamp(edge.mul(knobs.outlineStrength), 0, 1));

    const p = texture(paperTex, cssFrag.div(knobs.paperScale.mul(512)));
    const inkAmt = clamp(float(1).sub(luminance(col).div(paperLum)), 0, 1);
    const paperMod = p.r
      .sub(0.5)
      .mul(0.07)
      .add(p.g.sub(0.5).mul(0.16))
      .add(p.b.sub(0.5).mul(0.07))
      .add(p.a.sub(0.5).mul(0.04));
    const granulation = p.r.sub(0.5).mul(0.28).mul(inkAmt);
    col = col.mul(float(1).add(paperMod.add(granulation).mul(knobs.paperStrength)));

    const aspect = screenSize.x.div(screenSize.y);
    const c = uv0.sub(0.5).mul(vec2(aspect, 1));
    const d = length(c).div(length(vec2(aspect, 1).mul(0.5)));
    const fadeNoise = texture(paperTex, cssFrag.div(2048)).b.sub(0.5).mul(0.25);
    col = mix(col, paper, smoothstep(0.6, 1.08, d.add(fadeNoise)).mul(knobs.vignetteFade));
    col = col.mul(float(1).sub(smoothstep(0.7, 1.3, d).mul(knobs.vignetteDark)));

    return vec4(clamp(col, vec3(0, 0, 0), vec3(1, 1, 1)), float(1));
  });

  const pipeline = new RenderPipeline(renderer, composite());

  return {
    pipeline,
    knobs,
    render: () => {
      if (camera instanceof PerspectiveCamera) {
        nearU.value = camera.near;
        farU.value = camera.far;
      }
      dprU.value = renderer.getPixelRatio();
      pipeline.render();
    },
    dispose: () => {
      pipeline.dispose();
      scenePass.dispose();
    },
  };
}
