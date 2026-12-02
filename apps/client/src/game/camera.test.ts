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
  it('puts the cultivator at 12–14% of a desktop screen', () => {
    for (const [w, h] of [
      [1280, 720],
      [1920, 1080],
      [2560, 1440],
    ] as const) {
      const f = bodyFraction(w, h);
      expect(f).toBeGreaterThan(0.12);
      expect(f).toBeLessThan(0.14);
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

  it('never goes wide-angle', () => {
    for (const [w, h] of [
      [1280, 720],
      [844, 390],
      [390, 844],
      [300, 1000],
    ] as const) {
      expect(framingFor(w, h).vfov).toBeLessThanOrEqual(40);
      expect(framingFor(w, h).vfov).toBeGreaterThanOrEqual(35);
    }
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
  it('keeps yaw and pitch fixed in every state', () => {
    const cam = createFollowCamera(16 / 9);
    cam.setViewport(1280, 720);
    const forward = new Vector3();
    const expectFixed = () => {
      forward.set(0, 0, -1).applyQuaternion(cam.camera.quaternion);
      expect(Math.asin(-forward.y)).toBeCloseTo(RIG.pitch, 9);
      expect(Math.atan2(-forward.x, -forward.z)).toBeCloseTo(RIG.yaw, 9);
      expect(cam.pitch).toBe(RIG.pitch);
      expect(cam.yaw).toBe(RIG.yaw);
    };
    const target = new Vector3();
    const states = [
      { velocityX: 0, velocityZ: 0, flight01: 0 },
      { velocityX: 9, velocityZ: -4, flight01: 0, aimX: 1, aimZ: 0.3 },
      { velocityX: 0, velocityZ: 0, flight01: 0, combat01: 1 },
      { velocityX: 12, velocityZ: 12, flight01: 1 },
      { velocityX: 0, velocityZ: 0, flight01: 0.5, combat01: 1, aimX: -1, aimZ: -1 },
    ];
    for (const zoomSteps of [0, 10, -20]) {
      cam.zoomBy(zoomSteps);
      for (const hint of states) {
        cam.shake(1.5, 0.4);
        for (let i = 0; i < 90; i++) {
          target.set(i * 0.1, hint.flight01 * 6, -i * 0.05);
          cam.update(1 / 60, target, hint);
          expectFixed();
        }
      }
    }
    cam.setViewport(390, 844);
    cam.update(1 / 60, target);
    expectFixed();
  });

  it('starts at the framed distance', () => {
    const cam = createFollowCamera(16 / 9);
    cam.setViewport(1280, 720);
    settle(cam, 2);
    expect(distanceOf(cam)).toBeCloseTo(framingFor(1280, 720).distance, 2);
  });

  it('clamps the combined distance scale', () => {
    const cam = createFollowCamera(16 / 9);
    cam.setViewport(1280, 720);
    settle(cam, 1);
    const base = distanceOf(cam);
    cam.zoomBy(-100);
    settle(cam, 8, { combat01: 1 });
    expect(distanceOf(cam) / base).toBeCloseTo(RIG.distanceMin, 2);
    cam.zoomBy(100);
    settle(cam, 8, { flight01: 1 });
    expect(distanceOf(cam) / base).toBeCloseTo(RIG.distanceMaxFlight, 2);
    settle(cam, 8);
    expect(distanceOf(cam) / base).toBeCloseTo(RIG.distanceMax, 2);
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

  it('frames the player below centre with room ahead', () => {
    for (const [w, h] of [
      [1280, 720],
      [1920, 1080],
      [844, 390],
      [390, 844],
    ] as const) {
      for (const combat01 of [0, 1]) {
        const cam = createFollowCamera(w / h);
        cam.setViewport(w, h);
        settle(cam, 8, { combat01 });
        cam.camera.updateMatrixWorld();
        const chest = new Vector3(0, RIG.lookHeight, 0).project(cam.camera);
        expect(chest.y).toBeCloseTo(-RIG.playerDrop, 2);
        const inklingBar10mNorth = new Vector3(0, 1.45, -10).project(cam.camera);
        const golemBar8mNorth = new Vector3(0, 3.55, -8).project(cam.camera);
        const golemFeet10mNorth = new Vector3(0, 0, -10).project(cam.camera);
        const points = { inklingBar10mNorth, golemBar8mNorth, golemFeet10mNorth };
        for (const [name, n] of Object.entries(points)) {
          expect(n.y, `${w}x${h} combat ${combat01} ${name}`).toBeLessThan(1);
        }
      }
    }
  });

  it('leans a small, capped distance toward aim and movement', () => {
    const cam = createFollowCamera(16 / 9);
    cam.setViewport(1280, 720);
    settle(cam, 3);
    const rest = cam.focus.clone();
    settle(cam, 3, { aimX: 1, aimZ: 0 });
    expect(cam.focus.x - rest.x).toBeCloseTo(RIG.aimAheadGround, 1);
    settle(cam, 3, { aimX: 1, aimZ: 0, velocityX: 30 });
    expect(cam.focus.x - rest.x).toBeCloseTo(RIG.aheadMaxGround, 1);
    settle(cam, 3, { aimX: 50, aimZ: 50 });
    expect(cam.focus.distanceTo(rest)).toBeLessThanOrEqual(RIG.aheadMaxGround + 1e-3);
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
