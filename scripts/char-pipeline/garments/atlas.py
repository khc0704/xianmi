import heapq

import bmesh
import bpy
import numpy as np

from fitting import adjacency, normalize


def triangles(piece):
    tris = []
    for fi, f in enumerate(piece.F):
        for k in range(1, len(f) - 1):
            tris.append((fi, 0, k, k + 1))
    return tris


def seam_path(V, F, a, b):
    E, _ = adjacency(len(V), F)
    nb = {}
    for i, j in E:
        w = float(np.linalg.norm(V[i] - V[j]))
        nb.setdefault(i, []).append((j, w))
        nb.setdefault(j, []).append((i, w))
    dist, prev, heap = {a: 0.0}, {}, [(0.0, a)]
    while heap:
        d, u = heapq.heappop(heap)
        if u == b:
            break
        if d > dist.get(u, 1e9):
            continue
        for v, w in nb[u]:
            if d + w < dist.get(v, 1e9):
                dist[v] = d + w
                prev[v] = u
                heapq.heappush(heap, (d + w, v))
    path, u = [b], b
    while u != a:
        u = prev[u]
        path.append(u)
    return {tuple(sorted(e)) for e in zip(path[:-1], path[1:])}


def unwrap(piece):
    me = bpy.data.meshes.new(piece.name + '_uv')
    me.from_pydata(piece.V.tolist(), [], piece.F)
    bm = bmesh.new()
    bm.from_mesh(me)
    bm.edges.ensure_lookup_table()
    for e in bm.edges:
        key = tuple(sorted((e.verts[0].index, e.verts[1].index)))
        e.seam = key in piece.seams
    bm.to_mesh(me)
    bm.free()
    obj = bpy.data.objects.new(me.name, me)
    bpy.context.scene.collection.objects.link(obj)
    me.uv_layers.new(name='UVMap')
    for o in bpy.context.scene.objects:
        o.select_set(False)
    obj.select_set(True)
    bpy.context.view_layer.objects.active = obj
    bpy.ops.object.mode_set(mode='EDIT')
    bpy.ops.mesh.select_all(action='SELECT')
    bpy.ops.uv.unwrap(method='CONFORMAL', margin=0.0)
    bpy.ops.object.mode_set(mode='OBJECT')
    uv = np.empty(len(me.loops) * 2)
    me.uv_layers[0].data.foreach_get('uv', uv)
    uv = uv.reshape(-1, 2)
    area3 = sum(p.area for p in me.polygons)
    areauv = 0.0
    k = 0
    out = []
    for f in piece.F:
        corners = uv[k:k + len(f)]
        k += len(f)
        x, y = corners[:, 0], corners[:, 1]
        areauv += 0.5 * abs(np.dot(x, np.roll(y, -1)) - np.dot(y, np.roll(x, -1)))
        out.append(corners)
    s = np.sqrt(area3 / max(areauv, 1e-12))
    piece.uv = [[tuple(c * s) for c in corners] for corners in out]
    bpy.data.objects.remove(obj)
    bpy.data.meshes.remove(me)


def pack(pieces, region, margin=0.004):
    objs = []
    for p in pieces:
        me = bpy.data.meshes.new(p.name + '_pack')
        me.from_pydata(p.V.tolist(), [], p.F)
        layer = me.uv_layers.new(name='UVMap')
        flat = np.array([c for f in p.uv for c in f], float) * p.density
        layer.data.foreach_set('uv', flat.ravel())
        obj = bpy.data.objects.new(me.name, me)
        bpy.context.scene.collection.objects.link(obj)
        objs.append(obj)
    allv = np.concatenate([np.array([c for f in p.uv for c in f]) * p.density for p in pieces])
    span = (allv.max(0) - allv.min(0)).max()
    u0, v0, u1, v1 = region
    for i, (o, p) in enumerate(zip(objs, pieces)):
        layer = o.data.uv_layers[0]
        uv = np.empty(len(layer.data) * 2)
        layer.data.foreach_get('uv', uv)
        uv = uv.reshape(-1, 2)
        uv = (uv - uv.min(0)) / span * 0.2
        if i == 0:
            uv += np.array([u0, v0])
        elif i == 1:
            uv += np.array([u1, v1]) - uv.max(0)
        else:
            uv += np.array([(u0 + u1) / 2, (v0 + v1) / 2])
        layer.data.foreach_set('uv', uv.ravel())
    for o in bpy.context.scene.objects:
        o.select_set(o in objs)
    bpy.context.view_layer.objects.active = objs[0]
    bpy.ops.object.mode_set(mode='EDIT')
    bpy.ops.mesh.select_all(action='SELECT')
    bpy.ops.uv.select_all(action='SELECT')
    bpy.ops.uv.pack_islands(udim_source='ORIGINAL_AABB', rotate=True, rotate_method='CARDINAL', scale=True,
                            margin_method='FRACTION', margin=margin, shape_method='CONCAVE')
    bpy.ops.object.mode_set(mode='OBJECT')
    scale = None
    for o, p in zip(objs, pieces):
        layer = o.data.uv_layers[0]
        uv = np.empty(len(layer.data) * 2)
        layer.data.foreach_get('uv', uv)
        uv = uv.reshape(-1, 2)
        k = 0
        new = []
        for f in p.uv:
            new.append([tuple(c) for c in uv[k:k + len(f)]])
            k += len(f)
        old = np.array([c for f in p.uv for c in f]) * p.density
        if scale is None:
            e0 = np.linalg.norm(old[1] - old[0])
            e1 = np.linalg.norm(uv[1] - uv[0])
            scale = e1 / max(e0, 1e-9)
        p.uv = new
        p.uv_scale = scale * p.density
    for o in objs:
        me = o.data
        bpy.data.objects.remove(o)
        bpy.data.meshes.remove(me)
    return scale


def rasterize(pieces, size):
    pid = np.full((size, size), -1, np.int32)
    tid = np.zeros((size, size), np.int32)
    bary = np.zeros((size, size, 3), np.float32)
    tables = []
    for pi, p in enumerate(pieces):
        tris = triangles(p)
        table = []
        for ti, (fi, a, b, c) in enumerate(tris):
            f = p.F[fi]
            uv = np.array([p.uv[fi][a], p.uv[fi][b], p.uv[fi][c]]) * size - 0.5
            table.append((fi, f[a], f[b], f[c], a, b, c))
            x0, y0 = np.floor(uv.min(0)).astype(int)
            x1, y1 = np.ceil(uv.max(0)).astype(int)
            x0, y0, x1, y1 = max(x0, 0), max(y0, 0), min(x1, size - 1), min(y1, size - 1)
            if x1 < x0 or y1 < y0:
                continue
            xs, ys = np.meshgrid(np.arange(x0, x1 + 1), np.arange(y0, y1 + 1))
            pa, pb, pc = uv
            det = (pb[1] - pc[1]) * (pa[0] - pc[0]) + (pc[0] - pb[0]) * (pa[1] - pc[1])
            if abs(det) < 1e-12:
                continue
            l0 = ((pb[1] - pc[1]) * (xs - pc[0]) + (pc[0] - pb[0]) * (ys - pc[1])) / det
            l1 = ((pc[1] - pa[1]) * (xs - pc[0]) + (pa[0] - pc[0]) * (ys - pc[1])) / det
            l2 = 1 - l0 - l1
            inside = (l0 >= -1e-4) & (l1 >= -1e-4) & (l2 >= -1e-4)
            yy, xx = ys[inside], xs[inside]
            pid[yy, xx] = pi
            tid[yy, xx] = ti
            bary[yy, xx] = np.stack([l0[inside], l1[inside], l2[inside]], -1)
        tables.append(np.array(table, int).reshape(-1, 7))
    return pid, tid, bary, tables


def vertex_normals_of(V, F):
    n = np.zeros_like(V)
    for f in F:
        q = V[f]
        fn = sum(np.cross(q[i], q[(i + 1) % len(f)]) for i in range(len(f)))
        n[f] += fn
    return normalize(n)


def texel_data(pieces, size):
    pid, tid, bary, tables = rasterize(pieces, size)
    ys, xs = np.nonzero(pid >= 0)
    n = len(xs)
    P, N, P_final, N_final = (np.zeros((n, 3)) for _ in range(4))
    surf = np.zeros(n, np.int32)
    face = np.zeros(n, np.int32)
    mpt = np.zeros(n)
    pidx = pid[ys, xs]
    for pi, p in enumerate(pieces):
        sel = np.nonzero(pidx == pi)[0]
        if not len(sel):
            continue
        t = tables[pi][tid[ys[sel], xs[sel]]]
        b = bary[ys[sel], xs[sel]]
        for V, outP, outN in ((p.V, P, N), (getattr(p, 'V_final', p.V), P_final, N_final)):
            Vn = vertex_normals_of(V, p.F)
            outP[sel] = sum(V[t[:, 1 + k]] * b[:, k:k + 1] for k in range(3))
            outN[sel] = normalize(sum(Vn[t[:, 1 + k]] * b[:, k:k + 1] for k in range(3)))
        surf[sel] = p.surf[t[:, 0]]
        face[sel] = t[:, 0]
        mpt[sel] = 1.0 / (p.uv_scale * size)
    return dict(x=xs, y=ys, P=P, N=N, P_final=P_final, N_final=N_final, surf=surf, piece=pidx, face=face, mpt=mpt, size=size)


def dilate(img, mask, passes=6):
    img = img.copy()
    mask = mask.copy()
    for _ in range(passes):
        acc = np.zeros_like(img)
        cnt = np.zeros(mask.shape, np.float32)
        for dy, dx in ((0, 1), (0, -1), (1, 0), (-1, 0), (1, 1), (-1, -1), (1, -1), (-1, 1)):
            m = np.roll(np.roll(mask, dy, 0), dx, 1)
            acc += np.roll(np.roll(img, dy, 0), dx, 1) * m[..., None]
            cnt += m
        grow = (cnt > 0) & ~mask
        img[grow] = acc[grow] / cnt[grow][:, None]
        mask = mask | grow
    return img, mask


def downsample(img):
    h, w = img.shape[:2]
    return img.reshape(h // 2, 2, w // 2, 2, -1).mean((1, 3))


def downsample_covered(img, mask):
    w = mask[..., None].astype(np.float32)
    num = downsample(img * w)
    den = downsample(w)
    return num / np.maximum(den, 1e-6), den[..., 0] > 0


def save_png(path, rgba, srgb=True):
    h, w = rgba.shape[:2]
    if rgba.shape[2] == 3:
        rgba = np.concatenate([rgba, np.ones((h, w, 1), np.float32)], 2)
    img = bpy.data.images.new('tmp', w, h, alpha=True, float_buffer=False)
    img.colorspace_settings.name = 'sRGB' if srgb else 'Non-Color'
    img.pixels.foreach_set(np.clip(rgba, 0, 1).astype(np.float32).ravel())
    img.filepath_raw = path
    img.file_format = 'PNG'
    img.save()
    bpy.data.images.remove(img)


def load_image(path):
    img = bpy.data.images.load(path)
    img.colorspace_settings.name = 'Non-Color'
    w, h = img.size
    px = np.array(img.pixels[:], np.float32).reshape(h, w, 4)
    bpy.data.images.remove(img)
    return px
