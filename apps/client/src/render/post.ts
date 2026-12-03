import {
  BlendMode,
  MaterialBlending,
  RenderPipeline,
  type Camera,
  type Node,
  type Scene,
  type UniformNode,
  type WebGPURenderer,
} from 'three/webgpu';
import {
  Fn,
  clamp,
  emissive,
  float,
  length,
  luminance,
  max,
  mix,
  mrt,
  output,
  pass,
  renderOutput,
  screenSize,
  smoothstep,
  uniform,
  uv,
  vec2,
  vec3,
  vec4,
} from 'three/tsl';
import { bloom } from 'three/addons/tsl/display/BloomNode.js';
import { ao } from 'three/addons/tsl/display/GTAONode.js';
import type { QualitySettings } from '../platform/quality';

type Vec3Node = Node<'vec3'>;

export interface PostKnobs {
  bloomStrength: UniformNode<'float'>;
  bloomRadius: UniformNode<'float'>;
  bloomThreshold: UniformNode<'float'>;
  warmHighlights: UniformNode<'float'>;
  tealShadows: UniformNode<'float'>;
  saturation: UniformNode<'float'>;
  vignette: UniformNode<'float'>;
  aoStrength: UniformNode<'float'>;
  highlightBloom?: UniformNode<'float'>;
  highlightKnee?: UniformNode<'float'>;
  contrast?: UniformNode<'float'>;
  /** AO kept on pixels whose MRT `emissive.a` is 0 (toon characters opt out: docs/tech/toon.md §14). */
  characterAo?: UniformNode<'float'>;
}

export interface Post {
  readonly pipeline: RenderPipeline;
  readonly knobs: PostKnobs;
  render(): void;
  dispose(): void;
}

const AO_TIERS = {
  low: null,
  medium: { resolutionScale: 0.5, samples: 8 },
  high: { resolutionScale: 0.5, samples: 16 },
} as const;

export function createPost(renderer: WebGPURenderer, scene: Scene, camera: Camera, quality: QualitySettings): Post {
  const knobs = {
    bloomStrength: uniform(1.15),
    bloomRadius: uniform(0.55),
    bloomThreshold: uniform(0.05),
    warmHighlights: uniform(0.5),
    tealShadows: uniform(0.6),
    saturation: uniform(0.96),
    vignette: uniform(0.2),
    aoStrength: uniform(0.65),
    highlightBloom: uniform(0.35),
    highlightKnee: uniform(1.1),
    contrast: uniform(0.12),
    characterAo: uniform(0),
  } satisfies PostKnobs;

  const scenePass = pass(scene, camera);
  const sceneMRT = mrt({ output, emissive: vec4(emissive, float(1)) });
  sceneMRT.setBlendMode('emissive', new BlendMode(MaterialBlending));
  scenePass.setMRT(sceneMRT);
  const colorTex = scenePass.getTextureNode('output');
  const emissiveTex = scenePass.getTextureNode('emissive');

  const sceneHighlights = max(colorTex.rgb.sub(knobs.highlightKnee), vec3(0)).mul(knobs.highlightBloom);
  const glow = bloom(vec4(emissiveTex.rgb.add(sceneHighlights), 1), 1, 0.5, 0);
  glow.strength = knobs.bloomStrength;
  glow.radius = knobs.bloomRadius;
  glow.threshold = knobs.bloomThreshold;

  let hdr: Vec3Node = colorTex.rgb;
  const aoTier = AO_TIERS[quality.tier];
  // @types/three marks normalNode required; null makes GTAO reconstruct normals from depth.
  const aoPass = aoTier ? ao(scenePass.getTextureNode('depth'), null as unknown as Node, camera) : null;
  if (aoPass && aoTier) {
    aoPass.resolutionScale = aoTier.resolutionScale;
    aoPass.samples.value = aoTier.samples;
    aoPass.radius.value = 0.6;
    const aoWeight = knobs.aoStrength.mul(mix(knobs.characterAo, float(1), emissiveTex.a));
    hdr = hdr.mul(mix(float(1), aoPass.getTextureNode().r, aoWeight));
  }
  hdr = hdr.add(glow.rgb);

  const warmShift = vec3(0.04, 0.016, -0.028);
  const tealShift = vec3(-0.03, 0.008, 0.032);
  const grade = Fn(() => {
    let c: Vec3Node = renderOutput(vec4(hdr, 1)).rgb;
    const lum = luminance(c);
    const highlights = smoothstep(0.4, 0.95, lum);
    const shadows = float(1).sub(smoothstep(0.04, 0.5, lum));
    c = c.add(warmShift.mul(highlights.mul(knobs.warmHighlights)));
    c = c.add(tealShift.mul(shadows.mul(knobs.tealShadows)));
    const s = clamp(c, vec3(0), vec3(1));
    c = mix(c, s.mul(s).mul(vec3(3).sub(s.mul(2))), knobs.contrast);
    c = mix(vec3(luminance(c)), c, knobs.saturation);
    const aspect = screenSize.x.div(screenSize.y);
    const d = length(uv().sub(0.5).mul(vec2(aspect, 1))).div(length(vec2(aspect, 1).mul(0.5)));
    c = c.mul(float(1).sub(smoothstep(0.55, 1.25, d).mul(knobs.vignette)));
    return vec4(clamp(c, vec3(0), vec3(1)), 1);
  });

  const pipeline = new RenderPipeline(renderer, grade());
  pipeline.outputColorTransform = false;

  return {
    pipeline,
    knobs,
    render: () => pipeline.render(),
    dispose: () => {
      pipeline.dispose();
      scenePass.dispose();
      glow.dispose();
      aoPass?.dispose();
    },
  };
}
