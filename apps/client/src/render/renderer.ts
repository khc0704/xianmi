// Renderer + post-processing. Owner: technical artist (render team).
// CONTRACT: `createRenderer` signature and the `Gfx` interface are consumed by main.ts and game/.
import { NoToneMapping, WebGPURenderer, type Camera, type Scene } from 'three/webgpu';
import type { QualitySettings } from '../platform/quality';
import { renderState } from './context';
import { createInkPost, type InkPost, type InkPostKnobs } from './ink-post';

export interface Gfx {
  readonly renderer: WebGPURenderer;
  /** Which GPU backend ended up active (WebGPU, or the automatic WebGL2 fallback). */
  readonly backend: 'webgpu' | 'webgl2';
  /** Render one frame of the scene through the full (post-)processing chain. */
  render(): void;
  resize(width: number, height: number): void;
  /**
   * Optional: live tuning knobs of the ink post chain (null when post-processing is off).
   * Each knob is a TSL uniform — set `.value` at runtime, e.g. `gfx.ink.outlineWidth.value = 2`.
   */
  readonly ink?: InkPostKnobs | null;
}

export interface CreateRendererOptions {
  container: HTMLElement;
  quality: QualitySettings;
  scene: Scene;
  camera: Camera;
}

/**
 * WebGPU renderer (automatic WebGL2 fallback) + ink-wash post chain when `quality.postProcessing`.
 * Must be called before buildScenery / createCultivator: it records whether materials need to write
 * the outline buffer (render/context.ts).
 */
export async function createRenderer(opts: CreateRendererOptions): Promise<Gfx> {
  const { container, quality, scene, camera } = opts;
  renderState.mrt = quality.postProcessing;

  // `?backend=webgl2` forces the WebGL2 fallback (debugging, headless screenshots, old devices).
  const forceWebGL = new URLSearchParams(location.search).get('backend') === 'webgl2';
  const renderer = new WebGPURenderer({
    // With the post chain, MSAA happens on the scene render target; the canvas itself needs none.
    antialias: quality.antialias,
    forceWebGL,
    powerPreference: 'high-performance',
  });
  renderer.toneMapping = NoToneMapping; // palette colours are final, never tone-mapped
  renderer.setPixelRatio(quality.pixelRatio);
  renderer.setSize(container.clientWidth, container.clientHeight);
  container.appendChild(renderer.domElement);
  await renderer.init();

  const backend = (renderer.backend as { isWebGPUBackend?: boolean }).isWebGPUBackend
    ? 'webgpu'
    : 'webgl2';

  let post: InkPost | null = null;
  if (quality.postProcessing) post = createInkPost(renderer, scene, camera, quality);

  return {
    renderer,
    backend,
    ink: post?.knobs ?? null,
    render: () => {
      if (post) post.render();
      else renderer.render(scene, camera);
    },
    resize: (w, h) => renderer.setSize(w, h),
  };
}
