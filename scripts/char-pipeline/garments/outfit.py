import numpy as np

from fitting import cast, normalize, relax, smoothstep
from piece import PANEL_B, PANEL_F, SIDE_L, SURF, Piece, grid, half, mirror_cage, rectify_uv, subdivide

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

    def surface(self, z_top, hem_front, hem_back, theta_rows, offset, flare, rows, extra=lambda th, z: 0.0):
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
            off = offset[0] + (offset[1] - offset[0]) * smoothstep(z_top, self.lm.seat, z)
            u = np.clip((self.lm.seat - z) / (self.lm.seat - self.lm.ankle), 0, 1)
            r = r + off + fl * u ** 1.35 + extra(th, z)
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


FOLD_K, FOLD_SEED = 14, 3
VENT = 0.006


def apply_folds(piece, lm, amp):
    V = piece.V
    rel = V - np.array([0.0, lm.cy, 0.0])
    th = np.arctan2(rel[:, 0], -rel[:, 1])
    radial = normalize(rel * np.array([1, 1, 0]))
    u = np.clip((lm.seat - V[:, 2]) / (lm.seat - lm.ankle), 0, 1)
    front = 0.55 + 0.45 * np.sin(th) ** 2 + 0.2 * np.clip(-np.cos(th), 0, None)
    f = fold_field(th, u, FOLD_K, FOLD_SEED) * front
    V += radial * (amp * f)[:, None]
    V[:, 2] -= 0.25 * amp * f * u


def panel_ramp(lm, z):
    return smoothstep(lm.slit + 0.04, lm.slit - 0.32, z)


def hem_rim(P, lm, t, axis_rows=True):
    rel = P[-1] - np.array([0.0, lm.cy, P[-1][0, 2]])
    radial = normalize(rel * np.array([1, 1, 0]))
    rim = P[-1] - radial * t + np.array([0, 0, 0.004])
    return np.concatenate([P, rim[None]], 0)


ROBE_FLARE = (0.07, 0.12, 0.13)


def robe_skirt(body, lm, sk, flare=ROBE_FLARE, binds=(SIDE_L, SIDE_L)):
    theta_s = np.radians(93)
    pieces = []
    for name, lo, hi, bind in (('robe_skirt_f', VENT, theta_s, binds[0]), ('robe_skirt_b', theta_s, np.pi - VENT, binds[1])):
        cols = 12
        P, T = sk.surface(lm.sash_hi - 0.02, lm.ankle + 0.055, lm.ankle + 0.01, lambda s, lo=lo, hi=hi: np.linspace(lo, hi, cols), (0.008, 0.018), flare, 11)
        P = hem_rim(P, lm, 0.006)
        p = grid(name, P, 'robe_celadon', bind=bind, ramp=panel_ramp(lm, P[..., 2]))
        rectify_uv(p)
        p.trims.append(('hem', P[-2]))
        p.orient(body)
        p.mirror_half = True
        p.post = lambda q: apply_folds(q, lm, 0.03)
        pieces.append(p)
    return pieces


def robe_vent_linings(body, lm, sk, flare=ROBE_FLARE, binds=(PANEL_F, PANEL_B)):
    width = np.radians(12)
    pieces = []
    for name, lo, hi, bind in (('robe_lining_f', 0.0, width, binds[0]), ('robe_lining_b', np.pi - width, np.pi, binds[1])):
        P, T = sk.surface(lm.hip, lm.ankle + 0.07, lm.ankle + 0.025, lambda s, lo=lo, hi=hi: np.linspace(lo, hi, 3), (0.003, 0.012), flare, 9)
        p = grid(name, P, 'robe_celadon', bind=bind, ramp=panel_ramp(lm, P[..., 2]))
        rectify_uv(p)
        p.orient(body)
        p.mirror_half = True
        p.post = lambda q: apply_folds(q, lm, 0.03)
        pieces.append(p)
    return pieces


def coat_skirt(body, lm, sk, back_bind=SIDE_L):
    theta_s = np.radians(93)
    pieces = []
    for name, lo_fn, hi, bind in (
        ('coat_skirt_f', lambda s: np.radians(9 + 13 * s), theta_s, SIDE_L),
        ('coat_skirt_b', lambda s: theta_s, np.pi - VENT, back_bind),
    ):
        cols = 11
        hem = lm.knee - 0.12
        bell = lambda th, z: (0.025 + 0.03 * np.sin(th) ** 2) * np.clip((lm.seat - z) / (lm.seat - hem), 0, 1) ** 2
        P, T = sk.surface(lm.sash_hi - 0.03, hem + 0.02, hem - 0.02, lambda s, lo_fn=lo_fn, hi=hi: np.linspace(lo_fn(s), hi, cols), (0.02, 0.036), (0.07, 0.12, 0.13), 9, extra=bell)
        P = hem_rim(P, lm, 0.007)
        if name == 'coat_skirt_f':
            rel = P[:, 0] - np.array([0.0, lm.cy, 0.0])
            radial = normalize(rel * np.array([1, 1, 0]))
            P = np.concatenate([(P[:, 0] - radial * 0.007)[:, None], P], 1)
        p = grid(name, P, 'coat_teal', bind=bind, ramp=panel_ramp(lm, P[..., 2]))
        rectify_uv(p)
        p.trims.append(('hem', P[-2]))
        p.trims.append(('edge', P[:, 1] if name == 'coat_skirt_f' else P[:, -1]))
        p.orient(body)
        p.mirror_half = True
        p.post = lambda q: apply_folds(q, lm, 0.037)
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
        r = base + 0.03 + b + d
        rows.append(np.array([0.0, lm.cy, 0.0]) + direction(th) * r[:, None] + np.stack([np.zeros(cols), np.zeros(cols), z + front_rise], 1))
    P = np.array(rows)
    p = grid('sash', P, 'brocade')
    p.surf[:] = 0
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
    offs = np.array([0.006, 0.01, 0.013, 0.014, 0.013, 0.011, 0.007])
    P = leg_rings(body, lm, 'l', zs, offs, 10)
    p = grid('trousers', P, 'trousers', closed=True)
    p.orient(body)
    p.mirror_half = True
    p.density = 0.6
    return [p]


def leg_wraps(body, lm):
    top = lm.knee - 0.035
    bottom = lm.ankle + 0.07
    bands = 7
    pitch = (top - bottom) / bands
    n = 10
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
    p.mirror_half = True
    p.density = 0.8
    return [p]


def torso_ring(body, lm, z, thetas, offset):
    c = np.array([0.0, lm.cy, z])
    th = np.linspace(-np.pi, np.pi, 96, endpoint=False)
    r, _, _ = body.ring(c, UP, FRONT, th, keep=lambda p: np.abs(p[:, 0]) < 0.21)
    out = []
    for t in thetas:
        rr = np.interp(t, th, r, period=2 * np.pi)
        out.append(c + direction(t) * (rr + offset))
    return np.array(out), (th, r)


def edge_theta(ring, x):
    th, r = ring
    best = np.argmin([abs(np.sin(t) * rr - x) if 0 <= t <= np.pi / 2 else 9 for t, rr in zip(th, r)])
    return th[best]


def surf_pt(body, x, z, side, offset, y=None):
    if side == 'front':
        o, d = (x, -0.6, z), (0, 1, 0)
    elif side == 'back':
        o, d = (x, 0.6, z), (0, -1, 0)
    elif side == 'top':
        o, d = (x, y, z + 0.4), (0, 0, -1)
    else:
        o, d = (0.45, y, z), (-1, 0, 0)
    p, n = cast(body, o, d)
    if p is None:
        return body.snap(np.array([[x, 0.0 if y is None else y, z]]), offset)[0]
    return p + n * offset


def coat_torso(body, lm):
    off = 0.016
    arm = lm.shoulder - 0.085
    zs = [lm.sash_lo + 0.02, (lm.sash_lo + arm - 0.07) / 2 + 0.01, arm - 0.07, arm]
    edge_x = [0.05, 0.062, 0.078, 0.086]
    V, idx = [], {}
    for k, (z, ex) in enumerate(zip(zs, edge_x)):
        _, ring = torso_ring(body, lm, z, [0.0], off)
        te = edge_theta(ring, ex)
        pts, _ = torso_ring(body, lm, z, [te, np.radians(52), np.radians(90), np.radians(132), np.pi], off)
        pts[4, 0] = 0.0
        for name, p in zip(('Fe', 'F1', 'S', 'B1', 'B0'), pts):
            idx[f'{name}{k}'] = len(V)
            V.append(p)
    ya = lm.J['upperarm_l'][1]
    yn = lm.J['neck_01'][1]
    zc = lm.J['clavicle_l'][2]
    extra = {
        'X': surf_pt(body, 0.115, arm + 0.06, 'front', off),
        'FS': surf_pt(body, 0.19, arm + 0.03, 'front', off),
        'T': surf_pt(body, 0.205, lm.shoulder, 'top', off, ya),
        'BS': surf_pt(body, 0.19, arm + 0.03, 'back', off),
        'Y': surf_pt(body, 0.115, arm + 0.06, 'back', off),
        'NS': surf_pt(body, 0.0, zc + 0.04, 'side', off * 0.7, yn),
        'NF': surf_pt(body, 0.062, zc - 0.005, 'front', off),
        'NB0': surf_pt(body, 0.0, zc + 0.045, 'back', off),
    }
    extra['NB0'][0] = 0.0
    for name, p in extra.items():
        idx[name] = len(V)
        V.append(p)
    q = lambda *names: [idx[n] for n in names]
    F = []
    for k in range(3):
        a, b = k, k + 1
        F += [q(f'Fe{a}', f'F1{a}', f'F1{b}', f'Fe{b}'), q(f'F1{a}', f'S{a}', f'S{b}', f'F1{b}'),
              q(f'S{a}', f'B1{a}', f'B1{b}', f'S{b}'), q(f'B1{a}', f'B0{a}', f'B0{b}', f'B1{b}')]
    F += [q('Fe3', 'F13', 'X', 'NF'), q('F13', 'S3', 'FS', 'X'), q('X', 'FS', 'T', 'NS'), q('NF', 'X', 'NS'),
          q('B13', 'B03', 'NB0', 'Y'), q('S3', 'B13', 'Y', 'BS'), q('BS', 'Y', 'NS', 'T'), q('Y', 'NB0', 'NS')]
    V, F = mirror_cage(np.array(V), F)
    V, F = subdivide(V, F, 2)
    V = relax(body, V, F, off, iters=16, center=np.abs(V[:, 0]) < 1e-6, boundary_iters=10)
    V, F = half(V, F)
    p = Piece('coat_torso', V, F, 'coat_teal')
    from accessories import boundary_loops
    from atlas import seam_path
    loops = boundary_loops(V, F)
    arm_loop = [l for l in loops if not (np.abs(V[l, 0]) < 1e-6).any()][0]
    p.armhole = V[arm_loop + arm_loop[:1]]
    low = arm_loop[int(np.argmin(V[arm_loop, 2]))]
    zmin = V[:, 2].min()
    bottom = [i for i in range(len(V)) if V[i, 2] < zmin + 0.004]
    side = min(bottom, key=lambda i: abs(np.arctan2(V[i, 0], -(V[i, 1] - lm.cy)) - np.pi / 2))
    top = arm_loop[int(np.argmax(V[arm_loop, 2]))]
    outer = [i for l in loops if l is not arm_loop for i in l if V[i, 2] > V[top, 2] - 0.06]
    neck = min(outer, key=lambda i: np.linalg.norm(V[i] - V[top]))
    p.seams = seam_path(V, F, low, side) | seam_path(V, F, top, neck)
    p.medallion = (lm.chest * 0.5 + lm.shoulder * 0.5 - 0.005, 0.072)
    p.orient(body)
    p.mirror_half = True
    p.density = 1.5
    return [p]


def robe_bib(body, lm):
    xs = np.linspace(-0.135, 0.135, 13)
    zc = lm.J['clavicle_l'][2]
    rows = 12
    P = []
    for r in range(rows):
        s = r / (rows - 1)
        row = []
        for x in xs:
            top = zc + 0.005 + 1.4 * x * x
            z = lm.sash_lo + 0.01 + (top - lm.sash_lo - 0.01) * s
            row.append(surf_pt(body, x, z, 'front', 0.007))
        P.append(row)
    P = np.array(P)
    p = grid('robe_bib', P, 'robe_celadon')
    rectify_uv(p)
    p.orient(body)
    p.density = 1.6
    return [p]


def arm_frame(lm):
    a = lm.J['upperarm_l']
    h = lm.J['hand_l']
    axis = normalize(h - a)
    return a, axis


def arm_rings(body, lm, xs, offsets, n, keep_r=0.13, phase=0.0, shape=None):
    a, axis = arm_frame(lm)
    th = np.linspace(0, 2 * np.pi, n, endpoint=False) + phase
    rings = []
    for x, off in zip(xs, offsets):
        c = a + axis * (x - a[0]) / axis[0]
        r, ref, side = body.ring(c, axis, UP, th, keep=lambda p, c=c: np.linalg.norm(p - c, axis=1) < keep_r)
        extra = 0.0 if shape is None else shape(x, th)
        rings.append(body.ring_points(c, axis, UP, th, r + off + extra))
    return np.array(rings), th


def sleeves(body, lm, volume=1.0):
    a = lm.J['upperarm_l'][0]
    e = lm.J['lowerarm_l'][0]
    x0, x1 = a - 0.035, e + 0.1
    s = np.array([0.0, 0.1, 0.22, 0.36, 0.5, 0.63, 0.75, 0.85, 0.93, 1.0])
    xs = x0 + (x1 - x0) * s
    offs = np.array([0.006, 0.009, 0.02, 0.03, 0.036, 0.04, 0.04, 0.036, 0.03, 0.009])

    def shape(x, th):
        t = (x - x0) / (x1 - x0)
        back = np.clip(np.sin(th), 0, None) * 0.45 + np.clip(np.cos(th), 0, None) * 0.35
        folds = np.sin(6 * th + 3.0 * t) * 0.6 + np.sin(4 * th + 1.3 - 2 * t) * 0.4
        amp = 0.012 * np.sin(np.pi * np.clip(t * 1.05, 0, 1)) ** 1.5 * (t < 0.97)
        sag = 0.032 * np.clip(-np.cos(th), 0, None) ** 2 * np.sin(np.pi * np.clip((t - 0.12) / 0.83, 0, 1)) ** 0.8
        gather = 0.006 * smoothstep(0.72, 0.9, t) * (t < 0.97) * np.sin(9 * th + 2.5 * t)
        return (back * 0.02 * np.sin(np.pi * t) + folds * amp + sag) * volume + gather

    s = np.concatenate([s[:7], [0.8, 0.85, 0.89, 0.93, 1.0]])
    xs = x0 + (x1 - x0) * s
    offs = np.concatenate([offs[:7], [0.038, 0.036, 0.034, 0.03, 0.009]])
    offs = offs[0] + (offs - offs[0]) * volume
    P, th = arm_rings(body, lm, xs, offs, 18, shape=shape)
    p = grid('sleeve', P, 'robe_celadon', closed=True)
    p.axis = arm_frame(lm)
    p.cuff = e + 0.075
    p.orient(body)
    p.mirror_half = True
    p.density = 1.2
    return [p]


def bracers(body, lm):
    e = lm.J['lowerarm_l'][0]
    h = lm.J['hand_l'][0]
    x0, x1 = e + 0.075, h - 0.012
    prof = [(0.0, -0.004), (0.0, 0.0), (0.06, 0.003), (0.18, 0.004), (0.2, 0.0075), (0.3, 0.0075), (0.32, 0.004),
            (0.55, 0.004), (0.57, 0.0075), (0.67, 0.0075), (0.69, 0.004), (0.98, 0.003), (1.0, 0.0), (1.0, -0.004)]
    xs = np.array([x0 + (x1 - x0) * t for t, _ in prof])
    flare = np.array([0.012 * (1 - t) ** 2 for t, _ in prof])
    offs = np.array([o for _, o in prof]) + 0.013 + flare
    inset = [0, len(prof) - 1]
    P, th = arm_rings(body, lm, xs, offs, 12, keep_r=0.1)
    for i in inset:
        c = P[i].mean(0)
        P[i] = c + (P[i] - c) * 0.88
    p = grid('bracer', P, 'leather_dark', closed=True)
    p.span = (x0, x1)
    p.axis = arm_frame(lm)
    for i in range(len(p.F)):
        r = i // 12
        if 3 <= r <= 5 or 7 <= r <= 9:
            p.surf[i] = SURF['leather_brown']
    p.orient(body)
    p.mirror_half = True
    p.density = 1.4
    return [p]


def build(body, sleeve_volume=1.0, robe_flare=ROBE_FLARE, robe_binds=(SIDE_L, SIDE_L), lining_binds=(PANEL_F, PANEL_B), coat_back_bind=SIDE_L):
    lm = Landmarks(body)
    sk = Skirt(body, lm)
    pieces = []
    pieces += robe_skirt(body, lm, sk, robe_flare, robe_binds)
    pieces += robe_vent_linings(body, lm, sk, robe_flare, lining_binds)
    pieces += coat_skirt(body, lm, sk, coat_back_bind)
    pieces += sash(body, lm, sk)
    pieces += trousers(body, lm)
    pieces += leg_wraps(body, lm)
    pieces += coat_torso(body, lm)
    pieces += robe_bib(body, lm)
    pieces += sleeves(body, lm, sleeve_volume)
    pieces += bracers(body, lm)
    return lm, sk, pieces
