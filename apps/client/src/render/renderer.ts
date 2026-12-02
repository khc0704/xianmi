// Renderer + post-processing. Owner: technical artist (render team).
// CONTRACT: `createRenderer` signature and the `Gfx` interface are consumed by main.ts and game/.
import { ACESFilmicToneMapping, PCFSoftShadowMap, WebGPURenderer, type Camera, type Scene } from 'three/webgpu';
import type { QualitySettings } from '../platform/quality';
import { renderState } from './context';
import { createPost, type Post, type PostKnobs } from './post';

export interface Gfx {
  readonly renderer: WebGPURenderer;
  /** Which GPU backend ended up active (WebGPU, or the automatic WebGL2 fallback). */
  readonly backend: 'webgpu' | 'webgl2';
  /** Render one frame of the scene through the full (post-)processing chain. */
  render(): void;
  resize(width: number, height: number): void;
  /** Post tuning uniforms (bloom, grading, AO); null when post-processing is off. */
  readonly post?: PostKnobs | null;
}

export interface CreateRendererOptions {
  container: HTMLElement;
  quality: QualitySettings;
  scene: Scene;
  camera: Camera;
}

/** Call before buildScenery / createCultivator: materials read renderState when built. */
export async function createRenderer(opts: CreateRendererOptions): Promise<Gfx> {
  const { container, quality, scene, camera } = opts;
  renderState.postMRT = quality.postProcessing;
  renderState.tier = quality.tier;

  // `?backend=webgl2` forces the WebGL2 fallback (debugging, headless screenshots, old devices).
  const forceWebGL = new URLSearchParams(location.search).get('backend') === 'webgl2';
  const renderer = new WebGPURenderer({
    antialias: quality.antialias,
    forceWebGL,
    powerPreference: 'high-performance',
  });
  renderer.toneMapping = ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.0;
  renderer.shadowMap.enabled = quality.tier !== 'low';
  renderer.shadowMap.type = PCFSoftShadowMap;
  renderer.setPixelRatio(quality.pixelRatio);
  renderer.setSize(container.clientWidth, container.clientHeight);
  container.appendChild(renderer.domElement);
  await renderer.init();
  renderState.renderer = renderer;

  const backend = (renderer.backend as { isWebGPUBackend?: boolean }).isWebGPUBackend
    ? 'webgpu'
    : 'webgl2';

  const post: Post | null = quality.postProcessing ? createPost(renderer, scene, camera, quality) : null;

  return {
    renderer,
    backend,
    post: post?.knobs ?? null,
    render: () => {
      if (post) post.render();
      else renderer.render(scene, camera);
    },
    resize: (w, h) => renderer.setSize(w, h),
  };
}
