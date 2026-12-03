import numpy as np

from fitting import normalize

SURFACES = (
    'inner_white',
    'robe_celadon',
    'coat_teal',
    'coat_band',
    'robe_band',
    'brocade',
    'gold_trim',
    'leather_dark',
    'leather_brown',
    'bronze',
    'silver',
    'jade',
    'cord_red',
    'trousers',
    'wrap_cloth',
    'boot',
    'hair_solid',
    'hair_card',
    'tassel',
)
SURF = {name: i for i, name in enumerate(SURFACES)}

FOLLOW, PANEL_F, PANEL_B, SIDE_L, SIDE_R, HAIR, HEAD, RIGID, SKIRT_BLEND = range(9)


class Piece:
    def __init__(self, name, V, F, surf, uv=None, bind=FOLLOW, ramp=None, mat='outfit'):
        self.name = name
        self.V = np.asarray(V, float)
        self.F = [list(f) for f in F]
        self.surf = np.array([SURF[s] for s in surf]) if not isinstance(surf, str) else np.full(len(self.F), SURF[surf])
        self.uv = uv
        self.bind = np.full(len(self.V), float(bind))
        self.ramp = np.zeros(len(self.V)) if ramp is None else np.asarray(ramp, float)
        self.mat = mat
        self.seams = set()
        self.trims = []
        self.mirror = False
        self.density = 1.0
        self.detail = None
        self.V_tex = None
        self.uv_island = None

    def flip(self):
        self.F = [f[::-1] for f in self.F]
        if self.uv is not None:
            self.uv = [u[::-1] for u in self.uv]

    def face_normals(self):
        out = []
        for f in self.F:
            p = self.V[f]
            n = np.zeros(3)
            for i in range(len(f)):
                n += np.cross(p[i], p[(i + 1) % len(f)])
            out.append(n)
        return normalize(np.array(out))

    def centers(self):
        return np.array([self.V[f].mean(0) for f in self.F])

    def orient(self, body):
        c = self.centers()
        _, nb = body.nearest(c)
        if np.einsum('ij,ij->i', self.face_normals(), nb).sum() < 0:
            self.flip()

    def orient_from(self, origin):
        c = self.centers()
        if np.einsum('ij,ij->i', self.face_normals(), c - origin).sum() < 0:
            self.flip()

    def tris(self):
        return sum(len(f) - 2 for f in self.F)


def grid_normals(P):
    du = np.gradient(P, axis=1)
    dv = np.gradient(P, axis=0)
    return normalize(np.cross(du, dv))


def grid(name, P, surf, closed=False, bind=FOLLOW, ramp=None, center_u=True):
    P = np.asarray(P, float)
    rows, cols = P.shape[:2]
    idx = np.arange(rows * cols).reshape(rows, cols)
    ncol = cols if closed else cols - 1
    nxt = lambda c: (c + 1) % cols
    seg_u = np.linalg.norm(np.roll(P, -1, axis=1) - P, axis=2)[:, :ncol]
    U = np.concatenate([np.zeros((rows, 1)), np.cumsum(seg_u, 1)], 1)
    if center_u:
        U = U - U[:, -1:] / 2
    seg_v = np.linalg.norm(P[1:] - P[:-1], axis=2)
    Vv = np.concatenate([np.zeros((1, cols)), np.cumsum(seg_v, 0)], 0)
    Vv = np.concatenate([Vv, Vv[:, :1]], 1) if closed else Vv
    faces, uvs = [], []
    for r in range(rows - 1):
        for c in range(ncol):
            faces.append([idx[r, c], idx[r, nxt(c)], idx[r + 1, nxt(c)], idx[r + 1, c]])
            uvs.append([(U[r, c], Vv[r, c]), (U[r, c + 1], Vv[r, c + 1]), (U[r + 1, c + 1], Vv[r + 1, c + 1]), (U[r + 1, c], Vv[r + 1, c])])
    ramp = None if ramp is None else np.asarray(ramp, float).reshape(-1)
    piece = Piece(name, P.reshape(-1, 3), faces, surf, uv=uvs, bind=bind, ramp=ramp)
    if closed:
        piece.seams = {tuple(sorted((idx[r, 0], idx[r + 1, 0]))) for r in range(rows - 1)}
    piece.rows, piece.cols, piece.closed = rows, cols, closed
    return piece


def rectify_uv(piece):
    ncol = piece.cols if piece.closed else piece.cols - 1
    corners = ((0, 0), (0, 1), (1, 1), (1, 0))
    widths = [sum(abs(piece.uv[r * ncol + c][1][0] - piece.uv[r * ncol + c][0][0]) for c in range(ncol)) for r in range(piece.rows - 1)]
    W = max(widths)
    piece.uv = [[((c + dc) / ncol * W - W / 2, piece.uv[i][k][1]) for k, (dr, dc) in enumerate(corners)]
                for i, (r, c) in enumerate((i // ncol, i % ncol) for i in range(len(piece.F)))]


def add_rim(P, side, t, closed=False):
    N = grid_normals(P) if not closed else ring_normals(P)
    if side == 'bottom':
        return np.concatenate([P[:1] - N[:1] * t, P], 0)
    if side == 'top':
        return np.concatenate([P, P[-1:] - N[-1:] * t], 0)
    if side == 'left':
        return np.concatenate([P[:, :1] - N[:, :1] * t, P], 1)
    return np.concatenate([P, P[:, -1:] - N[:, -1:] * t], 1)


def ring_normals(P):
    du = (np.roll(P, -1, axis=1) - np.roll(P, 1, axis=1)) / 2
    dv = np.gradient(P, axis=0)
    return normalize(np.cross(du, dv))


def merge(name, pieces):
    V, F, S, UV, B, R, seams, off = [], [], [], [], [], [], set(), 0
    for p in pieces:
        V.append(p.V)
        F += [[i + off for i in f] for f in p.F]
        S.append(p.surf)
        UV += p.uv
        B.append(p.bind)
        R.append(p.ramp)
        seams |= {(a + off, b + off) for a, b in p.seams}
        off += len(p.V)
    out = Piece(name, np.concatenate(V), F, 'inner_white', uv=UV)
    out.surf = np.concatenate(S)
    out.bind = np.concatenate(B)
    out.ramp = np.concatenate(R)
    out.seams = seams
    return out


def mirror_x(piece, eps=1e-5):
    V = piece.V
    n = len(V)
    center = np.abs(V[:, 0]) < eps
    remap = np.arange(n)
    extra = np.where(~center)[0]
    remap[extra] = n + np.arange(len(extra))
    V2 = np.concatenate([V, V[extra] * np.array([-1, 1, 1])])
    F2 = piece.F + [[remap[i] for i in f][::-1] for f in piece.F]
    uv2 = None if piece.uv is None else piece.uv + [u[::-1] for u in piece.uv]
    out = Piece(piece.name, V2, F2, 'inner_white', uv=uv2, mat=piece.mat)
    out.surf = np.concatenate([piece.surf, piece.surf])
    out.bind = np.concatenate([piece.bind, piece.bind[extra]])
    out.ramp = np.concatenate([piece.ramp, piece.ramp[extra]])
    side = {SIDE_L: SIDE_R, SIDE_R: SIDE_L}
    out.bind[n:] = [side.get(int(b), b) for b in out.bind[n:]]
    out.seams = piece.seams | {tuple(sorted((remap[a], remap[b]))) for a, b in piece.seams}
    out.trims = piece.trims
    out.density = piece.density
    out.detail = piece.detail
    out.mirror = True
    out.half_faces = len(piece.F)
    return out


def ribbon(name, path, across, width, surf, rows=2, bind=FOLLOW):
    path = np.asarray(path, float)
    across = normalize(np.asarray(across, float))
    P = np.stack([path + across * np.asarray(width).reshape(-1, 1) * k / (rows - 1) for k in range(rows)], 0)
    return grid(name, P, surf, bind=bind)


def polyline_frame(path, closed=False):
    path = np.asarray(path, float)
    if closed:
        t = np.roll(path, -1, 0) - np.roll(path, 1, 0)
    else:
        t = np.gradient(path, axis=0)
    return normalize(t)


def resample(path, n, closed=False):
    path = np.asarray(path, float)
    pts = np.concatenate([path, path[:1]]) if closed else path
    seg = np.linalg.norm(np.diff(pts, axis=0), axis=1)
    s = np.concatenate([[0], np.cumsum(seg)])
    target = np.linspace(0, s[-1], n + 1 if closed else n)
    if closed:
        target = target[:-1]
    return np.stack([np.interp(target, s, pts[:, k]) for k in range(3)], 1)


def tube(path, radii, ref, n, phase=0.0):
    path = np.asarray(path, float)
    T = polyline_frame(path)
    ref = np.asarray(ref, float)
    rings = []
    prev = None
    for i, (p, t) in enumerate(zip(path, T)):
        a = ref - t * (ref @ t) if prev is None else prev - t * (prev @ t)
        a = normalize(a)
        b = np.cross(t, a)
        prev = a
        ang = np.linspace(0, 2 * np.pi, n, endpoint=False) + phase
        r = radii[i] if np.ndim(radii[i]) else np.full(n, radii[i])
        rings.append(p + (np.cos(ang)[:, None] * a + np.sin(ang)[:, None] * b) * np.asarray(r)[:, None])
    return np.array(rings)


def subdivide(V, F, levels):
    import bpy
    me = bpy.data.meshes.new('cage')
    me.from_pydata(np.asarray(V, float).tolist(), [], [list(f) for f in F])
    obj = bpy.data.objects.new('cage', me)
    bpy.context.scene.collection.objects.link(obj)
    mod = obj.modifiers.new('subsurf', 'SUBSURF')
    mod.levels = levels
    mod.render_levels = levels
    mod.boundary_smooth = 'PRESERVE_CORNERS'
    dg = bpy.context.evaluated_depsgraph_get()
    ev = obj.evaluated_get(dg)
    sub = ev.to_mesh()
    co = np.empty(len(sub.vertices) * 3)
    sub.vertices.foreach_get('co', co)
    faces = [list(p.vertices) for p in sub.polygons]
    ev.to_mesh_clear()
    bpy.data.objects.remove(obj)
    bpy.data.meshes.remove(me)
    return co.reshape(-1, 3), faces


def mirror_cage(V, F, eps=1e-6):
    V = np.asarray(V, float)
    n = len(V)
    center = np.abs(V[:, 0]) < eps
    remap = np.arange(n)
    extra = np.where(~center)[0]
    remap[extra] = n + np.arange(len(extra))
    V2 = np.concatenate([V, V[extra] * np.array([-1, 1, 1])])
    F2 = [list(f) for f in F] + [[int(remap[i]) for i in f][::-1] for f in F]
    return V2, F2


def half(V, F, eps=1e-6):
    V = np.array(V, float)
    V[np.abs(V[:, 0]) < eps, 0] = 0.0
    keep = [f for f in F if all(V[i, 0] >= -eps for i in f)]
    used = sorted({i for f in keep for i in f})
    remap = {o: k for k, o in enumerate(used)}
    return V[used], [[remap[i] for i in f] for f in keep]
