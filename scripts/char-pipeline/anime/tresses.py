import numpy as np

from fitting import cast, from_gltf, normalize, smoothstep
from accessories import tube_piece
from piece import HAIR, HEAD, grid

UP = np.array([0.0, 0.0, 1.0])
FRONT = np.array([0.0, -1.0, 0.0])
LEFT = np.array([1.0, 0.0, 0.0])

COLUMNS = 8
HAIRLINE = [(0, 0.074), (25, 0.07), (45, 0.056), (62, 0.038), (78, 0.02), (92, 0.006), (106, -0.02), (122, -0.05), (145, -0.08), (180, -0.092)]


def keyed(az, keys):
    a = np.degrees(np.abs((az + np.pi) % (2 * np.pi) - np.pi))
    return np.interp(a, [k for k, _ in keys], [v for _, v in keys])


def catmull(points, n):
    P = np.asarray(points, float)
    P = np.concatenate([2 * P[:1] - P[1:2], P, 2 * P[-1:] - P[-2:-1]])
    dense = []
    for i in range(1, len(P) - 2):
        p0, p1, p2, p3 = P[i - 1], P[i], P[i + 1], P[i + 2]
        for t in np.linspace(0, 1, 16, endpoint=False):
            t2, t3 = t * t, t * t * t
            dense.append(0.5 * (2 * p1 + (-p0 + p2) * t + (2 * p0 - 5 * p1 + 4 * p2 - p3) * t2 + (-p0 + 3 * p1 - 3 * p2 + p3) * t3))
    dense.append(P[-2])
    dense = np.array(dense)
    seg = np.linalg.norm(np.diff(dense, axis=0), axis=1)
    s = np.concatenate([[0], np.cumsum(seg)])
    target = np.linspace(0, s[-1], n)
    return np.stack([np.interp(target, s, dense[:, k]) for k in range(3)], 1)


class Skull:
    def __init__(self, body, info):
        self.body = body
        head = info['head']
        self.eye_z = from_gltf(head['eyes'][0])[2]
        self.top = head['top']
        z = self.eye_z + 0.03
        sl = body.section(np.array([0.0, 0.0, z]), UP)
        sl = sl[(np.abs(sl[:, 0]) < 0.15) & (np.abs(sl[:, 1]) < 0.2)]
        self.center = np.array([0.0, (sl[:, 1].min() + sl[:, 1].max()) / 2, z])
        self.radii = np.array([sl[:, 0].max(), (sl[:, 1].max() - sl[:, 1].min()) / 2, self.top - z])

    def dir(self, az, el):
        return np.array([np.sin(az) * np.cos(el), -np.cos(az) * np.cos(el), np.sin(el)])

    def at(self, az, el, offset):
        d = self.dir(az, el)
        hit, _ = cast(self.body, self.center + d * 0.5, -d)
        if hit is None:
            hit = self.center + d * self.radii
        return hit + d * offset

    def at_height(self, az, dz, offset):
        z = self.eye_z + dz
        d = np.array([np.sin(az), -np.cos(az), 0.0])
        o = np.array([self.center[0], self.center[1], z])
        hit, n = cast(self.body, o + d * 0.5, -d)
        if hit is None:
            return self.at(az, np.arcsin(np.clip((z - self.center[2]) / self.radii[2], -1, 1)), offset)
        return hit + normalize(d + n) * offset

    def elevation(self, az, dz):
        p = self.at_height(az, dz, 0.0) - self.center
        return np.arctan2(p[2], np.hypot(p[0], p[1]))

    def knot(self):
        base = self.at(np.pi, np.radians(62), 0.006)
        axis = normalize(self.dir(np.pi, np.radians(62)) * 0.55 + UP * 0.45)
        return base, axis


def frames(path, hint):
    T = normalize(np.gradient(path, axis=0))
    hint = np.broadcast_to(np.asarray(hint, float), path.shape)
    S = normalize(np.cross(T, hint))
    N = normalize(np.cross(S, T))
    return T, S, N


def lens(name, path, width, thick, hint, column, bind=HEAD, ramp=None, cross=8, bend=0.35, twist=None, surf='hair_solid'):
    path = np.asarray(path, float)
    n = len(path)
    T, S, N = frames(path, hint)
    if twist is not None:
        c, s = np.cos(twist)[:, None], np.sin(twist)[:, None]
        S, N = S * c + N * s, N * c - S * s
    phi = np.linspace(0, 2 * np.pi, cross, endpoint=False)
    rings = []
    for i in range(n):
        x = np.cos(phi) * width[i]
        y = np.sin(phi) * thick[i] * np.where(np.sin(phi) > 0, 1.0, 0.45) - bend * width[i] * np.cos(phi) ** 2
        rings.append(path[i] + x[:, None] * S[i] + y[:, None] * N[i])
    P = np.array(rings)
    p = grid(name, P, surf, closed=True)
    u0 = column / COLUMNS
    du = 1.0 / COLUMNS
    vs = np.linspace(0.0, 1.0, n)
    uvs = []
    for r in range(n - 1):
        for c in range(cross):
            corners = [(r, c), (r, c + 1), (r + 1, c + 1), (r + 1, c)]
            uvs.append([(u0 + du * (0.04 + 0.92 * cc / cross), 0.02 + 0.96 * vs[rr]) for rr, cc in corners])
    p.uv = uvs
    p.mat = 'hair'
    p.atlas = 'hair'
    p.bind[:] = bind
    if ramp is not None:
        p.ramp = np.repeat(np.asarray(ramp, float), cross)
    orient_tube(p, path, cross)
    p.density = 1.0
    return p


def orient_tube(p, path, cross):
    normals = p.face_normals()
    centres = p.centers()
    rows = np.arange(len(p.F)) // cross
    axis = (path[rows] + path[np.minimum(rows + 1, len(path) - 1)]) / 2
    if np.einsum('ij,ij->i', normals, centres - axis).sum() < 0:
        p.flip()


def taper(n, root=0.35, peak=0.35, tip_power=1.4):
    t = np.linspace(0, 1, n)
    rise = smoothstep(0.0, peak, t) * (1 - root) + root
    fall = 1 - smoothstep(peak, 1.0, t) ** tip_power
    return rise * np.maximum(fall, 0.0) + 0.0005


def cap(sk):
    cols, rows = 28, 9
    base, axis = sk.knot()
    side = normalize(np.cross(axis, FRONT))
    front = normalize(np.cross(side, axis))
    azs = np.linspace(-np.pi, np.pi, cols, endpoint=False)
    P = []
    for az in azs:
        el0 = sk.elevation(az, keyed(az, HAIRLINE) - 0.004)
        start = sk.dir(az, el0)
        ring = base + (np.sin(az) * side + np.cos(az) * front) * 0.03 - sk.center
        col = []
        for t in np.linspace(0, 1, rows):
            d = normalize(start * (1 - t) + normalize(ring) * t)
            off = 0.003 + 0.011 * smoothstep(0.0, 0.35, t) + 0.004 * t
            col.append(sk.at(np.arctan2(d[0], -d[1]), np.arcsin(np.clip(d[2], -1, 1)), off))
        P.append(col)
    P = np.array(P).transpose(1, 0, 2)
    p = grid('hair_cap', P, 'hair_solid', closed=True)
    uvs = []
    for r in range(rows - 1):
        for c in range(cols):
            corners = [(r, c), (r, c + 1), (r + 1, c + 1), (r + 1, c)]
            uvs.append([(2.0 * cc / cols, 0.02 + 0.96 * rr / (rows - 1)) for rr, cc in corners])
    p.uv = uvs
    p.mat = 'hair'
    p.bind[:] = HEAD
    p.orient_from(sk.center)
    return p


def sweep_locks(sk, rng):
    base, axis = sk.knot()
    out = []
    for k, deg in enumerate((-158, -118, -80, -44, 44, 80, 118, 158)):
        az = np.radians(deg + rng.uniform(-5, 5))
        el0 = sk.elevation(az, keyed(az, HAIRLINE) + 0.004)
        start = sk.dir(az, el0)
        end = normalize(base + (np.sin(az) * LEFT + np.cos(az) * FRONT) * 0.018 - sk.center)
        pts = []
        n = 10
        for t in np.linspace(0, 1, n):
            d = normalize(start * (1 - t) + end * t)
            off = 0.004 + 0.011 * smoothstep(0.0, 0.3, t) + 0.0015 * np.sin(np.pi * t)
            pts.append(sk.at(np.arctan2(d[0], -d[1]), np.arcsin(np.clip(d[2], -1, 1)), off))
        pts = np.array(pts)
        w = (0.03 + 0.006 * rng.random()) * taper(n, root=0.6, peak=0.3, tip_power=1.0)
        th = 0.0028 * taper(n, root=0.4, peak=0.3)
        out.append(lens(f'hair_sweep_{k}', pts, w, th, pts - sk.center, k % COLUMNS, cross=6, bend=0.18))
    return out


def ctrl(sk, az_deg, off, dz=None, el=None):
    az = np.radians(az_deg)
    if el is not None:
        return sk.at(az, np.radians(el), off)
    return sk.at_height(az, dz, off)


def strand(sk, name, spec, width, column, n=14, thick=0.0055, tail=None, root=0.45, peak=0.35, tip_power=1.3, bend=0.42, hint=None):
    pts = [ctrl(sk, *c) for c in spec]
    if tail is not None:
        pts.append(pts[-1] + np.asarray(tail, float))
    pts = catmull(pts, n)
    w = width * taper(n, root=root, peak=peak, tip_power=tip_power)
    th = thick * taper(n, root=0.6, peak=0.4)
    out = pts - sk.center if hint is None else hint(pts)
    return lens(name, pts, w, th, out, column, cross=8, bend=bend)


BANGS = (
    ('hair_bang_frame_l', [(-6, 0.004, None, 56), (8, 0.02, None, 37), (24, 0.021, 0.07), (38, 0.015, 0.042), (49, 0.011, 0.014)], 0.027, 0),
    ('hair_bang_frame_r', [(-8, 0.004, None, 56), (-22, 0.021, None, 35), (-35, 0.021, 0.068), (-47, 0.015, 0.036), (-55, 0.011, 0.002)], 0.029, 1),
    ('hair_bang_cross', [(-3, 0.004, None, 54), (-5, 0.024, None, 31), (-7, 0.023, 0.068), (-6, 0.015, 0.03), (-1, 0.012, -0.014)], 0.013, 4),
    ('hair_bang_b', [(4, 0.004, None, 54), (8, 0.023, None, 31), (12, 0.021, 0.066), (16, 0.014, 0.036), (19, 0.011, 0.017)], 0.017, 2),
    ('hair_bang_c', [(-14, 0.004, None, 52), (-18, 0.023, None, 31), (-23, 0.02, 0.064), (-27, 0.014, 0.04), (-29, 0.011, 0.025)], 0.019, 3),
)


def bangs(sk):
    return [strand(sk, name, spec, width, column) for name, spec, width, column in BANGS]


def side_locks(sk):
    out = []
    flat = lambda pts: (pts - sk.center) * np.array([1.0, 1.0, 0.0])
    for sgn, tag in ((1, 'l'), (-1, 'r')):
        s = lambda a: sgn * a
        front = [(s(50), 0.004, None, 34), (s(62), 0.017, 0.052), (s(71), 0.021, 0.0), (s(73), 0.024, -0.06)]
        out.append(strand(sk, f'hair_side_{tag}0', front, 0.024, 7, n=17, tail=(sgn * 0.012, -0.012, -0.1), root=0.35, peak=0.3, tip_power=1.7, bend=0.38, hint=flat))
        back = [(s(64), 0.004, None, 28), (s(78), 0.016, 0.045), (s(86), 0.02, -0.005), (s(88), 0.022, -0.05)]
        out.append(strand(sk, f'hair_side_{tag}1', back, 0.02, 5, n=14, tail=(sgn * 0.01, 0.0, -0.05), root=0.35, peak=0.3, tip_power=1.5, bend=0.38, hint=flat))
        ear = [(s(80), 0.004, None, 24), (s(92), 0.022, 0.03), (s(98), 0.03, -0.005), (s(101), 0.03, -0.045)]
        out.append(strand(sk, f'hair_side_{tag}2', ear, 0.026, 6, n=14, tail=(sgn * 0.008, 0.006, -0.05), root=0.4, peak=0.3, tip_power=1.5, bend=0.4, hint=flat))
    return out


def topknot(sk):
    base, axis = sk.knot()
    side = normalize(np.cross(axis, FRONT))
    front = normalize(np.cross(side, axis))
    out = []
    n = 18
    t = np.linspace(0, 1, n)
    for k, (phase, r, h) in enumerate(((0.0, 0.024, 0.04), (np.pi, 0.022, 0.036))):
        ang = phase + 2 * np.pi * 0.95 * t
        pts = base + axis * (0.006 + h * np.sin(np.pi * t) ** 0.7)[:, None] + (np.cos(ang)[:, None] * front + np.sin(ang)[:, None] * side) * (r * (0.6 + 0.4 * np.sin(np.pi * t)))[:, None]
        w = 0.016 * taper(n, root=0.5, peak=0.3, tip_power=1.0) + 0.004
        th = 0.008 * taper(n, root=0.7, peak=0.4) + 0.002
        out.append(lens(f'hair_knot_{k}', pts, w, th, pts - (base + axis * 0.02), 3 + k, cross=8, bend=0.1))
    return out


def tail_spine(sk, body, n=16):
    base, axis = sk.knot()
    tie = base + axis * 0.004 + np.array([0.0, 0.034, -0.012])
    pts = [tie, tie + np.array([0.0, 0.045, -0.01])]
    for k, z in enumerate(np.linspace(tie[2] - 0.06, tie[2] - 0.62, 8)):
        hit, _ = cast(body, np.array([0.0, 0.6, z]), np.array([0.0, -1.0, 0.0]))
        y = (hit[1] if hit is not None else 0.1) + 0.06 - 0.025 * k / 8
        pts.append(np.array([0.012 * np.sin(k * 0.9), max(y, tie[1] + 0.05), z]))
    return catmull(pts, n), tie


TAIL = (
    (0.0, 0.0, 1.0, 0.05, 0),
    (0.9, 0.022, 0.93, 0.042, 1),
    (2.0, 0.026, 0.86, 0.04, 2),
    (3.1, 0.024, 0.97, 0.044, 3),
    (4.2, 0.026, 0.8, 0.038, 5),
    (5.3, 0.024, 0.9, 0.042, 6),
    (1.5, 0.012, 0.74, 0.034, 7),
    (4.8, 0.014, 0.68, 0.032, 4),
)


def ponytail(sk, body):
    spine, tie = tail_spine(sk, body)
    sk.tie = tie
    sk.tail = spine
    n = len(spine)
    t = np.linspace(0, 1, n)
    T, S, N = frames(spine, -FRONT)
    ramp = smoothstep(0.0, 0.3, t)
    out = []
    for k, (phase, spread, length, width, column) in enumerate(TAIL):
        fan = spread * smoothstep(0.0, 0.45, t) * (1 + 0.5 * t)
        ang = phase + 0.9 * t
        wave = 0.012 * np.sin(2 * np.pi * (0.9 * t + phase / 6)) * t
        path = spine + (np.cos(ang) * fan)[:, None] * S + (np.sin(ang) * fan * 0.5)[:, None] * N + wave[:, None] * S
        s = np.linspace(0, length, n)
        path = np.stack([np.interp(s, t, path[:, i]) for i in range(3)], 1)
        w = width * (0.55 + 0.45 * smoothstep(0.0, 0.25, t)) * (1 - smoothstep(0.45, 1.0, t) ** 1.6) + 0.0006
        th = 0.012 * (1 - 0.65 * t)
        out.append(lens(f'hair_tail_{k}', path, w, th, N, column, bind=HAIR, ramp=np.interp(s, t, ramp), cross=8, bend=0.3))
    return out


def knot_axes(axis):
    front = normalize(FRONT - axis * (FRONT @ axis))
    return front, normalize(np.cross(axis, front))


def lathe(name, c, axis, profile, n, surf):
    front, side = knot_axes(axis)
    ang = np.linspace(0, 2 * np.pi, n, endpoint=False)
    P = np.array([[c + axis * h + (np.cos(t) * front + np.sin(t) * side) * r for t in ang] for r, h in profile])
    p = grid(name, P, surf, closed=True)
    p.orient_from(c + axis * 0.01)
    return p


def crown_plate(base, axis, front, side, radius):
    rows = []
    for h in np.linspace(0, 1, 8):
        row = []
        for s in np.linspace(-1, 1, 7):
            w = 0.018 + 0.006 * np.sin(np.pi * h * 0.8) - 0.0135 * h ** 3
            curve = radius + 0.003 - 0.007 * s * s * (1 - h)
            row.append(base + front * (curve + 0.002 * h * h) + side * s * w + axis * (0.004 + 0.062 * h * (1 - 0.15 * s * s)))
        rows.append(row)
    rows = np.array(rows)
    P = np.concatenate([rows, (rows - front[None, None] * 0.003)[::-1]], 0)
    plate = grid('crown_plate', P, 'silver')
    plate.center = base + front * radius + axis * 0.024
    plate.orient_from(base)
    return plate


def crown(sk):
    base, axis = sk.knot()
    front, side = knot_axes(axis)
    radius = 0.03
    band = lathe('crown_band', base, axis, [(radius - 0.003, -0.002), (radius + 0.002, 0.002), (radius + 0.003, 0.02), (radius + 0.001, 0.026), (radius - 0.002, 0.022)], 18, 'silver')
    plate = crown_plate(base, axis, front, side, radius)
    pin_dir = normalize(side + axis * 0.08)
    centre = base + axis * 0.014
    shaft = tube_piece('hairpin', np.array([centre - pin_dir * 0.05 + pin_dir * 0.1 * t for t in np.linspace(0, 1, 5)]),
                       np.array([0.0022, 0.0021, 0.002, 0.0016, 0.0008]), 6, 'silver')
    root = centre - pin_dir * 0.05
    knob = tube_piece('hairpin_head', np.array([root - pin_dir * d for d in (0.0, 0.004, 0.012, 0.02, 0.024)]),
                      np.array([0.0032, 0.0052, 0.0058, 0.0042, 0.0015]), 8, 'jade')
    out = [band, plate, shaft, knob]
    for q in out:
        q.mat = 'outfit'
        q.bind[:] = HEAD
        q.density = 2.4
    return out


def build(body, info, seed=7):
    sk = Skull(body, info)
    rng = np.random.default_rng(seed)
    pieces = [cap(sk)]
    pieces += sweep_locks(sk, rng)
    pieces += bangs(sk)
    pieces += side_locks(sk)
    pieces += topknot(sk)
    pieces += ponytail(sk, body)
    return sk, pieces


def texture(size=(512, 1024), seed=3, colors=None):
    c = colors or {}
    hexs = lambda h: np.array([int(h[i:i + 2], 16) / 255 for i in (1, 3, 5)], np.float32)
    root = hexs(c.get('root', '#191C27'))
    body_c = hexs(c.get('body', '#262C3D'))
    tip = hexs(c.get('tip', '#33405A'))
    light = hexs(c.get('light', '#4A5B7C'))
    dark = hexs(c.get('dark', '#11131B'))
    w, h = size
    rng = np.random.default_rng(seed)
    v = (np.arange(h) + 0.5)[:, None] / h * np.ones((1, w))
    u = (np.arange(w) + 0.5)[None, :] / w * np.ones((h, 1))
    col = root * (1 - smoothstep(0.0, 0.25, v))[..., None] + body_c * smoothstep(0.0, 0.25, v)[..., None]
    col = col * (1 - smoothstep(0.55, 1.0, v)[..., None] * 0.6) + tip * (smoothstep(0.55, 1.0, v)[..., None] * 0.6)
    local = (u * COLUMNS) % 1.0
    around = np.cos(2 * np.pi * local)
    edge = smoothstep(0.75, 0.98, np.abs(around))
    col = col * (1 - 0.45 * edge[..., None]) + dark * (0.45 * edge[..., None])
    for k in range(70):
        x0 = rng.random()
        wob = 0.006 * np.sin(v * rng.uniform(4, 9) + rng.uniform(0, 6))
        d = np.abs(((u - x0 - wob) + 0.5) % 1.0 - 0.5) * w
        start, end = rng.uniform(0.0, 0.35), rng.uniform(0.6, 1.0)
        on = smoothstep(start, start + 0.15, v) * (1 - smoothstep(end - 0.15, end, v))
        width = rng.uniform(0.6, 1.4)
        line = smoothstep(width, width * 0.3, d) * on
        if k % 3 == 0:
            col = col * (1 - 0.5 * line[..., None]) + light * (0.5 * line[..., None])
        else:
            col = col * (1 - 0.55 * line[..., None]) + dark * (0.55 * line[..., None])
    return np.concatenate([col, np.ones((h, w, 1), np.float32)], 2)
