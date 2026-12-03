import numpy as np

from fitting import normalize, smoothstep
from piece import FOLLOW, PANEL_B, PANEL_F, RIGID, SIDE_L, Piece, grid, mirror_x, resample

UP = np.array([0.0, 0.0, 1.0])
FRONT = np.array([0.0, -1.0, 0.0])
LEFT = np.array([1.0, 0.0, 0.0])


def direction(theta):
    theta = np.asarray(theta, float)
    return np.stack([np.sin(theta), -np.cos(theta), np.zeros_like(theta)], -1)


class Landmarks:
    def __init__(self, body):
        J = body.J
        self.J = J
        self.H = body.H
        self.waist = J['spine_01'][2]
        self.hip = J['pelvis'][2]
        self.knee = J['calf_l'][2]
        self.ankle = J['foot_l'][2]
        self.shoulder = J['upperarm_l'][2]
        self.neck = J['neck_01'][2]
        self.chest = J['spine_03'][2]
        self.cy = float(np.mean([J['pelvis'][1], J['spine_01'][1], J['spine_02'][1]]))
        self.sash_lo = self.waist - 0.075
        self.sash_hi = self.waist + 0.055
        self.slit = self.hip - 0.035
        self.seat = self.hip - 0.07


class Skirt:
    def __init__(self, body, lm, n=72):
        self.body, self.lm = body, lm
        self.theta = np.linspace(-np.pi, np.pi, n, endpoint=False)
        self.cache = {}
        zs = np.linspace(lm.seat - 0.06, lm.hip + 0.03, 6)
        self.hip = np.max([self.hull(z) for z in zs], axis=0)

    def hull(self, z):
        key = round(float(z), 4)
        if key not in self.cache:
            r, _, _ = self.body.ring(np.array([0.0, self.lm.cy, z]), UP, FRONT, self.theta, keep=lambda p: np.abs(p[:, 0]) < 0.3)
            self.cache[key] = r
        return self.cache[key]

    def radius(self, z, theta):
        base = np.interp(theta, self.theta, self.hull(z), period=2 * np.pi)
        hipr = np.interp(theta, self.theta, self.hip, period=2 * np.pi)
        below = z < self.lm.seat
        blend = smoothstep(self.lm.seat + 0.05, self.lm.seat - 0.02, z)
        return np.where(below, np.maximum(base, hipr), base * (1 - blend) + np.maximum(base, hipr) * blend)

    def surface(self, z_top, hem_front, hem_back, theta_rows, offset, flare, rows):
        s = np.linspace(0, 1, rows) ** 1.15
        P = []
        T = []
        for i, si in enumerate(s):
            th = theta_rows(si)
            hem = hem_front + (hem_back - hem_front) * (1 - np.cos(th)) / 2
            z = z_top + (hem - z_top) * si
            r = np.array([self.radius(zj, tj) for zj, tj in zip(z, th)])
            t = np.clip((self.lm.seat - z) / (self.lm.seat - hem), 0, 1)
            fl = np.where(np.cos(th) > 0, flare[0] * np.cos(th) ** 2, flare[2] * np.cos(th) ** 2) + flare[1] * np.sin(th) ** 2
            r = r + offset + fl * t ** 1.35
            P.append(np.array([0.0, self.lm.cy, 0.0]) + direction(th) * r[:, None] + np.stack([np.zeros_like(z), np.zeros_like(z), z], 1))
            T.append(t)
        return np.array(P), np.array(T)


def fold_field(theta, t, k=16, seed=0):
    rng = np.random.default_rng(seed)
    ph = rng.uniform(0, 2 * np.pi, 3)
    a = np.sin(k * theta + ph[0] + 0.6 * np.sin(3 * theta + ph[2]))
    b = np.sin((k // 2 + 1) * theta + ph[1])
    f = 0.72 * a + 0.28 * b
    f = np.sign(f) * np.abs(f) ** 0.8
    return f * t ** 1.2


def apply_folds(piece, lm, amp, k, seed, top=None):
    V = piece.V
    rel = V - np.array([0.0, lm.cy, 0.0])
    th = np.arctan2(rel[:, 0], -rel[:, 1])
    radial = normalize(rel * np.array([1, 1, 0]))
    t = np.clip((lm.seat - V[:, 2]) / (lm.seat - (top if top is not None else 0.1)), 0, 1)
    V += radial * (amp * fold_field(th, t, k, seed))[:, None]


def panel_ramp(lm, z):
    return smoothstep(lm.slit + 0.04, lm.slit - 0.32, z)


def hem_rim(P, lm, t, axis_rows=True):
    rel = P[-1] - np.array([0.0, lm.cy, P[-1][0, 2]])
    radial = normalize(rel * np.array([1, 1, 0]))
    rim = P[-1] - radial * t + np.array([0, 0, 0.004])
    return np.concatenate([P, rim[None]], 0)


def robe_skirt(body, lm, sk):
    theta_s = np.radians(93)
    pieces = []
    for name, lo, hi, bind in (('robe_skirt_f', 0.0, theta_s, PANEL_F), ('robe_skirt_b', theta_s, np.pi, PANEL_B)):
        cols = 12
        P, T = sk.surface(lm.sash_hi - 0.02, lm.ankle + 0.06, lm.ankle + 0.03, lambda s, lo=lo, hi=hi: np.linspace(lo, hi, cols), 0.018, (0.06, 0.11, 0.12), 15)
        P = hem_rim(P, lm, 0.006)
        p = grid(name, P, 'robe_celadon', bind=bind, ramp=panel_ramp(lm, P[..., 2]))
        p.trims.append(('hem', P[-2]))
        p.orient(body)
        p.mirror_half = True
        pieces.append(p)
    return pieces


def coat_skirt(body, lm, sk):
    theta_s = np.radians(93)
    pieces = []
    for name, lo_fn, hi, bind in (
        ('coat_skirt_f', lambda s: np.radians(9 + 13 * s), theta_s, PANEL_F),
        ('coat_skirt_b', lambda s: theta_s, np.pi, PANEL_B),
    ):
        cols = 11
        P, T = sk.surface(lm.sash_hi - 0.03, lm.knee - 0.1, lm.knee - 0.14, lambda s, lo_fn=lo_fn, hi=hi: np.linspace(lo_fn(s), hi, cols), 0.034, (0.05, 0.1, 0.11), 11)
        P = hem_rim(P, lm, 0.007)
        if name == 'coat_skirt_f':
            rel = P[:, 0] - np.array([0.0, lm.cy, 0.0])
            radial = normalize(rel * np.array([1, 1, 0]))
            P = np.concatenate([(P[:, 0] - radial * 0.007)[:, None], P], 1)
        p = grid(name, P, 'coat_teal', bind=bind, ramp=panel_ramp(lm, P[..., 2]))
        p.trims.append(('hem', P[-2]))
        if name == 'coat_skirt_f':
            p.trims.append(('edge', P[:, 1]))
        p.orient(body)
        p.mirror_half = True
        pieces.append(p)
    return pieces


def sash(body, lm, sk):
    cols = 16
    th = np.linspace(0, np.pi, cols)
    zs = np.array([lm.sash_lo - 0.004, lm.sash_lo, lm.sash_lo + 0.012, (lm.sash_lo + lm.sash_hi) / 2, lm.sash_hi - 0.012, lm.sash_hi, lm.sash_hi + 0.004])
    front_rise = 0.012 * np.cos(th) ** 2
    base = np.max([sk.radius(z, th) for z in np.linspace(lm.sash_lo, lm.sash_hi, 5)], axis=0)
    bulge = np.array([0.0, 0.0, 0.003, 0.005, 0.003, 0.0, 0.0])
    inset = np.array([-0.006, 0.0, 0.0, 0.0, 0.0, 0.0, -0.006])
    rows = []
    for z, b, d in zip(zs, bulge, inset):
        r = base + 0.052 + b + d
        rows.append(np.array([0.0, lm.cy, 0.0]) + direction(th) * r[:, None] + np.stack([np.zeros(cols), np.zeros(cols), z + front_rise], 1))
    P = np.array(rows)
    p = grid('sash', P, 'brocade')
    p.surf[:] = 0
    from piece import SURF
    for i, f in enumerate(p.F):
        r = i // (cols - 1)
        p.surf[i] = SURF['gold_trim'] if r in (0, 1, 4, 5) else SURF['brocade']
    p.orient(body)
    p.mirror_half = True
    p.density = 1.4
    return [p]


def leg_rings(body, lm, side, zs, offsets, n, phase=0.0):
    sgn = 1 if side == 'l' else -1
    thigh = lm.J[f'thigh_{side}']
    calf = lm.J[f'calf_{side}']
    foot = lm.J[f'foot_{side}']
    rings = []
    th = np.linspace(0, 2 * np.pi, n, endpoint=False) + phase
    for z, off in zip(zs, offsets):
        if z > calf[2]:
            c = thigh + (calf - thigh) * (thigh[2] - z) / (thigh[2] - calf[2])
        else:
            c = calf + (foot - calf) * (calf[2] - z) / (calf[2] - foot[2])
        c = np.array([c[0], c[1], z])
        r, _, _ = body.ring(c, UP, FRONT, th, keep=lambda p: sgn * p[:, 0] > 0.012)
        rings.append(c + direction(th) * (r + off)[:, None])
    return np.array(rings)


def trousers(body, lm):
    zs = np.array([lm.hip + 0.05, lm.slit, lm.slit - 0.1, lm.slit - 0.2, (lm.slit - 0.2 + lm.knee) / 2, lm.knee + 0.06, lm.knee - 0.02])
    offs = np.array([0.012, 0.018, 0.026, 0.028, 0.026, 0.018, 0.008])
    P = leg_rings(body, lm, 'l', zs, offs, 14)
    p = grid('trousers', P, 'trousers', closed=True)
    p.orient(body)
    p.density = 0.6
    return [p]


def leg_wraps(body, lm):
    top = lm.knee - 0.035
    bottom = lm.ankle + 0.07
    bands = 7
    pitch = (top - bottom) / bands
    n = 12
    rows = []
    th = np.linspace(0, 2 * np.pi, n, endpoint=False)
    zs, offs = [], []
    for k in range(bands):
        z0 = bottom + k * pitch
        tilt = 0.012 * np.sin(th + 0.9 * k)
        zs.append((z0, z0 + pitch * 1.06, tilt))
    base = leg_rings(body, lm, 'l', [b + 0.0 for b, _, _ in zs] + [top + 0.01], [0.0] * (bands + 1), n)
    centers = base.mean(1)
    radial = base - centers[:, None]
    for k, (z0, z1, tilt) in enumerate(zs):
        lo = centers[k] + radial[k] * 1.0 + normalize(radial[k]) * 0.017
        hi = centers[k + 1] + radial[k + 1] * 1.0 + normalize(radial[k + 1]) * 0.011
        lo[:, 2] = z0 + tilt
        hi[:, 2] = z1 + tilt
        rows += [lo, hi]
    P = np.array(rows)
    p = grid('leg_wrap', P, 'wrap_cloth', closed=True)
    p.orient(body)
    p.density = 0.8
    return [p]


def boots(body, lm):
    foot = lm.J['foot_l']
    ball = lm.J['ball_l']
    heel_y = foot[1] + 0.06
    toe_y = ball[1] - 0.075
    top = lm.ankle + 0.1
    n = 14
    th = np.linspace(0, 2 * np.pi, n, endpoint=False)
    shaft = leg_rings(body, lm, 'l', np.array([top, lm.ankle + 0.05]), np.array([0.016, 0.012]), n)
    rings = [shaft[0], shaft[1]]
    xs = foot[0]
    steps = np.linspace(0, 1, 6)
    for s in steps:
        y = heel_y + (toe_y - heel_y) * s
        c = np.array([xs + 0.004 * s, y, 0.045])
        r, _, _ = body.ring(c, FRONT, UP, th, keep=lambda p: (p[:, 0] > 0.0) & (p[:, 2] < 0.16))
        pts = c + (np.cos(th)[:, None] * UP + np.sin(th)[:, None] * np.cross(-FRONT, UP)) * (r + 0.009)[:, None]
        pts[:, 2] = np.maximum(pts[:, 2], 0.0)
        rings.append(pts)
    p = None
    return []


def build(body):
    lm = Landmarks(body)
    sk = Skirt(body, lm)
    pieces = []
    pieces += robe_skirt(body, lm, sk)
    pieces += coat_skirt(body, lm, sk)
    pieces += sash(body, lm, sk)
    pieces += trousers(body, lm)
    pieces += leg_wraps(body, lm)
    return lm, pieces
