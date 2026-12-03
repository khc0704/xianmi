import numpy as np

from fitting import Surface, adjacency, cast, normalize, relax
from outfit import FRONT, UP, direction, panel_ramp, surf_pt
from piece import FOLLOW, SIDE_R, SURF, Piece, grid, merge, resample, subdivide

X = np.array([1.0, 0.0, 0.0])
Y = np.array([0.0, 1.0, 0.0])


def neck_frame(body, lm):
    zc = lm.J['clavicle_l'][2]
    z = zc + 0.06
    pts = body.section(np.array([0.0, 0.0, z]), UP)
    pts = pts[np.hypot(pts[:, 0], pts[:, 1] - lm.J['neck_01'][1]) < 0.12]
    cy = (pts[:, 1].min() + pts[:, 1].max()) / 2
    return zc, cy


def neck_point(body, lm, theta, z, cy, offset):
    c = np.array([0.0, cy, z])
    th = np.linspace(-np.pi, np.pi, 72, endpoint=False)
    r, _, _ = body.ring(c, UP, FRONT, th, keep=lambda p: np.hypot(p[:, 0], p[:, 1] - cy) < 0.12)
    rr = np.interp(theta, th, r, period=2 * np.pi)
    return c + direction(theta) * (rr + offset)


def stroke_path(body, lm, side, end, n, offset, front_theta=np.radians(40)):
    zc, cy = neck_frame(body, lm)
    neck = []
    for k in np.linspace(0, 1, 9):
        th = side * (np.pi - (np.pi - front_theta) * k)
        z = zc + 0.032 + 0.05 * (1 - k) ** 0.8
        neck.append(neck_point(body, lm, th, z, cy, offset))
    start = neck[-1]
    chest = []
    for k in np.linspace(0, 1, 9)[1:]:
        x = start[0] + (end[0] - start[0]) * k
        z = start[2] + (end[1] - start[2]) * (k ** 0.9)
        chest.append(surf_pt(body, x, z, 'front', offset))
    path = np.array(neck + chest)
    return resample(path, n)


def surface_normals(body, path):
    _, n = body.nearest(path)
    return n


def band(name, body, path, ref, width, offset, surf, rim=0.004, lift_surface=None, rows=2):
    t = np.gradient(path, axis=0)
    t = normalize(t)
    n = surface_normals(body, path)
    across = normalize(np.cross(n, t))
    flip = np.einsum('ij,ij->i', across, np.broadcast_to(ref, across.shape)) < 0
    across[flip] *= -1
    P = [path]
    for k in range(1, rows):
        row = path + across * width * k / (rows - 1)
        target = lift_surface if lift_surface is not None else body
        row = target.snap(row, offset) if lift_surface is not None else body.push_out(row, offset)
        P.append(row)
    if rim:
        P.insert(0, path - n * rim)
    p = grid(name, np.array(P), surf)
    return p


def collars(body, lm):
    zc, _ = neck_frame(body, lm)
    long_end = np.array([-0.118, zc - 0.215])
    short_end = np.array([0.004, zc - 0.115])
    pieces = []
    long_path = stroke_path(body, lm, 1, long_end, 22, 0.012)
    short_path = stroke_path(body, lm, -1, short_end, 16, 0.0115)
    for name, path, sgn in (('collar_long', long_path, 1), ('collar_short', short_path, -1)):
        ref = np.array([0.35 * sgn, 0.0, -1.0])
        robe = band(name, body, path, ref, 0.042, 0.011, 'robe_band', rim=0.005, rows=3)
        inner = band(name + '_inner', body, path, -ref, 0.013, 0.008, 'inner_white', rim=0.0)
        inner.V[len(path):] = body.push_out(inner.V[len(path):], 0.008)
        piece = merge(name, [robe, inner])
        piece.orient(body)
        piece.density = 2.2
        piece.stroke = path
        pieces.append(piece)
    lm.strokes = {'long': long_path, 'short': short_path}
    return pieces


def boundary_loops(V, F):
    E, bnd = adjacency(len(V), F)
    nb = {}
    for a, b in E[bnd]:
        nb.setdefault(a, []).append(b)
        nb.setdefault(b, []).append(a)
    loops, seen = [], set()
    for s in nb:
        if s in seen:
            continue
        loop, prev, cur = [s], None, s
        seen.add(s)
        while True:
            nxt = [v for v in nb[cur] if v != prev]
            if not nxt or nxt[0] == s:
                break
            prev, cur = cur, nxt[0]
            if cur in seen:
                break
            seen.add(cur)
            loop.append(cur)
        loops.append(loop)
    return loops


def coat_front_chain(coat):
    V, F = coat.V, coat.F
    loops = boundary_loops(V, F)
    outer = max(loops, key=lambda l: (np.abs(V[l, 0]) < 1e-6).sum())
    zmin = V[outer, 2].min()
    on_center = np.abs(V[outer, 0]) < 1e-6
    bottom = V[outer, 2] < zmin + 0.004
    start_i = min((i for i in range(len(outer)) if bottom[i] and not on_center[i]), key=lambda i: np.arctan2(V[outer[i], 0], -V[outer[i], 1]))
    n = len(outer)
    for step in (1, -1):
        chain = [outer[start_i]]
        i = start_i
        ok = True
        while True:
            i = (i + step) % n
            chain.append(outer[i])
            if on_center[i]:
                break
            if bottom[i] and len(chain) < 4:
                ok = False
                break
            if len(chain) > n:
                ok = False
                break
        if ok and V[chain[-1], 2] > zmin + 0.2:
            return V[chain]
    raise RuntimeError('coat front edge not found')


def coat_collar(body, lm, coat):
    chain = coat_front_chain(coat)
    path = resample(chain, 30)
    path[-1, 0] = 0.0
    surf = Surface.from_faces(coat.V, coat.F)
    p = band('coat_collar', surf, path + surf_normal(surf, path) * 0.003, np.array([1.0, 0.0, -1.0]), 0.05, 0.004, 'coat_band', rim=0.007, lift_surface=surf, rows=3)
    p.V[np.abs(p.V[:, 0]) < 2e-3, 0] = 0.0
    p.path = path
    p.orient(body)
    p.mirror_half = True
    p.density = 1.8
    return [p]


def surf_normal(surf, P):
    _, n = surf.nearest(P)
    return n


PAULDRON_LAMES = ((0.085, 0.27, 1.5, 0.042, 'bronze', 0.012), (0.225, 0.33, 1.42, 0.036, 'leather_dark', 0.018), (0.29, 0.385, 1.32, 0.031, 'leather_dark', 0.018))


def pauldron(body, lm, sleeve, lames=PAULDRON_LAMES):
    a = lm.J['upperarm_l']
    axis = normalize(lm.J['hand_l'] - a)
    over = Surface.from_faces(sleeve.V, sleeve.F)
    pieces = []
    for k, (x0, x1, half, off, surf, gap) in enumerate(lames):
        cols, rows = 11, 4
        phis = np.linspace(-half, half, cols)
        P = []
        for r in range(rows):
            s = r / (rows - 1)
            row = []
            for phi in phis:
                scallop = 0.03 * (phi / half) ** 2
                x = x0 + (x1 - scallop - x0) * s
                c = a + axis * (x - a[0]) / axis[0]
                d = np.cos(phi) * UP + np.sin(phi) * FRONT
                hit, nrm = cast(body, c + d * 0.4, -d)
                if hit is None:
                    hit, nrm = c + d * 0.06, d
                dome = 0.012 * np.sin(np.pi * s) * np.cos(phi / half * 1.2)
                row.append(hit + d * (off + dome))
            P.append(row)
        P = over.push_out(np.reshape(P, (-1, 3)), gap).reshape(rows, cols, 3)
        c_end = (a + axis * (x1 - a[0]) / axis[0])
        rim = P[-1] + normalize(P[-1] - c_end) * -0.006
        P = np.concatenate([P, rim[None]], 0)
        p = grid(f'pauldron_{k}', P, surf, bind=FOLLOW)
        p.lower = P[-2]
        p.center = a
        for i in range(len(p.F)):
            if i // (cols - 1) >= rows - 2:
                p.surf[i] = SURF['bronze']
        p.orient(body)
        p.density = 2.0
        pieces.append(p)
    return pieces


def chest_strap(body, lm):
    top = np.array([0.17, lm.J['upperarm_l'][1], lm.shoulder + 0.035])
    low = np.array([-0.17, lm.cy, lm.shoulder - 0.13])
    axis = normalize(top - low)
    normal = normalize(np.cross(axis, Y))
    c = (top + low) / 2
    th = np.linspace(-np.pi, np.pi, 30, endpoint=False)
    r, ref, side = body.ring(c, normal, axis, th, keep=lambda p: (p[:, 0] < 0.2) & (p[:, 0] > -0.24))
    ring = body.ring_points(c, normal, axis, th, r + 0.024)
    width = 0.034
    rows = [ring - normal * width / 2, ring + normal * width / 2]
    rows = [body.push_out(r_, 0.024) for r_ in rows]
    P = np.array(rows)
    p = grid('chest_strap', P, 'leather_brown', closed=True)
    p.edges = [np.concatenate([r_, r_[:1]]) for r_ in P]
    mid = P.mean(0)
    front = mid[(mid[:, 1] < lm.cy) ]
    p.buckle = front[np.argmin(np.abs(front[:, 0] + 0.01))]
    p.orient(body)
    p.density = 1.4
    return [p]


def belt(body, lm, sk):
    hi = np.array([-0.16, lm.sash_hi + 0.004])
    lo = np.array([0.16, lm.sash_lo - 0.03])
    cols = 36
    th = np.linspace(-np.pi, np.pi, cols, endpoint=False)
    zc = (hi[1] + lo[1]) / 2
    slope = (hi[1] - lo[1]) / (hi[0] - lo[0])
    rows = []
    for dz in (-0.014, 0.014):
        row = []
        for t in th:
            d = direction(t)
            x_guess = d[0] * 0.16
            z = zc + slope * x_guess + dz
            base = np.max([sk.radius(zz, t) for zz in (lm.sash_lo, (lm.sash_lo + lm.sash_hi) / 2, lm.sash_hi)])
            row.append(np.array([0.0, lm.cy, z]) + d * (base + 0.037))
        rows.append(row)
    P = np.array(rows)
    p = grid('belt', P, 'leather_brown', closed=True)
    p.edges = [np.concatenate([r_, r_[:1]]) for r_ in P]
    mid = P.mean(0)
    front = mid[mid[:, 1] < lm.cy]
    p.buckle = front[np.argmin(np.abs(front[:, 0] - 0.045))]
    p.orient(body)
    p.density = 1.3
    return [p]


def pendant(body, lm, sk):
    t = np.radians(-38)
    d = direction(t)
    base = sk.radius(lm.sash_lo - 0.02, t) + 0.048
    top = np.array([0.0, lm.cy, lm.sash_lo - 0.015]) + d * base
    pieces = []
    cord_len = 0.11
    path = np.array([top + np.array([0, 0, -cord_len * k]) + d * 0.004 * k for k in np.linspace(0, 1, 5)])
    cord = tube_piece('pendant_cord', path, 0.0035, 6, 'cord_red')
    pieces.append(cord)
    disc_c = path[-1] + np.array([0, 0, -0.032])
    pieces.append(disc_piece('pendant_jade', disc_c, d, 0.03, 0.01, 0.006, 'jade'))
    bead = disc_c + np.array([0, 0, -0.04])
    pieces.append(tube_piece('pendant_bead', np.array([bead + np.array([0, 0, 0.008]), bead, bead - np.array([0, 0, 0.008])]), np.array([0.002, 0.007, 0.002]), 6, 'jade'))
    tassel_top = bead - np.array([0, 0, 0.008])
    pieces.append(tube_piece('pendant_tassel', np.array([tassel_top, tassel_top - np.array([0, 0, 0.02]), tassel_top - np.array([0, 0, 0.12])]), np.array([0.004, 0.007, 0.014]), 8, 'cord_red'))
    p = merge('pendant', pieces)
    p.bind[:] = SIDE_R
    p.ramp = panel_ramp(lm, p.V[:, 2])
    p.density = 2.0
    return [p]


def tube_piece(name, path, radius, n, surf, cap=True):
    path = np.asarray(path, float)
    t = normalize(np.gradient(path, axis=0))
    ref = X if abs(t[0] @ X) < 0.9 else Y
    rings = []
    radius = np.broadcast_to(np.asarray(radius, float), (len(path),))
    for p_, tt, r in zip(path, t, radius):
        a = normalize(ref - tt * (ref @ tt))
        b = np.cross(tt, a)
        ang = np.linspace(0, 2 * np.pi, n, endpoint=False)
        rings.append(p_ + (np.cos(ang)[:, None] * a + np.sin(ang)[:, None] * b) * r)
    P = np.array(rings)
    if cap:
        P = np.concatenate([path[:1, None].repeat(n, 1), P, path[-1:, None].repeat(n, 1)], 0)
    p = grid(name, P, surf, closed=True)
    p.orient_from(path.mean(0))
    return p


def disc_piece(name, c, facing, r_out, r_in, thick, surf):
    facing = normalize(facing)
    a = normalize(np.cross(facing, UP))
    b = np.cross(facing, a)
    n = 12
    ang = np.linspace(0, 2 * np.pi, n, endpoint=False)
    circle = lambda r, f: c + (np.cos(ang)[:, None] * a + np.sin(ang)[:, None] * b) * r + facing * f
    P = np.array([circle(r_in, -thick / 2), circle(r_out, -thick / 2), circle(r_out + 0.002, 0), circle(r_out, thick / 2), circle(r_in, thick / 2), circle(r_in - 0.001, 0), circle(r_in, -thick / 2)])
    p = grid(name, P, surf, closed=True)
    p.orient_from(c + facing * 0.0)
    return p


def boots(body, lm):
    foot = lm.J['foot_l']
    fx = foot[0]
    pts = body.V[(body.V[:, 2] < 0.06) & (body.V[:, 0] > 0.02)]
    toe_y, heel_y = pts[:, 1].min(), pts[:, 1].max()
    xlo, xhi = pts[:, 0].min(), pts[:, 0].max()
    mid = np.array([(xlo + xhi) / 2, (toe_y + heel_y) / 2])
    half_l, half_w = (heel_y - toe_y) / 2 + 0.014, (xhi - xlo) / 2 + 0.012
    ankle = body.V[(np.abs(body.V[:, 2] - lm.ankle - 0.03) < 0.01) & (body.V[:, 0] > 0.02)]
    ac = np.array([(ankle[:, 0].min() + ankle[:, 0].max()) / 2, (ankle[:, 1].min() + ankle[:, 1].max()) / 2])
    th = np.radians(np.arange(0, 360, 30))
    d = np.stack([np.sin(th), -np.cos(th)], 1)

    def ellipse(z, cx, cy, ax, ay, toe=1.0):
        out = []
        for (dx, dy) in d:
            k = toe if dy < 0 else 1.0
            out.append([cx + dx * ax, cy + dy * ay * k, z])
        return out

    rings = [
        ellipse(-0.004, mid[0], mid[1], half_w + 0.006, half_l + 0.012, 1.12),
        ellipse(0.016, mid[0], mid[1], half_w + 0.01, half_l + 0.016, 1.12),
        ellipse(0.062, mid[0], mid[1] + 0.01, half_w * 0.98, half_l * 0.95, 1.05),
        ellipse(lm.ankle + 0.01, ac[0], ac[1], 0.058, 0.064),
        ellipse(lm.ankle + 0.125, ac[0], ac[1] - 0.004, 0.056, 0.058),
    ]
    V = [p for r in rings for p in r]
    F = []
    n = len(th)
    for k in range(len(rings) - 1):
        for i in range(n):
            j = (i + 1) % n
            F.append([k * n + i, k * n + j, (k + 1) * n + j, (k + 1) * n + i])
    F.append(list(range(n - 1, -1, -1)))
    V, F = subdivide(np.array(V), F, 1)
    V = body.push_out(V, 0.01)
    V = relax(body, V, F, 0.009, iters=8, rate=0.15, boundary_iters=2, floor=-0.004)
    p = Piece('boot', V, F, 'boot')
    from atlas import seam_path
    loops = boundary_loops(V, F)
    top = loops[0]
    back = top[int(np.argmax(V[top, 1]))]
    sole = int(np.argmin(V[:, 2] + np.abs(V[:, 1] - mid[1]) * 0.2))
    p.seams = seam_path(V, F, back, sole)
    p.top = V[:, 2].max()
    p.orient(body)
    p.mirror_half = True
    p.density = 0.9
    return [p]


def build(body, lm, sk, coat, sleeve, lames=PAULDRON_LAMES):
    pieces = []
    pieces += collars(body, lm)
    pieces += coat_collar(body, lm, coat)
    pieces += pauldron(body, lm, sleeve, lames)
    pieces += chest_strap(body, lm)
    pieces += belt(body, lm, sk)
    pieces += pendant(body, lm, sk)
    pieces += boots(body, lm)
    return pieces
