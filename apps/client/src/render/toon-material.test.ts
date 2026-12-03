import { afterEach, describe, expect, it } from 'vitest';
import { renderState } from './context';
import { createToonMaterial, createToonOutlineMaterial } from './toon-material';

const mrtOf = (m: object) => (m as { mrtNode: unknown }).mrtNode;

describe('toon materials', () => {
  afterEach(() => {
    renderState.postMRT = false;
  });

  it('leave the fragment output alone without post-processing (low tier)', () => {
    renderState.postMRT = false;
    expect(mrtOf(createToonMaterial([]))).toBeNull();
    expect(mrtOf(createToonOutlineMaterial([]))).toBeNull();
  });

  it('write the AO opt-out into the post MRT when post-processing is on', () => {
    renderState.postMRT = true;
    expect(mrtOf(createToonMaterial([]))).not.toBeNull();
    expect(mrtOf(createToonOutlineMaterial([]))).not.toBeNull();
  });
});
