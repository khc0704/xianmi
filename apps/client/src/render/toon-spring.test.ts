import { describe, expect, it } from 'vitest';
import { Bone, Group, Vector3 } from 'three/webgpu';
import { PONYTAIL, SpringChain } from './toon-spring';

function rig() {
  const root = new Group();
  const hair = new Bone();
  hair.position.set(0, 1.8, -0.1);
  const links = [1, 2, 3].map(() => new Bone());
  links[0]!.position.set(0, -0.15, -0.02);
  links[1]!.position.set(0, -0.15, -0.01);
  links[2]!.position.set(0, -0.15, 0);
  root.add(hair);
  hair.add(links[0]!);
  links[0]!.add(links[1]!);
  links[1]!.add(links[2]!);
  root.updateMatrixWorld(true);
  return { root, links, chain: new SpringChain(links) };
}

const tip = (b: Bone) => new Vector3(0, -0.15, 0).applyMatrix4(b.matrixWorld);

function run(fps: number, seconds: number, speed: number) {
  const { root, links, chain } = rig();
  chain.update(0);
  const dt = 1 / fps;
  for (let t = 0; t < seconds; t += dt) {
    root.position.x += speed * dt;
    root.updateMatrixWorld(true);
    chain.update(dt);
  }
  const end = tip(links[2]!);
  return { lag: root.position.x - end.x, end, links };
}

describe('SpringChain', () => {
  it('rests on the authored shape when nothing moves', () => {
    const { lag, end } = run(60, 2, 0);
    expect(Math.abs(lag)).toBeLessThan(1e-3);
    expect(end.y).toBeLessThan(1.8 - 0.4);
  });

  it('streams back while running, about the same at 20, 60 and 144 fps', () => {
    const lags = [20, 60, 144].map((fps) => run(fps, 3, 5.9).lag);
    expect(lags[1]).toBeGreaterThan(0.08);
    expect(Math.max(...lags) - Math.min(...lags)).toBeLessThan(0.03);
  });

  it('settles back to rest after stopping', () => {
    const { root, links, chain } = rig();
    chain.update(0);
    for (let t = 0; t < 4; t += 1 / 60) {
      if (t < 1) root.position.x += 5.9 / 60;
      root.updateMatrixWorld(true);
      chain.update(1 / 60);
    }
    expect(Math.abs(root.position.x - tip(links[2]!).x)).toBeLessThan(0.01);
  });

  it('holds its pose while paused (dt = 0)', () => {
    const { root, links, chain } = rig();
    chain.update(0);
    for (let i = 0; i < 30; i++) {
      root.position.x += 5.9 / 60;
      root.updateMatrixWorld(true);
      chain.update(1 / 60);
    }
    const swung = tip(links[2]!).clone();
    chain.update(0);
    expect(tip(links[2]!).distanceTo(swung)).toBeLessThan(1e-6);
  });

  it('never swings past the angle limit or produces NaN, even on a dash', () => {
    const { links } = run(30, 1, 40);
    for (const b of links) {
      expect(Number.isFinite(b.quaternion.w)).toBe(true);
      const angle = 2 * Math.acos(Math.min(1, Math.abs(b.quaternion.w)));
      expect(angle).toBeLessThanOrEqual(PONYTAIL.maxAngle + 1e-3);
    }
  });
});
