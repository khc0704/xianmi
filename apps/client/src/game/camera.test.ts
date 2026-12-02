import { describe, expect, it } from 'vitest';
import { Vector3 } from 'three/webgpu';
import { RIG, createFollowCamera, framingFor } from './camera';

const DEG = Math.PI / 180;

function bodyFraction(widthPx: number, heightPx: number, distanceScale = 1): number {
  const { vfov, distance } = framingFor(widthPx, heightPx);
  const visible = 2 * distance * distanceScale * Math.tan((vfov * DEG) / 2);
  return (RIG.bodyHeight * Math.cos(RIG.pitch)) / visible;
}

function settle(cam: ReturnType<typeof createFollowCamera>, seconds: number, hint = {}) {
  const target = new Vector3();
  for (let t = 0; t < seconds; t += 1 / 60) {
    cam.update(1 / 60, target, { velocityX: 0, velocityZ: 0, flight01: 0, ...hint });
  }
}

function distanceOf(cam: ReturnType<typeof createFollowCamera>): number {
  return cam.camera.position.distanceTo(cam.lookAt);
}

describe('framingFor', () => {
  it('puts the cultivator at about a tenth of a desktop screen', () => {
    for (const [w, h] of [
      [1280, 720],
      [1920, 1080],
      [2560, 1440],
    ] as const) {
      const f = bodyFraction(w, h);
      expect(f).toBeGreaterThan(0.09);
      expect(f).toBeLessThan(0.11);
    }
  });

  it('frames phones a little closer than desktop', () => {
    const desktop = bodyFraction(1280, 720);
    const phoneLandscape = bodyFraction(844, 390);
    expect(phoneLandscape).toBeGreaterThan(desktop);
    const portraitPx = bodyFraction(390, 844) * 844;
    expect(portraitPx).toBeGreaterThan(desktop * 390);
  });

  it('keeps a usable width in portrait', () => {
    const { vfov, distance } = framingFor(390, 844);
    const width = 2 * distance * Math.tan((vfov * DEG) / 2) * (390 / 844);
    expect(width).toBeGreaterThanOrEqual(RIG.minVisibleWidth - 1e-6);
  });

  it('stays inside the distance clamps for odd viewports', () => {
    for (const [w, h] of [
      [1, 1],
      [4000, 300],
      [300, 4000],
    ] as const) {
      const { distance } = framingFor(w, h);
      expect(distance).toBeGreaterThanOrEqual(RIG.minDistance);
      expect(distance).toBeLessThanOrEqual(RIG.maxDistance);
    }
  });
});

describe('createFollowCamera', () => {
  it('looks down at the configured pitch', () => {
    const cam = createFollowCamera(16 / 9);
    cam.setViewport(1280, 720);
    settle(cam, 2);
    const d = cam.camera.position.clone().sub(cam.lookAt);
    expect(Math.atan2(d.y, Math.hypot(d.x, d.z))).toBeCloseTo(RIG.pitch, 3);
    expect(distanceOf(cam)).toBeCloseTo(framingFor(1280, 720).distance, 2);
  });

  it('eases in when engaged and back out after the hold', () => {
    const cam = createFollowCamera(16 / 9);
    cam.setViewport(1280, 720);
    settle(cam, 1);
    const base = distanceOf(cam);
    settle(cam, 6, { combat01: 1 });
    expect(distanceOf(cam)).toBeCloseTo(base * RIG.combatZoom, 2);
    settle(cam, RIG.combatHold * 0.5);
    expect(distanceOf(cam)).toBeCloseTo(base * RIG.combatZoom, 2);
    settle(cam, 12);
    expect(distanceOf(cam)).toBeCloseTo(base, 2);
  });

  it('wheel zoom stays inside its clamps', () => {
    const cam = createFollowCamera(16 / 9);
    cam.zoomBy(100);
    expect(cam.zoom).toBeCloseTo(RIG.zoomMax);
    cam.zoomBy(-100);
    expect(cam.zoom).toBeCloseTo(RIG.zoomMin);
    cam.zoomBy(Number.NaN);
    expect(cam.zoom).toBeCloseTo(RIG.zoomMin);
  });

  it('pulls back in flight', () => {
    const cam = createFollowCamera(16 / 9);
    cam.setViewport(1280, 720);
    settle(cam, 1);
    const ground = distanceOf(cam);
    settle(cam, 4, { flight01: 1 });
    expect(distanceOf(cam)).toBeCloseTo(ground * RIG.flightPull, 1);
  });

  it('leans a small, capped distance toward aim and movement', () => {
    const cam = createFollowCamera(16 / 9);
    cam.setViewport(1280, 720);
    settle(cam, 3, { aimX: 1, aimZ: 0 });
    expect(cam.focus.x).toBeCloseTo(RIG.aimAheadGround, 1);
    settle(cam, 3, { aimX: 1, aimZ: 0, velocityX: 30 });
    expect(cam.focus.x).toBeCloseTo(RIG.aheadMaxGround, 1);
    settle(cam, 3, { aimX: 50, aimZ: 50 });
    expect(Math.hypot(cam.focus.x, cam.focus.z)).toBeLessThanOrEqual(RIG.aheadMaxGround + 1e-3);
  });

  it('keeps shake finite and lets it decay', () => {
    const cam = createFollowCamera(16 / 9);
    cam.setViewport(1280, 720);
    settle(cam, 1);
    const rest = cam.camera.position.clone();
    cam.shake(1, 0.3);
    settle(cam, 0.1);
    expect(Number.isFinite(cam.camera.position.x)).toBe(true);
    settle(cam, 0.5);
    expect(cam.camera.position.distanceTo(rest)).toBeLessThan(1e-3);
  });
});
