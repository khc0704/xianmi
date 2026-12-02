// Renderer + post-processing. Owner: technical artist (render team).
// CONTRACT: `createRenderer` signature and the `Gfx` interface are consumed by main.ts and game/.
import { WebGPURenderer, type Camera, type Scene } from 'three/webgpu';
import type { QualitySettings } from '../platform/quality';

export interface Gfx {
  readonly renderer: WebGPURenderer;
  /** Which GPU backend ended up active (WebGPU, or the automatic WebGL2 fallback). */
  readonly backend: 'webgpu' | 'webgl2';
  /** Render one frame of the scene through the full (post-)processing chain. */
  render(): void;
  resize(width: number, height: number): void;
}

export interface CreateRendererOptions {
  container: HTMLElement;
  quality: QualitySettings;
  scene: Scene;
  camera: Camera;
}

/** STUB — plain forward render, no ink-wash post-processing yet. */
export async function createRenderer(opts: CreateRendererOptions): Promise<Gfx> {
  const { container, quality, scene, camera } = opts;
  // `?backend=webgl2` forces the WebGL2 fallback (debugging, headless screenshots, old devices).
  const forceWebGL = new URLSearchParams(location.search).get('backend') === 'webgl2';
  const renderer = new WebGPURenderer({ antialias: quality.antialias, forceWebGL });
  renderer.setPixelRatio(quality.pixelRatio);
  renderer.setSize(container.clientWidth, container.clientHeight);
  container.appendChild(renderer.domElement);
  await renderer.init();

  const backend = (renderer.backend as { isWebGPUBackend?: boolean }).isWebGPUBackend
    ? 'webgpu'
    : 'webgl2';

  return {
    renderer,
    backend,
    render: () => renderer.render(scene, camera),
    resize: (w, h) => renderer.setSize(w, h),
  };
}
