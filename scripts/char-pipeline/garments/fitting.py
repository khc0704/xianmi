import json

import bpy
import numpy as np
from mathutils import Vector
from mathutils.bvhtree import BVHTree


def from_gltf(p):
    return np.array([p[0], -p[2], p[1]], float)


def to_gltf(p):
    return [float(p[0]), float(p[2]), float(-p[1])]


def normalize(v, axis=-1):
    return v / (np.linalg.norm(v, axis=axis, keepdims=True) + 1e-12)


def smoothstep(e0, e1, x):
    t = np.clip((np.asarray(x, float) - e0) / (e1 - e0), 0.0, 1.0)
    return t * t * (3 - 2 * t)


def mesh_arrays(objects):
    dg = bpy.context.evaluated_depsgraph_get()
    verts, faces, offset = [], [], 0
    for o in objects:
        e = o.evaluated_get(dg)
        me = e.to_mesh()
        co = np.empty(len(me.vertices) * 3)
        me.vertices.foreach_get('co', co)
        co = co.reshape(-1, 3)
        m = np.array(o.matrix_world)
        co = co @ m[:3, :3].T + m[:3, 3]
        me.calc_loop_triangles()
        tri = np.empty(len(me.loop_triangles) * 3, int)
        me.loop_triangles.foreach_get('vertices', tri)
        verts.append(co)
        faces.append(tri.reshape(-1, 3) + offset)
        offset += len(co)
        e.to_mesh_clear()
    return np.concatenate(verts), np.concatenate(faces)


class Surface:
    def __init__(self, V, T):
        self.V = np.asarray(V, float)
        self.T = np.asarray(T, int)
        self.bvh = BVHTree.FromPolygons(self.V.tolist(), self.T.tolist())
        fn = np.cross(self.V[self.T[:, 1]] - self.V[self.T[:, 0]], self.V[self.T[:, 2]] - self.V[self.T[:, 0]])
        vn = np.zeros_like(self.V)
        for k in range(3):
            np.add.at(vn, self.T[:, k], fn)
        self.N = normalize(vn)

    @staticmethod
    def from_faces(V, faces):
        tris = [[f[0], f[i], f[i + 1]] for f in faces for i in range(1, len(f) - 1)]
        return Surface(V, tris)

    def nearest(self, P):
        P = np.asarray(P, float)
        loc = np.empty_like(P)
        nrm = np.empty_like(P)
        for i, p in enumerate(P):
            hit = self.bvh.find_nearest(Vector(p))
            loc[i] = hit[0]
            nrm[i] = self.smooth_normal(hit[0], hit[2])
        return loc, nrm

    def smooth_normal(self, loc, tri):
        a, b, c = self.V[self.T[tri]]
        p = np.array(loc)
        v0, v1, v2 = b - a, c - a, p - a
        d00, d01, d11 = v0 @ v0, v0 @ v1, v1 @ v1
        d20, d21 = v2 @ v0, v2 @ v1
        den = d00 * d11 - d01 * d01 + 1e-20
        w1 = (d11 * d20 - d01 * d21) / den
        w2 = (d00 * d21 - d01 * d20) / den
        n = self.N[self.T[tri]].T @ np.array([1 - w1 - w2, w1, w2])
        return n / (np.linalg.norm(n) + 1e-12)

    def push_out(self, P, offset):
        P = np.array(P, float)
        off = np.broadcast_to(np.asarray(offset, float), (len(P),))
        loc, nrm = self.nearest(P)
        inside = np.einsum('ij,ij->i', P - loc, nrm) < off
        P[inside] = loc[inside] + nrm[inside] * off[inside, None]
        return P

    def snap(self, P, offset):
        off = np.broadcast_to(np.asarray(offset, float), (len(P),))
        loc, nrm = self.nearest(P)
        return loc + nrm * off[:, None]

    def ray_out(self, origins, dirs, far=1.0):
        out = np.full(len(origins), np.nan)
        for i, (o, d) in enumerate(zip(origins, dirs)):
            hit = self.bvh.ray_cast(Vector(o), Vector(d), far)
            if hit[0] is not None:
                out[i] = hit[3]
        return out

    def radial(self, center, axis, ref, angles, far=0.6, hull=True):
        axis = normalize(np.asarray(axis, float))
        ref = normalize(ref - axis * (ref @ axis))
        side = np.cross(axis, ref)
        dirs = np.cos(angles)[:, None] * ref + np.sin(angles)[:, None] * side
        r = self.ray_out(np.repeat(center[None], len(angles), 0), dirs, far)
        r = np.where(np.isnan(r), np.nanmin(r) if np.isfinite(np.nanmin(r)) else 0.05, r)
        if hull:
            r = hull_radii(r, angles)
        return r, ref, side

    def section(self, origin, normal):
        normal = normalize(np.asarray(normal, float))
        d = (self.V - origin) @ normal
        out = []
        for i, j in ((0, 1), (1, 2), (2, 0)):
            a, b = self.T[:, i], self.T[:, j]
            da, db = d[a], d[b]
            m = da * db < 0
            s = (da[m] / (da[m] - db[m]))[:, None]
            out.append(self.V[a[m]] + s * (self.V[b[m]] - self.V[a[m]]))
        return np.concatenate(out) if out else np.zeros((0, 3))

    def ring(self, origin, normal, ref, angles, keep=None, hull=True):
        normal = normalize(np.asarray(normal, float))
        ref = normalize(ref - normal * (ref @ normal))
        side = np.cross(normal, ref)
        pts = self.section(origin, normal)
        if keep is not None:
            pts = pts[keep(pts)]
        rel = pts - origin
        xy = np.stack([rel @ ref, rel @ side], 1)
        if hull:
            r = polar_hull(xy, angles)
        else:
            r = polar_max(xy, angles)
        return r, ref, side

    def ring_points(self, origin, normal, ref, angles, r):
        normal = normalize(np.asarray(normal, float))
        ref = normalize(ref - normal * (ref @ normal))
        side = np.cross(normal, ref)
        return origin + (np.cos(angles)[:, None] * ref + np.sin(angles)[:, None] * side) * np.asarray(r)[:, None]


def hull_radii(r, angles):
    pts = np.stack([np.cos(angles) * r, np.sin(angles) * r], 1)
    return polar_hull(pts, angles)


def cross2(a, b):
    return a[0] * b[1] - a[1] * b[0]


def convex_hull_2d(pts):
    pts = np.unique(np.round(pts, 6), axis=0)
    if len(pts) < 3:
        return pts
    pts = pts[np.lexsort((pts[:, 1], pts[:, 0]))]

    def half(points):
        out = []
        for p in points:
            while len(out) >= 2 and cross2(out[-1] - out[-2], p - out[-2]) <= 0:
                out.pop()
            out.append(p)
        return out

    lower = half(pts)
    upper = half(pts[::-1])
    return np.array(lower[:-1] + upper[:-1])


def polar_hull(pts, angles):
    hull = convex_hull_2d(pts)
    out = np.zeros(len(angles))
    a, b = hull, np.roll(hull, -1, 0)
    for i, t in enumerate(angles):
        d = np.array([np.cos(t), np.sin(t)])
        e = b - a
        den = d[0] * e[:, 1] - d[1] * e[:, 0]
        ok = np.abs(den) > 1e-12
        s = np.where(ok, (a[:, 0] * e[:, 1] - a[:, 1] * e[:, 0]) / np.where(ok, den, 1), -1)
        u = np.where(ok, (a[:, 0] * d[1] - a[:, 1] * d[0]) / np.where(ok, den, 1), -1)
        valid = ok & (s > 0) & (u >= -1e-9) & (u <= 1 + 1e-9)
        out[i] = s[valid].max() if valid.any() else 0.0
    return out


def polar_max(xy, angles, width=0.12):
    a = np.arctan2(xy[:, 1], xy[:, 0])
    r = np.hypot(xy[:, 0], xy[:, 1])
    out = np.zeros(len(angles))
    for i, t in enumerate(angles):
        d = np.abs((a - t + np.pi) % (2 * np.pi) - np.pi)
        m = d < width
        out[i] = r[m].max() if m.any() else 0.0
    return out


def circular_smooth(r, passes=2):
    for _ in range(passes):
        r = 0.25 * np.roll(r, 1) + 0.5 * r + 0.25 * np.roll(r, -1)
    return r


def adjacency(n, faces):
    edges = set()
    for f in faces:
        for i in range(len(f)):
            a, b = f[i], f[(i + 1) % len(f)]
            edges.add((min(a, b), max(a, b)))
    count = {}
    for f in faces:
        for i in range(len(f)):
            a, b = f[i], f[(i + 1) % len(f)]
            k = (min(a, b), max(a, b))
            count[k] = count.get(k, 0) + 1
    E = np.array(sorted(edges))
    boundary = np.array([count[tuple(e)] == 1 for e in E])
    return E, boundary


def laplacian(V, E, mask_edges=None):
    acc = np.zeros_like(V)
    deg = np.zeros(len(V))
    E = E if mask_edges is None else E[mask_edges]
    np.add.at(acc, E[:, 0], V[E[:, 1]])
    np.add.at(acc, E[:, 1], V[E[:, 0]])
    np.add.at(deg, E[:, 0], 1)
    np.add.at(deg, E[:, 1], 1)
    return np.where(deg[:, None] > 0, acc / np.maximum(deg, 1)[:, None] - V, 0.0)


def relax(body, V, faces, offset, iters=12, rate=0.5, pin=None, boundary_rate=0.3, center=None, boundary_iters=0, floor=None):
    V = np.array(V, float)
    E, bnd = adjacency(len(V), faces)
    on_bnd = np.zeros(len(V), bool)
    on_bnd[E[bnd].ravel()] = True
    for _ in range(iters):
        inner = laplacian(V, E)
        edge = laplacian(V, E, bnd)
        step = np.where(on_bnd[:, None], edge * boundary_rate, inner * rate)
        if pin is not None:
            step[pin] = 0
        V = V + step
        V = body.push_out(V, offset)
        if center is not None:
            V[center, 0] = 0.0
        if floor is not None:
            V[:, 2] = np.maximum(V[:, 2], floor)
    for _ in range(boundary_iters):
        V = V + laplacian(V, E, bnd) * 0.5
        V = body.push_out(V, offset)
        if center is not None:
            V[center, 0] = 0.0
    return V


def cast(body, origin, direction, far=2.0):
    hit = body.bvh.ray_cast(Vector(origin), Vector(normalize(np.asarray(direction, float))), far)
    if hit[0] is None:
        return None, None
    return np.array(hit[0]), body.smooth_normal(hit[0], hit[2])


class Body(Surface):
    def __init__(self, glb_path, joints_path):
        bpy.ops.wm.read_factory_settings(use_empty=True)
        bpy.ops.import_scene.gltf(filepath=glb_path)
        for o in bpy.data.objects:
            if o.type == 'ARMATURE':
                o.data.pose_position = 'REST'
        meshes = [o for o in bpy.data.objects if o.type == 'MESH' and len(o.data.vertices) > 200]
        V, T = mesh_arrays(meshes)
        for o in list(bpy.data.objects):
            bpy.data.objects.remove(o)
        super().__init__(V, T)
        info = json.load(open(joints_path))
        self.J = {k: from_gltf(v) for k, v in info['joints'].items()}
        self.cloth = {k: from_gltf(v) for k, v in info.get('cloth', {}).items()}
        self.hairline = np.array([from_gltf(p) for p in info['hairline']]) if info.get('hairline') else None
        self.H = float(self.V[:, 2].max())
