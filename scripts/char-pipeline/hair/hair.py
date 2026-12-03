import numpy as np

from fitting import cast, normalize
from piece import HAIR, HEAD, Piece, grid, resample

UP = np.array([0.0, 0.0, 1.0])

REGIONS = {
    'cap': (0.0, 0.0, 1.0, 0.22),
    'bun': (0.0, 0.225, 1.0, 0.33),
    'tail_core': (0.86, 0.34, 0.995, 1.0),
    'card_a': (0.005, 0.34, 0.165, 1.0),
    'card_b': (0.175, 0.34, 0.335, 1.0),
    'card_c': (0.345, 0.34, 0.505, 1.0),
    'card_d': (0.515, 0.34, 0.675, 1.0),
    'lock': (0.685, 0.34, 0.765, 1.0),
    'tassel': (0.775, 0.34, 0.85, 1.0),
}


class Head:
    def __init__(self, body):
        V = body.V
        top = V[:, 2].max()
        self.top = top
        z = top - 0.105
        sl = body.section(np.array([0.0, 0.0, z]), UP)
        sl = sl[np.abs(sl[:, 0]) < 0.12]
        self.center = np.array([0.0, (sl[:, 1].min() + sl[:, 1].max()) / 2 + 0.006, z])
        self.body = body

    def dir(self, az, el):
        return np.array([np.sin(az) * np.cos(el), -np.cos(az) * np.cos(el), np.sin(el)])

    def surface(self, d, offset):
        hit, n = cast(self.body, self.center + d * 0.4, -d)
        if hit is None:
            hit, n = self.center + d * 0.1, d
        return hit + d * offset


def hairline(az):
    a = np.degrees(np.abs((az + np.pi) % (2 * np.pi) - np.pi))
    keys = [(0, 39), (30, 32), (55, 17), (75, 7), (95, 2), (118, -18), (150, -38), (180, -44)]
    return np.radians(np.interp(a, [k for k, _ in keys], [v for _, v in keys]))


def slerp(a, b, t):
    a, b = normalize(a), normalize(b)
    w = np.arccos(np.clip(a @ b, -1, 1))
    if w < 1e-6:
        return a
    return (np.sin((1 - t) * w) * a + np.sin(t * w) * b) / np.sin(w)


def region_uv(name, u, v):
    u0, v0, u1, v1 = REGIONS[name]
    return (u0 + (u1 - u0) * u, v0 + (v1 - v0) * v)


def grid_uv(piece, region, rows, cols, closed=False, flip=False):
    uvs = []
    ncol = cols if closed else cols - 1
    for r in range(rows - 1):
        for c in range(ncol):
            corners = [(r, c), (r, c + 1), (r + 1, c + 1), (r + 1, c)]
            uvs.append([region_uv(region, cc / ncol, rr / (rows - 1)) for rr, cc in corners])
    piece.uv = uvs
    piece.atlas = 'hair'
    piece.mat = 'hair'


def bun_frame(head):
    d = head.dir(np.pi, np.radians(66))
    base = head.surface(d, 0.012)
    return base, normalize(d + np.array([0, 0.25, 0.35]))


def cap(head):
    cols, rows = 20, 9
    base, axis = bun_frame(head)
    a = normalize(np.cross(axis, np.array([1.0, 0, 0])))
    b = np.cross(axis, a)
    P = []
    azs = np.linspace(-np.pi, np.pi, cols, endpoint=False) + np.pi / cols
    for k, t in enumerate(np.linspace(0, 1, rows)):
        row = []
        for az in azs:
            d0 = head.dir(az, hairline(az) - np.radians(2.5))
            ring_pt = base + (np.cos(az) * -b + np.sin(az) * a) * 0.034 - head.center
            d = slerp(d0, ring_pt, t ** 0.9)
            off = 0.004 + 0.011 * np.sin(np.pi * min(t * 1.3, 1)) + 0.003 * t
            row.append(head.surface(normalize(d), off))
        P.append(row)
    P = np.array(P)
    p = grid('hair_cap', P, 'hair_solid', closed=True)
    grid_uv(p, 'cap', rows, cols, closed=True)
    p.bind[:] = HEAD
    p.orient_from(head.center)
    return p


def lathe(name, c, axis, profile, n, surf, region):
    axis = normalize(axis)
    a = normalize(np.cross(axis, np.array([1.0, 0, 0])))
    b = np.cross(axis, a)
    ang = np.linspace(0, 2 * np.pi, n, endpoint=False)
    P = np.array([[c + axis * h + (np.cos(t) * a + np.sin(t) * b) * r for t in ang] for r, h in profile])
    p = grid(name, P, surf, closed=True)
    if region:
        grid_uv(p, region, len(profile), n, closed=True)
    p.bind[:] = HEAD
    return p


def bun(head):
    base, axis = bun_frame(head)
    prof = [(0.03, -0.012), (0.04, 0.0), (0.046, 0.016), (0.044, 0.032), (0.035, 0.045), (0.02, 0.053), (0.0, 0.056)]
    p = lathe('hair_bun', base, axis, prof, 12, 'hair_solid', 'bun')
    p.orient_from(base + axis * 0.02)
    return p


def crown(head):
    base, axis = bun_frame(head)
    a = normalize(np.cross(axis, np.array([1.0, 0, 0])))
    prof = [(0.042, -0.004), (0.05, 0.002), (0.051, 0.018), (0.047, 0.024), (0.044, 0.02), (0.044, 0.0)]
    ring = lathe('crown_band', base, axis, prof, 16, 'silver', None)
    ring.mat = 'outfit'
    ring.orient_from(base + axis * 0.01)
    front = normalize(np.cross(a, axis))
    if front @ np.array([0, -1.0, 0]) < 0:
        front = -front
    side = normalize(np.cross(axis, front))
    rows = []
    for h in np.linspace(0, 1, 4):
        row = []
        for s in np.linspace(-1, 1, 5):
            w = 0.026 * (1 - 0.45 * h ** 1.5)
            arch = 0.05 + 0.012 * (1 - s * s) ** 0.5
            row.append(base + front * (0.05 + 0.004 * (1 - s * s)) + side * s * w + axis * (0.006 + arch * h) + front * 0.012 * h * h)
        rows.append(row)
    rows = np.array(rows)
    back = rows - front[None, None] * 0.004
    P = np.concatenate([rows, back[::-1]], 0)
    plate = grid('crown_plate', P, 'silver')
    plate.mat = 'outfit'
    plate.center = base + front * 0.05 + axis * 0.03
    plate.orient_from(base)
    pin_a = base + axis * 0.03 - side * 0.085 + front * -0.005
    pin_b = base + axis * 0.03 + side * 0.075 + front * -0.005
    path = np.array([pin_a + (pin_b - pin_a) * t for t in np.linspace(0, 1, 4)])
    from accessories import tube_piece
    pin = tube_piece('hairpin', path, np.array([0.0035, 0.003, 0.003, 0.0022]), 6, 'silver')
    jewel = tube_piece('hairpin_jewel', np.array([pin_a - side * 0.006, pin_a - side * 0.016, pin_a - side * 0.026]), np.array([0.004, 0.009, 0.003]), 8, 'jade')
    for q in (pin, jewel):
        q.mat = 'outfit'
    out = [ring, plate, pin, jewel]
    for q in out:
        q.bind[:] = HEAD
        q.density = 2.4
    return out


def tail_path(head, body):
    base, axis = bun_frame(head)
    start = base + axis * 0.012 + np.array([0, 0.035, -0.01])
    pts = [start]
    zs = np.linspace(start[2] - 0.05, start[2] - 0.6, 9)
    for k, z in enumerate(zs):
        hit, n = cast(body, np.array([0.0, 0.6, z]), np.array([0, -1.0, 0]))
        y_back = hit[1] if hit is not None else 0.1
        sway = 0.012 * np.sin(k * 0.8)
        y = max(y_back + 0.075 - 0.02 * k / len(zs), start[1] + 0.03 * min(k, 2))
        pts.append(np.array([sway, y, z]))
    return resample(np.array(pts), 12)


def ponytail(head, body):
    path = tail_path(head, body)
    n = len(path)
    t = np.linspace(0, 1, n)
    T = normalize(np.gradient(path, axis=0))
    width = 0.045 + 0.03 * np.sin(np.pi * np.clip(t * 1.4, 0, 1)) - 0.045 * t ** 2
    width = np.maximum(width, 0.012)
    pieces = []
    for k, (ang, region, scale) in enumerate(((0.0, 'card_a', 1.0), (np.pi / 4, 'card_b', 0.95), (np.pi / 2, 'card_c', 0.9), (3 * np.pi / 4, 'card_d', 0.95))):
        rows = []
        for p, tt, w in zip(path, T, width):
            ref = np.array([1.0, 0, 0])
            a = normalize(ref - tt * (ref @ tt))
            b = np.cross(tt, a)
            d = np.cos(ang) * a + np.sin(ang) * b
            rows.append([p - d * w * scale, p + d * w * scale])
        P = np.array(rows)
        c = grid(f'hair_card_{k}', P, 'hair_card')
        grid_uv(c, region, n, 2)
        c.bind[:] = HAIR
        c.ramp = np.repeat(np.clip(t * 1.25, 0, 1) ** 0.8, 2)
        pieces.append(c)
    from accessories import tube_piece
    core = tube_piece('hair_tail_core', path, np.maximum(width * 0.32, 0.004), 6, 'hair_solid', cap=False)
    grid_uv(core, 'tail_core', n, 6, closed=True)
    core.bind[:] = HAIR
    core.ramp = np.repeat(np.clip(t * 1.25, 0, 1) ** 0.8, 6)
    pieces.append(core)
    return pieces


def side_locks(head):
    pieces = []
    for sgn in (1, -1):
        az = sgn * np.radians(58)
        start = head.surface(head.dir(az, np.radians(16)), 0.008)
        pts = [start]
        for k, dz in enumerate(np.linspace(0.03, 0.17, 6)):
            d = head.dir(az - sgn * np.radians(6) * k / 6, np.radians(16) - np.radians(5) * k)
            p = head.surface(d, 0.016 + 0.004 * k)
            p[2] = start[2] - dz
            p = p + np.array([0, -0.006 * k, 0])
            pts.append(p)
        path = resample(np.array(pts), 8)
        T = normalize(np.gradient(path, axis=0))
        t = np.linspace(0, 1, len(path))
        width = 0.015 * (1 - 0.55 * t) + 0.002
        for k, (ang, lift, scale) in enumerate(((0.0, 0.0, 1.0), (0.3, 0.004, 0.8))):
            rows = []
            out = normalize(path[0] - head.center)
            for p, tt, w in zip(path, T, width):
                a = normalize(out - tt * (out @ tt))
                b = np.cross(tt, a)
                d = np.cos(ang) * b + np.sin(ang) * a
                q = p + a * lift
                rows.append([q - d * w * scale, q + d * w * scale])
            c = grid(f'hair_lock_{"l" if sgn > 0 else "r"}{k}', np.array(rows), 'hair_card')
            grid_uv(c, 'lock', len(path), 2)
            c.bind[:] = HEAD
            pieces.append(c)
    return pieces


def build(body):
    head = Head(body)
    pieces = [cap(head), bun(head)]
    pieces += crown(head)
    pieces += ponytail(head, body)
    pieces += side_locks(head)
    return pieces


def strands(h, w, n, rng, color, alpha_profile=None, wave=2.0, clump=0, opaque=False):
    img = np.zeros((h, w, 4), np.float32)
    acc = np.zeros((h, w), np.float32)
    col = np.zeros((h, w, 3), np.float32)
    ys = np.arange(h)
    centers = rng.uniform(0, w, max(clump, 1))
    for i in range(n):
        x0 = rng.uniform(0, w) if not clump else rng.choice(centers) + rng.normal(0, w * 0.12)
        start = 0 if opaque else int(rng.uniform(0, 0.08) * h)
        length = h if opaque else int(h * rng.uniform(0.55, 1.0))
        y = ys[start:start + length]
        x = x0 + wave * np.sin(y * rng.uniform(0.01, 0.03) + rng.uniform(0, 6.28)) + rng.normal(0, 0.02) * (y - start) * 0.05
        x = x % w
        xi = np.floor(x).astype(int)
        fx = x - xi
        tone = rng.uniform(0.6, 1.4)
        cov = 0.9 if opaque else rng.uniform(0.6, 1.0)
        taper = np.ones_like(y, np.float32) if opaque else np.clip((start + length - y) / (0.25 * length), 0, 1)
        for dx, wgt in ((0, 1 - fx), (1, fx)):
            xx = (xi + dx) % w
            np.add.at(acc, (y, xx), wgt * cov * taper)
            np.add.at(col, (y, xx), (wgt * cov * taper * tone)[:, None] * color[None, :])
    a = np.clip(acc, 0, 1)
    img[..., :3] = np.where(acc[..., None] > 0, col / np.maximum(acc[..., None], 1e-6), color[None, None, :])
    img[..., 3] = 1.0 if opaque else a
    if alpha_profile is not None:
        img[..., 3] *= alpha_profile[:, None]
    return img


def texture(size, palette_rgb):
    rng = np.random.default_rng(7)
    img = np.zeros((size, size, 4), np.float32)
    base = np.array(palette_rgb['hair'], np.float32)
    red = np.array(palette_rgb['tassel'], np.float32)
    for name, (u0, v0, u1, v1) in REGIONS.items():
        x0, x1 = int(u0 * size), int(u1 * size)
        y0, y1 = int(v0 * size), int(v1 * size)
        h, w = y1 - y0, x1 - x0
        if name in ('cap', 'bun', 'tail_core'):
            tile = strands(h, w, int(w * 2.5), rng, base, wave=1.5, opaque=True)
            if name == 'cap':
                fringe = np.clip(np.arange(h) / (0.09 * h), 0, 1).astype(np.float32)
                ragged = strands(h, w, int(w * 2.2), rng, base, wave=1.0)
                tile[..., 3] = np.maximum(fringe[:, None] ** 2, ragged[..., 3] * (np.arange(h)[:, None] > 0.015 * h))
                tile[..., 3] = np.where(np.arange(h)[:, None] > 0.1 * h, 1.0, tile[..., 3])
        elif name == 'tassel':
            tile = strands(h, w, int(w * 3), rng, red, wave=0.5)
        else:
            tile = strands(h, w, int(w * 3.2), rng, base, wave=2.5, clump=5)
        img[y0:y1, x0:x1] = tile
    return img
