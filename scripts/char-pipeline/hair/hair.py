import numpy as np

from fitting import cast, normalize, smoothstep
from piece import HAIR, HEAD, SURF, grid, resample

UP = np.array([0.0, 0.0, 1.0])
FORWARD = np.array([0.0, -1.0, 0.0])

REGIONS = {
    'cap': (0.0, 0.0, 1.0, 0.22),
    'bun': (0.0, 0.225, 1.0, 0.33),
    'card_a': (0.005, 0.34, 0.165, 1.0),
    'card_b': (0.175, 0.34, 0.335, 1.0),
    'card_c': (0.345, 0.34, 0.505, 1.0),
    'card_d': (0.515, 0.34, 0.675, 1.0),
    'lock_a': (0.685, 0.34, 0.765, 1.0),
    'lock_b': (0.775, 0.34, 0.85, 1.0),
    'tail_core': (0.86, 0.34, 0.995, 1.0),
}
CARD_REGIONS = ('card_a', 'card_b', 'card_c', 'card_d')
CAP_OVERLAP = 0.011
CAP_FRINGE = 0.016
FRINGE_V = 0.15


FRONT_KEYS = [(0, 36), (30, 29), (55, 14), (75, 4), (95, 0), (118, -26), (150, -50), (180, -56)]
NAPE_KEYS = [(100, 10), (109, -6), (116, -24), (140, -44), (180, -55)]


def keyed(az, keys):
    a = np.degrees(np.abs((az + np.pi) % (2 * np.pi) - np.pi))
    return np.radians(np.interp(a, [k for k, _ in keys], [v for _, v in keys]))


class Head:
    def __init__(self, body):
        top = body.V[:, 2].max()
        self.top = top
        z = top - 0.105
        sl = body.section(np.array([0.0, 0.0, z]), UP)
        sl = sl[np.abs(sl[:, 0]) < 0.12]
        self.center = np.array([0.0, (sl[:, 1].min() + sl[:, 1].max()) / 2 + 0.006, z])
        self.body = body
        self.line = self.painted_hairline(getattr(body, 'hairline', None))

    def painted_hairline(self, pts):
        if pts is None or len(pts) < 8:
            return None
        rel = np.asarray(pts) - self.center
        r = np.linalg.norm(rel, axis=1)
        az = np.arctan2(rel[:, 0], -rel[:, 1])
        el = np.arcsin(rel[:, 2] / r)
        order = np.argsort(az)
        return az[order], el[order], r[order]

    def edge(self, az):
        az = (az + np.pi) % (2 * np.pi) - np.pi
        if self.line is None:
            return keyed(az, FRONT_KEYS) - np.radians(2.5)
        az_s, el_s, r_s = self.line
        painted = np.interp(az, az_s, el_s, period=2 * np.pi) - CAP_OVERLAP / np.interp(az, az_s, r_s, period=2 * np.pi)
        w = smoothstep(np.radians(108), np.radians(100), abs(az))
        return w * painted + (1 - w) * keyed(az, NAPE_KEYS)

    def dir(self, az, el):
        return np.array([np.sin(az) * np.cos(el), -np.cos(az) * np.cos(el), np.sin(el)])

    def surface(self, d, offset):
        hit, _ = cast(self.body, self.center + d * 0.4, -d)
        if hit is None:
            hit = self.center + d * 0.1
        return hit + d * offset


def slerp(a, b, t):
    a, b = normalize(a), normalize(b)
    w = np.arccos(np.clip(a @ b, -1, 1))
    if w < 1e-6:
        return a
    return (np.sin((1 - t) * w) * a + np.sin(t * w) * b) / np.sin(w)


def region_uv(name, u, v):
    u0, v0, u1, v1 = REGIONS[name]
    return (u0 + (u1 - u0) * u, v0 + (v1 - v0) * v)


def grid_uv(piece, region, rows, cols, closed=False, vs=None):
    vs = np.linspace(0, 1, rows) if vs is None else vs
    uvs = []
    ncol = cols if closed else cols - 1
    for r in range(rows - 1):
        for c in range(ncol):
            corners = [(r, c), (r, c + 1), (r + 1, c + 1), (r + 1, c)]
            uvs.append([region_uv(region, cc / ncol, vs[rr]) for rr, cc in corners])
    piece.uv = uvs
    piece.atlas = 'hair'
    piece.mat = 'hair'


def transport_frames(path, ref):
    T = normalize(np.gradient(path, axis=0))
    A, B = [], []
    a = normalize(ref - T[0] * (ref @ T[0]))
    for t in T:
        a = normalize(a - t * (a @ t))
        A.append(a)
        B.append(np.cross(t, a))
    return T, np.array(A), np.array(B)


def card(name, path, across, width, bend, region, bind, ramp=None):
    T = normalize(np.gradient(path, axis=0))
    rows = []
    for p, t, d, w in zip(path, T, across, width):
        n = normalize(np.cross(t, d))
        rows.append([p - d * w, p + n * bend * w, p + d * w])
    c = grid(name, np.array(rows), 'hair_card')
    grid_uv(c, region, len(path), 3)
    c.bind[:] = bind
    if ramp is not None:
        c.ramp = np.repeat(ramp, 3)
    return c


def bun_frame(head):
    d = head.dir(np.pi, np.radians(66))
    base = head.surface(d, 0.012)
    return base, normalize(d + np.array([0, 0.25, 0.35]))


def bun_axes(axis):
    front = normalize(FORWARD - axis * (FORWARD @ axis))
    side = normalize(np.cross(axis, front))
    return front, side


def cap_offset(t):
    return 0.0008 + 0.013 * smoothstep(0.0, 0.4, t) * (1 - 0.3 * smoothstep(0.6, 1.0, t)) + 0.003 * t


def cap_ends(head, az, el0):
    base, axis = bun_frame(head)
    front, side = bun_axes(axis)
    return head.dir(az, el0), base + (np.cos(az) * front + np.sin(az) * side) * 0.034 - head.center


def cap_path(head, az, el0, t, lift):
    d0, ring_pt = cap_ends(head, az, el0)
    return np.array([head.surface(normalize(slerp(d0, ring_pt, tt ** 0.9)), cap_offset(tt) + lift(tt)) for tt in t])


def sweep_cards(head):
    pieces = []
    rows = 8
    t = np.linspace(0, 1, rows)
    for k, deg in enumerate((-150, -118, -90, -64, -40, -18, 0, 18, 40, 64, 90, 118, 150)):
        az = np.radians(deg) + np.radians(5) * np.sin(k * 2.3)
        path = cap_path(head, az, head.edge(az) + np.radians(5), t, lambda tt: 0.002 + 0.003 * np.sin(np.pi * tt))
        T = normalize(np.gradient(path, axis=0))
        across = normalize(np.cross(normalize(path - head.center), T))
        width = (0.026 - 0.006 * np.sin(abs(az))) * (1 - 0.55 * t) + 0.004
        pieces.append(card(f'hair_sweep_{k}', path, across, width, 0.12, CARD_REGIONS[k % len(CARD_REGIONS)], HEAD))
    return pieces


def cap(head):
    cols, rows = 24, 10
    azs = np.linspace(-np.pi, np.pi, cols, endpoint=False) + np.pi / cols
    columns = []
    for az in azs:
        d0, ring_pt = cap_ends(head, az, head.edge(az))
        arc = np.arccos(np.clip(normalize(d0) @ normalize(ring_pt), -1, 1)) * 0.1
        t1 = np.clip(CAP_FRINGE / arc, 0.04, 0.25)
        columns.append(cap_path(head, az, head.edge(az), np.concatenate([[0.0], t1 + (1 - t1) * np.linspace(0, 1, rows - 1)]), lambda tt: 0.0))
    p = grid('hair_cap', np.stack(columns, 1), 'hair_solid', closed=True)
    grid_uv(p, 'cap', rows, cols, closed=True, vs=np.concatenate([[0.0], FRINGE_V + (1 - FRINGE_V) * np.linspace(0, 1, rows - 1)]))
    p.bind[:] = HEAD
    p.orient_from(head.center)
    return p


def lathe(name, c, axis, profile, n, surf, region):
    axis = normalize(axis)
    front, side = bun_axes(axis)
    ang = np.linspace(0, 2 * np.pi, n, endpoint=False)
    P = np.array([[c + axis * h + (np.cos(t) * front + np.sin(t) * side) * r for t in ang] for r, h in profile])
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


def tube(name, path, radius, n, surf):
    from accessories import tube_piece
    return tube_piece(name, path, radius, n, surf)


def hairpin(base, axis, front, side):
    center = base + axis * 0.03
    shaft_dir = normalize(side + axis * 0.22 - front * 0.12)
    tip = center + shaft_dir * 0.075
    root = center - shaft_dir * 0.055
    shaft = tube('hairpin', np.array([root + (tip - root) * t for t in np.linspace(0, 1, 4)]), np.array([0.0026, 0.0024, 0.002, 0.0011]), 6, 'silver')
    prof = [(0.0, 0.0024, 'silver'), (0.004, 0.0042, 'silver'), (0.007, 0.0046, 'silver'), (0.009, 0.0034, 'jade'), (0.016, 0.0068, 'jade'),
            (0.024, 0.0074, 'jade'), (0.031, 0.0054, 'jade'), (0.034, 0.0032, 'silver'), (0.038, 0.0038, 'silver'), (0.041, 0.0012, 'silver')]
    path = np.array([root - shaft_dir * s for s, _, _ in prof])
    head = tube('hairpin_head', path, np.array([r for _, r, _ in prof]), 8, 'silver')
    ring_surf = ['silver'] + [s for _, _, s in prof] + ['silver']
    for i in range(len(head.F)):
        head.surf[i] = SURF[ring_surf[i // 8 + 1] if i // 8 + 1 < len(ring_surf) else 'silver']
    return [shaft, head]


def crown(head):
    base, axis = bun_frame(head)
    front, side = bun_axes(axis)
    prof = [(0.042, -0.004), (0.05, 0.002), (0.051, 0.018), (0.047, 0.024), (0.044, 0.02), (0.044, 0.0)]
    ring = lathe('crown_band', base, axis, prof, 16, 'silver', None)
    ring.orient_from(base + axis * 0.01)
    rows = []
    for h in np.linspace(0, 1, 4):
        row = []
        for s in np.linspace(-1, 1, 5):
            w = 0.026 * (1 - 0.45 * h ** 1.5)
            arch = 0.05 + 0.012 * (1 - s * s) ** 0.5
            row.append(base + front * (0.05 + 0.004 * (1 - s * s)) + side * s * w + axis * (0.006 + arch * h) + front * 0.012 * h * h)
        rows.append(row)
    rows = np.array(rows)
    P = np.concatenate([rows, (rows - front[None, None] * 0.004)[::-1]], 0)
    plate = grid('crown_plate', P, 'silver')
    plate.center = base + front * 0.05 + axis * 0.03
    plate.orient_from(base)
    out = [ring, plate] + hairpin(base, axis, front, side)
    for q in out:
        q.mat = 'outfit'
        q.bind[:] = HEAD
        q.density = 2.4
    return out


def tail_path(head, body, n=14):
    base, axis = bun_frame(head)
    start = base + axis * 0.012 + np.array([0, 0.035, -0.01])
    pts = [start]
    zs = np.linspace(start[2] - 0.05, start[2] - 0.6, 9)
    for k, z in enumerate(zs):
        hit, _ = cast(body, np.array([0.0, 0.6, z]), np.array([0, -1.0, 0]))
        y_back = hit[1] if hit is not None else 0.1
        y = max(y_back + 0.075 - 0.02 * k / len(zs), start[1] + 0.03 * min(k, 2))
        pts.append(np.array([0.0, y, z]))
    return resample(np.array(pts), n)


CLUMPS = (
    (0.0, 1.0, 1.0),
    (np.pi / 2, 0.93, 0.9),
    (np.pi, 0.97, 0.95),
    (3 * np.pi / 2, 0.86, 0.85),
)


def ponytail(head, body):
    main = tail_path(head, body)
    n = len(main)
    t = np.linspace(0, 1, n)
    T, A, B = transport_frames(main, np.array([1.0, 0, 0]))
    ramp = np.clip(t * 1.25, 0, 1) ** 0.8
    spread = 0.004 + 0.014 * np.sin(np.pi * np.clip(t * 1.25, 0, 1)) * (1 - 0.35 * t)
    pieces = []
    for j, (phase, length, scale) in enumerate(CLUMPS):
        ang = phase + 1.5 * np.pi * t
        wave = 0.011 * np.sin(2 * np.pi * 1.2 * t + phase) * t
        path = main + (np.cos(ang) * spread)[:, None] * A + (np.sin(ang) * spread)[:, None] * B + wave[:, None] * A
        s = np.linspace(0, length, n)
        path = np.stack([np.interp(s, t, path[:, k]) for k in range(3)], 1)
        _, cA, cB = transport_frames(path, A[0])
        width = (0.01 + 0.013 * np.sin(np.pi * np.clip(s * 1.3, 0, 1))) * (1 - 0.8 * (s / length) ** 2) * scale + 0.0015
        for k, rot in enumerate((0.0, np.pi / 3, 2 * np.pi / 3)):
            across = np.cos(rot + 0.6 * s)[:, None] * cA + np.sin(rot + 0.6 * s)[:, None] * cB
            region = CARD_REGIONS[(j + k) % len(CARD_REGIONS)]
            pieces.append(card(f'hair_tail_{j}{k}', path, across, width, 0.3, region, HAIR, np.interp(s, t, ramp)))
    core = tube('hair_tail_core', main[:-2], np.maximum(spread[:-2] * 0.85, 0.004), 8, 'hair_solid')
    grid_uv(core, 'tail_core', len(core.V) // 8, 8, closed=True)
    core.bind[:] = HAIR
    core.ramp = np.repeat(np.concatenate([[0.0], ramp[:-2], [ramp[-3]]]), 8)
    pieces.append(core)
    return pieces


def horizontal_radius(head, az, z):
    d = np.array([np.sin(az), -np.cos(az), 0.0])
    origin = np.array([head.center[0], head.center[1], z])
    hit, _ = cast(head.body, origin + d * 0.3, -d)
    return 0.08 if hit is None else float(np.linalg.norm((hit - origin)[:2]))


def chaikin(P, iters=3):
    for _ in range(iters):
        Q = [P[0]]
        for a, b in zip(P[:-1], P[1:]):
            Q += [0.75 * a + 0.25 * b, 0.25 * a + 0.75 * b]
        Q.append(P[-1])
        P = np.array(Q)
    return P


def line_z(head, az, above_deg):
    return head.surface(head.dir(az, head.edge(az) + np.radians(above_deg)), 0.0)[2]


def hanging_path(head, keys, n, offset):
    dense = chaikin(np.array(keys, float))
    seg = np.hypot(np.diff(dense[:, 0]) * 0.09, np.diff(dense[:, 1]))
    s = np.concatenate([[0.0], np.cumsum(seg)]) / seg.sum()
    u = np.linspace(0, 1, n)
    az = np.interp(u, s, dense[:, 0])
    z = np.interp(u, s, dense[:, 1])
    r = np.array([horizontal_radius(head, a, zz) for a, zz in zip(az, z)])
    for i in range(1, n):
        if z[i] < head.center[2]:
            r[i] = max(r[i], r[i - 1] - 0.003)
    r += offset(u)
    radial = np.stack([np.sin(az), -np.cos(az), np.zeros(n)], 1)
    return np.array([head.center[0], head.center[1], 0.0]) + radial * r[:, None] + np.outer(z, UP), radial


def lock_cards(name, path, radial, width, layers, regions):
    n = len(path)
    t = np.linspace(0, 1, n)
    T = normalize(np.gradient(path, axis=0))
    side = normalize(np.cross(T, radial))
    pieces = []
    for k, (scale, lift, twist, length) in enumerate(layers):
        s = np.linspace(0, length, n)
        lerp = lambda X: np.stack([np.interp(s, t, X[:, i]) for i in range(3)], 1)
        out = normalize(lerp(radial))
        across = normalize(np.cos(twist * s)[:, None] * normalize(lerp(side)) + np.sin(twist * s)[:, None] * out)
        pieces.append(card(f'{name}{k}', lerp(path) + out * lift, across, np.interp(s, t, width) * scale, -0.35, regions[k], HEAD))
    return pieces


def framing_locks(head):
    zc = head.center[2]
    pieces = []
    for sgn, tag in ((1, 'l'), (-1, 'r')):
        deg = lambda d: sgn * np.radians(d)
        keys = [(deg(6), line_z(head, deg(6), 9)), (deg(24), line_z(head, deg(24), 1)), (deg(44), line_z(head, deg(44), -5)),
                (deg(58), zc - 0.01), (deg(63), zc - 0.06), (deg(61), zc - 0.11), (deg(57), zc - 0.15)]
        path, radial = hanging_path(head, keys, 16, lambda u: 0.004 + 0.006 * u + 0.012 * u ** 3)
        u = np.linspace(0, 1, len(path))
        width = (0.013 + 0.01 * np.sin(np.pi * np.clip(u * 1.6, 0, 1))) * (1 - 0.75 * u ** 2) + 0.003
        pieces += lock_cards(f'hair_lock_{tag}', path, radial, width, ((1.0, 0.0, 0.0, 1.0), (0.7, 0.003, 0.35, 0.93), (0.5, 0.005, -0.3, 0.82)), ('lock_a', 'lock_b', 'lock_b'))
    return pieces


def temple_wisps(head):
    zc = head.center[2]
    pieces = []
    for sgn, tag in ((1, 'l'), (-1, 'r')):
        deg = lambda d: sgn * np.radians(d)
        keys = [(deg(78), line_z(head, deg(78), 5)), (deg(82), zc - 0.02), (deg(79), zc - 0.065)]
        path, radial = hanging_path(head, keys, 8, lambda u: 0.003 + 0.004 * u)
        u = np.linspace(0, 1, len(path))
        width = 0.006 * (1 - 0.6 * u) + 0.0015
        pieces += lock_cards(f'hair_wisp_{tag}', path, radial, width, ((1.0, 0.0, 0.0, 1.0), (0.8, 0.002, 0.5, 0.8)), ('lock_b', 'lock_a'))
    return pieces


def build(body):
    head = Head(body)
    pieces = [cap(head), bun(head)]
    pieces += sweep_cards(head)
    pieces += crown(head)
    pieces += ponytail(head, body)
    pieces += framing_locks(head)
    pieces += temple_wisps(head)
    return pieces


def strands(h, w, n, rng, color, wave=2.0, clump=0, opaque=False, edge=0.0, tip=None, start=(0.0, 0.06), length=(0.45, 1.0), fade_root=False):
    acc = np.zeros((h, w), np.float32)
    col = np.zeros((h, w, 3), np.float32)
    ys = np.arange(h)
    centers = rng.uniform(0.2 * w, 0.8 * w, max(clump, 1))
    for _ in range(n):
        x0 = rng.uniform(0, w) if not clump else rng.choice(centers) + rng.normal(0, w * 0.16)
        y0 = 0 if opaque else int(rng.uniform(*start) * h)
        span = h if opaque else max(int(h * rng.uniform(*length)), 2)
        y = ys[y0:y0 + span]
        drift = rng.normal(0, 0.03) * (y - y0) * 0.05
        x = x0 + wave * np.sin(y * rng.uniform(0.01, 0.03) + rng.uniform(0, 6.28)) + drift
        x = x % w
        xi = np.floor(x).astype(int)
        fx = x - xi
        tone = rng.uniform(0.55, 1.6)
        cov = 0.9 if opaque else rng.uniform(0.5, 0.9)
        if opaque:
            taper = np.ones_like(y, np.float32)
        elif fade_root:
            taper = np.clip((y - y0) / (0.5 * span), 0, 1)
        else:
            taper = np.clip((y0 + span - y) / (0.3 * span), 0, 1)
        for dx, wgt in ((0, 1 - fx), (1, fx)):
            xx = (xi + dx) % w
            np.add.at(acc, (y, xx), wgt * cov * taper)
            np.add.at(col, (y, xx), (wgt * cov * taper * tone)[:, None] * color[None, :])
    img = np.zeros((h, w, 4), np.float32)
    img[..., :3] = np.where(acc[..., None] > 0, col / np.maximum(acc[..., None], 1e-6), color[None, None, :])
    alpha = np.ones((h, w), np.float32) if opaque else np.clip(acc, 0, 1)
    if edge:
        u = (np.arange(w) + 0.5) / w
        alpha *= (smoothstep(0.0, edge, u) * smoothstep(1.0, 1.0 - edge, u))[None, :]
    if tip is not None:
        alpha *= tip[:, None]
    img[..., 3] = alpha
    return img


def sheen(tile, rng, center, width, strength):
    h, w = tile.shape[:2]
    v = (np.arange(h) + 0.5) / h
    u = (np.arange(w) + 0.5) / w
    phase = rng.uniform(0, 2 * np.pi, 2)
    shift = 0.025 * np.sin(2 * np.pi * 2 * u + phase[0]) + 0.012 * np.sin(2 * np.pi * 7 * u + phase[1])
    g = np.exp(-(((v[:, None] - center - shift[None, :]) / width) ** 2))
    flicker = 0.6 + 0.8 * rng.random(w)[None, :]
    warm = np.array([1.0, 0.82, 0.66], np.float32)
    tile[..., :3] *= 1 + (strength * g * flicker)[..., None] * warm


def texture(size, palette_rgb):
    rng = np.random.default_rng(7)
    img = np.zeros((size, size, 4), np.float32)
    base = np.array(palette_rgb['hair'], np.float32)
    for name, (u0, v0, u1, v1) in REGIONS.items():
        x0, x1 = int(u0 * size), int(u1 * size)
        y0, y1 = int(v0 * size), int(v1 * size)
        h, w = y1 - y0, x1 - x0
        v = (np.arange(h) + 0.5) / h
        if name in ('cap', 'bun', 'tail_core'):
            tile = strands(h, w, int(w * 2.5), rng, base, wave=1.5, opaque=True)
            if name == 'cap':
                roots = strands(h, w, int(w * 2.5), rng, base, wave=0.8, start=(0.0, FRINGE_V * 0.7), length=(0.06, 0.18), fade_root=True)
                tile[..., 3] = np.maximum(smoothstep(0.45, 1.0, v / FRINGE_V)[:, None], roots[..., 3])
                sheen(tile, rng, 0.5, 0.09, 2.2)
            else:
                sheen(tile, rng, 0.35, 0.12, 1.6)
        elif name.startswith('lock'):
            tile = strands(h, w, int(w * 2.4), rng, base, wave=1.2, clump=3, edge=0.3, tip=smoothstep(1.0, 0.8, v))
            sheen(tile, rng, 0.22, 0.08, 2.0)
        else:
            tile = strands(h, w, int(w * 2.6), rng, base, wave=2.5, clump=5, edge=0.22, tip=smoothstep(1.0, 0.85, v))
            sheen(tile, rng, 0.18, 0.08, 1.8)
        img[y0:y1, x0:x1] = tile
    return img
