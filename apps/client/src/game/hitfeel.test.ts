import { describe, expect, it } from 'vitest';
import type { CombatEvent } from '@xianmi/shared';
import { HIT_FEEL, HitFeel, HitstopTrack, type ScreenFlashSpec } from './hitfeel';

const FRAME = 1 / 60;

function run(track: HitstopTrack, from: number, to: number, dt = FRAME) {
  const visual: number[] = [];
  let now = from;
  while (now < to - 1e-9) {
    now += dt;
    visual.push(track.advance(now, dt, now));
  }
  return { now, visual };
}

function hit(
  weight: 'light' | 'medium' | 'heavy' | 'burst',
  extra: Partial<CombatEvent> = {},
): CombatEvent {
  return {
    type: 'hit',
    tick: 0,
    attacker: 'p',
    target: 'e',
    skillId: 'sword.basic1',
    damage: 10,
    crit: false,
    element: 'none',
    weight,
    x: 0,
    z: 0,
    dirX: 1,
    dirZ: 0,
    knockback: 0,
    ...extra,
  } as CombatEvent;
}

function recorder() {
  const shakes: Array<[number, number]> = [];
  const flashes: ScreenFlashSpec[] = [];
  return {
    shakes,
    flashes,
    fx: {
      shake: (i: number, d: number) => shakes.push([i, d]),
      screenFlash: (s: ScreenFlashSpec) => flashes.push(s),
    },
  };
}

describe('HitstopTrack', () => {
  it('runs in lockstep with the shared clock when nothing is scheduled', () => {
    const t = new HitstopTrack();
    const { now, visual } = run(t, 0, 0.5);
    expect(visual.at(-1)).toBeCloseTo(now, 9);
    expect(t.lag).toBe(0);
    expect(t.visualDt).toBeCloseTo(FRAME, 9);
  });

  it('freezes at the impact time for the scheduled duration', () => {
    const t = new HitstopTrack();
    t.schedule(0.1, 0.12, 0.1);
    let now = 0;
    const samples: Array<[number, number]> = [];
    for (let i = 0; i < 30; i++) {
      now += FRAME;
      samples.push([now, t.advance(now, FRAME, now)]);
    }
    const frozen = samples.filter(([, v]) => Math.abs(v - 0.1) < 1e-9);
    expect(frozen.length).toBeGreaterThanOrEqual(7);
    expect(samples.every(([, v]) => v <= 0.1 + 1e-9 || v > 0.1)).toBe(true);
    const first = frozen[0]![0];
    const last = frozen.at(-1)![0];
    expect(last - first).toBeCloseTo(0.12, 2);
  });

  it('reports zero visual dt while frozen', () => {
    const t = new HitstopTrack();
    t.schedule(0, 0.1);
    t.advance(FRAME, FRAME, FRAME);
    t.advance(2 * FRAME, FRAME, 2 * FRAME);
    expect(t.frozen).toBe(true);
    expect(t.visualDt).toBe(0);
  });

  it('catches up smoothly after the freeze without overshooting', () => {
    const t = new HitstopTrack();
    t.schedule(0, 0.12);
    const { visual } = run(t, 0, 1);
    for (let i = 1; i < visual.length; i++)
      expect(visual[i]!).toBeGreaterThanOrEqual(visual[i - 1]! - 1e-12);
    const maxStep = Math.max(...visual.slice(1).map((v, i) => v - visual[i]!));
    expect(maxStep).toBeLessThanOrEqual(FRAME * (1 + HIT_FEEL.catchUp.maxExtraRate) + 1e-9);
    expect(t.lag).toBe(0);
  });

  it('never lags further than maxLag, even under chained hits', () => {
    const t = new HitstopTrack();
    let now = 0;
    for (let i = 0; i < 60; i++) {
      t.schedule(now, 0.16);
      now += FRAME;
      t.advance(now, FRAME, now);
      expect(t.lag).toBeLessThanOrEqual(HIT_FEEL.maxLag + 1e-9);
    }
  });

  it('merges hits on the same tick into the longest freeze', () => {
    const t = new HitstopTrack();
    t.schedule(0.05, 0.06);
    t.schedule(0.05, 0.12);
    run(t, 0, 0.16);
    expect(t.frozen).toBe(true);
    expect(t.lag).toBeGreaterThan(0.1);
  });

  it('flashes from the moment the freeze begins', () => {
    const t = new HitstopTrack();
    t.schedule(0.1, 0.1, 0.1);
    t.advance(0.05, 0.05, 0.05);
    expect(t.flash(0.05)).toBe(0);
    t.advance(0.15, 0.1, 0.15);
    expect(t.impactAt).toBeCloseTo(0.1, 9);
    expect(t.flash(0.1)).toBeCloseTo(1, 9);
    expect(t.flash(0.15)).toBeCloseTo(0.5, 9);
    expect(t.flash(0.25)).toBe(0);
  });
});

describe('HitFeel', () => {
  it('freezes both the target and the attacker by the weight table', () => {
    const r = recorder();
    const hf = new HitFeel(r.fx);
    hf.onTick([hit('heavy')], 0.1, 'p');
    let now = 0;
    for (let i = 0; i < 12; i++) {
      now += FRAME;
      hf.advance(now, FRAME, now);
    }
    expect(hf.track('e').lag).toBeGreaterThan(0.05);
    expect(hf.track('p').lag).toBeGreaterThan(0.05);
    expect(hf.visualTime('e', now)).toBeCloseTo(0.1, 6);
  });

  it('fires one shake and one screen flash per tick when the effect time is reached', () => {
    const r = recorder();
    const hf = new HitFeel(r.fx);
    hf.onTick(
      [
        hit('light', { target: 'a' }),
        hit('heavy', { target: 'b', element: 'thunder' }),
        hit('medium', { target: 'c' }),
      ],
      0.2,
      'p',
    );
    hf.advance(0.1, 0.1, 0.1);
    expect(r.shakes).toHaveLength(0);
    hf.advance(0.2, 0.1, 0.2);
    expect(r.shakes).toEqual([
      [HIT_FEEL.weights.heavy.shake, HIT_FEEL.weights.heavy.shakeDuration],
    ]);
    expect(r.flashes).toHaveLength(1);
    expect(r.flashes[0]!.color).toBe(HIT_FEEL.screenFlash.thunder.color);
  });

  it('prefers the hurt vignette over thunder flashes and dims flashes for reduced motion', () => {
    const r = recorder();
    const hf = new HitFeel(r.fx, { reducedMotion: true });
    hf.onTick(
      [hit('burst', { element: 'thunder' }), hit('light', { attacker: 'e', target: 'p' })],
      0,
      'p',
    );
    hf.advance(0, 0, 0);
    expect(r.flashes).toHaveLength(1);
    expect(r.flashes[0]!.vignette).toBe(true);
    expect(r.flashes[0]!.alpha).toBeCloseTo(
      HIT_FEEL.screenFlash.hurt.alpha * HIT_FEEL.reducedMotionFlashScale,
      9,
    );
  });

  it('does not shake the camera for fights the player is not part of', () => {
    const r = recorder();
    const hf = new HitFeel(r.fx);
    hf.onTick([hit('heavy', { attacker: 'x', target: 'y' })], 0, 'p');
    hf.advance(0.1, 0.1, 0.1);
    expect(r.shakes).toHaveLength(0);
    expect(hf.track('y').pending || hf.track('y').lag > 0).toBe(true);
  });

  it('applies a global freeze for heavy hits only', () => {
    const r = recorder();
    const hf = new HitFeel(r.fx);
    hf.onTick([hit('light')], 0, 'p');
    hf.advance(0, 0, 0);
    expect(hf.timeScale).toBe(1);
    hf.onTick([hit('burst')], 0.1, 'p');
    hf.advance(0.1, 0.1, 0.1);
    expect(hf.timeScale).toBe(0);
    hf.advance(0.2, 0.1, 0.2);
    expect(hf.timeScale).toBe(1);
  });

  it('forgets entities and clears pending effects', () => {
    const r = recorder();
    const hf = new HitFeel(r.fx);
    hf.onTick([hit('heavy')], 1, 'p');
    hf.clear();
    hf.advance(2, 1, 2);
    expect(r.shakes).toHaveLength(0);
    expect(hf.visualTime('e', 2)).toBe(2);
  });
});
