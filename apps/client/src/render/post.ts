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
}

export interface Post {
  readonly pipeline: RenderPipeline;
  readonly knobs: PostKnobs;
  render(): void;
  dispose(): void;
}

export function createPost(renderer: WebGPURenderer, scene: Scene, camera: Camera, quality: QualitySettings): Post {
  const knobs: PostKnobs = {
    bloomStrength: uniform(1.15),
    bloomRadius: uniform(0.55),
    bloomThreshold: uniform(0.05),
    warmHighlights: uniform(0.5),
    tealShadows: uniform(0.6),
    saturation: uniform(1.08),
    vignette: uniform(0.22),
    aoStrength: uniform(0.75),
  };

  const scenePass = pass(scene, camera);
  const sceneMRT = mrt({ output, emissive: vec4(emissive, float(1)) });
  sceneMRT.setBlendMode('emissive', new BlendMode(MaterialBlending));
  scenePass.setMRT(sceneMRT);
  const colorTex = scenePass.getTextureNode('output');
  const emissiveTex = scenePass.getTextureNode('emissive');

  const glow = bloom(emissiveTex, 1, 0.5, 0);
  glow.strength = knobs.bloomStrength;
  glow.radius = knobs.bloomRadius;
  glow.threshold = knobs.bloomThreshold;

  let hdr: Vec3Node = colorTex.rgb;
  // @types/three marks normalNode required; null makes GTAO reconstruct normals from depth.
  const aoPass = quality.tier === 'high' ? ao(scenePass.getTextureNode('depth'), null as unknown as Node, camera) : null;
  if (aoPass) {
    aoPass.resolutionScale = 0.5;
    aoPass.radius.value = 0.6;
    hdr = hdr.mul(mix(float(1), aoPass.getTextureNode().r, knobs.aoStrength));
  }
  hdr = hdr.add(glow.rgb);

  const warmShift = vec3(0.045, 0.018, -0.03);
  const tealShift = vec3(-0.035, 0.012, 0.03);
  const grade = Fn(() => {
    let c: Vec3Node = renderOutput(vec4(hdr, 1)).rgb;
    const lum = luminance(c);
    const highlights = smoothstep(0.35, 0.75, lum).mul(smoothstep(1.0, 0.8, lum));
    const shadows = smoothstep(0.45, 0.05, lum);
    c = c.add(warmShift.mul(highlights.mul(knobs.warmHighlights)));
    c = c.add(tealShift.mul(shadows.mul(knobs.tealShadows)));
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
