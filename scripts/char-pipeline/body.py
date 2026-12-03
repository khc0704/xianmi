import argparse
import json
import os
import sys

import bpy
import numpy as np

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from ual import UAL_DEFORM, export_glb, mirror_names, posed_joints, repose, to_blender, to_gltf  # noqa: E402

MH_JOINT = mirror_names({
    'pelvis': 'spine05____head',
    'spine_01': 'spine03____head',
    'spine_02': 'spine02____head',
    'spine_03': 'spine01____head',
    'neck_01': 'neck01____head',
    'Head': 'head____head',
    'clavicle_l': 'clavicle.L____head',
    'upperarm_l': 'upperarm01.L____head',
    'lowerarm_l': 'lowerarm01.L____head',
    'hand_l': 'wrist.L____head',
    'thigh_l': 'upperleg01.L____head',
    'calf_l': 'lowerleg01.L____head',
    'foot_l': 'foot.L____head',
    'ball_l': 'toe3-1.L____head',
})
MH_TIP = mirror_names({'hand_l': 'finger3-1.L____head', 'Head': 'head____tail', 'ball_l': 'toe3-1.L____tail'})
MH_BONE = mirror_names({
    'root': 'pelvis',
    'spine05': 'pelvis',
    'spine04': 'pelvis',
    'pelvis.L': 'pelvis',
    'spine03': 'spine_01',
    'spine02': 'spine_02',
    'spine01': 'spine_03',
    'neck01': 'neck_01',
    'head': 'Head',
    'clavicle.L': 'clavicle_l',
    'upperarm01.L': 'upperarm_l',
    'lowerarm01.L': 'lowerarm_l',
    'wrist.L': 'hand_l',
    'upperleg01.L': 'thigh_l',
    'lowerleg01.L': 'calf_l',
    'foot.L': 'foot_l',
    **{f'toe{i}-1.L': 'ball_l' for i in range(1, 6)},
})
LASH_GROUPS = {'l': ('helper-l-eyelashes-1', 'helper-l-eyelashes-2'), 'r': ('helper-r-eyelashes-1', 'helper-r-eyelashes-2')}
LASH_HUG = 0.8
LASH_SPAN = 0.86
LIP_SEAM = 0.0021
EYE_PUSH = 0.004
EYE_AO = 0.45
FACE_AO_RELIEF = 0.5
WARM_AO = np.array([0.55, 0.95, 1.05], np.float32)
SCALP_REACH = 0.008
MARKS = {'eye_l': 'eye.L____head', 'eye_r': 'eye.R____head', 'mouth': 'oris01____tail', 'neck': 'neck01____head'}
LASH_UV = (0.996, 0.996)
EYE_RECT = (0.75, 0.875, 0.125)


def read_obj(path):
    V, VT, faces = [], [], []
    group = None
    with open(path) as f:
        for line in f:
            if line.startswith('v '):
                V.append([float(x) for x in line.split()[1:4]])
            elif line.startswith('vt '):
                VT.append([float(x) for x in line.split()[1:3]])
            elif line.startswith('g '):
                group = line.split()[1]
            elif line.startswith('f '):
                refs = [p.split('/') for p in line.split()[1:]]
                faces.append(([int(r[0]) - 1 for r in refs], [int(r[1]) - 1 for r in refs], group))
    return np.array(V), np.array(VT), faces


def apply_targets(V, cache, targets):
    for name, weight in targets.items():
        with open(os.path.join(cache, 'targets', name + '.target')) as f:
            rows = [line.split() for line in f if line[:1].isdigit()]
        if not rows:
            continue
        idx = np.array([int(r[0]) for r in rows])
        delta = np.array([[float(x) for x in r[1:4]] for r in rows])
        np.add.at(V, idx, delta * weight)


def fit_proxy(path, V):
    scale = np.ones(3)
    refs, obj, in_verts = [], None, False
    with open(path) as f:
        for line in f:
            words = line.split()
            if not words or words[0].startswith('#'):
                continue
            if words[0] in ('x_scale', 'y_scale', 'z_scale'):
                axis = 'xyz'.index(words[0][0])
                scale[axis] = abs(V[int(words[1]), axis] - V[int(words[2]), axis]) / float(words[3])
            elif words[0] == 'obj_file':
                obj = words[1]
            elif words[0] == 'verts':
                in_verts = True
            elif in_verts and len(words) in (1, 9):
                refs.append(words)
            else:
                in_verts = False
    out = []
    for r in refs:
        if len(r) == 1:
            out.append(V[int(r[0])])
        else:
            w = np.array([float(x) for x in r[3:6]])
            out.append(w @ V[[int(x) for x in r[:3]]] + np.array([float(x) for x in r[6:9]]) * scale)
    return np.array(out), os.path.join(os.path.dirname(path), obj)


def opaque(alpha, uv):
    h, w = alpha.shape
    return alpha[min(int(uv[1] * h), h - 1), min(int(uv[0] * w), w - 1)] > 0.5


def ual_bone_of(mh_bone, bones):
    b = mh_bone
    while b is not None:
        if b in MH_BONE:
            return MH_BONE[b]
        b = bones[b]['parent']
    return 'pelvis'


def ss(e0, e1, x):
    t = np.clip((x - e0) / (e1 - e0), 0.0, 1.0)
    return t * t * (3 - 2 * t)


def rasterize(size, tri_uv, tri_p):
    P = np.zeros((size, size, 3), np.float32)
    mask = np.zeros((size, size), bool)
    px = tri_uv * size - 0.5
    for t in range(len(px)):
        a, b, c = px[t]
        lo = np.maximum(np.floor(px[t].min(0)).astype(int), 0)
        hi = np.minimum(np.ceil(px[t].max(0)).astype(int), size - 1)
        det = (b[1] - c[1]) * (a[0] - c[0]) + (c[0] - b[0]) * (a[1] - c[1])
        if hi[0] < lo[0] or hi[1] < lo[1] or abs(det) < 1e-12:
            continue
        xs, ys = np.meshgrid(np.arange(lo[0], hi[0] + 1), np.arange(lo[1], hi[1] + 1))
        l0 = ((b[1] - c[1]) * (xs - c[0]) + (c[0] - b[0]) * (ys - c[1])) / det
        l1 = ((c[1] - a[1]) * (xs - c[0]) + (a[0] - c[0]) * (ys - c[1])) / det
        inside = (l0 >= -0.02) & (l1 >= -0.02) & (1 - l0 - l1 >= -0.02)
        p = l0[..., None] * tri_p[t, 0] + l1[..., None] * tri_p[t, 1] + (1 - l0 - l1)[..., None] * tri_p[t, 2]
        P[ys[inside], xs[inside]] = p[inside]
        mask[ys[inside], xs[inside]] = True
    return P, mask


def dilate(img, mask, passes=6):
    for _ in range(passes):
        for shift in ((0, 1), (0, -1), (1, 0), (-1, 0)):
            take = np.roll(mask, shift, (0, 1)) & ~mask
            img[take] = np.roll(img, shift, (0, 1))[take]
            mask = mask | take
    return img


def paint(col, amount, rgb):
    a = np.clip(amount, 0, 1)[..., None]
    return col * (1 - a) + np.asarray(rgb, np.float32) * a


def noise(x, y, z, k):
    return np.modf(np.abs(np.sin(x * 12.9898 * k + y * 78.233 * k + z * 37.719 * k) * 43758.5453))[0]


def face_frame(marks):
    eye_l, eye_r = marks['eye_l'], marks['eye_r']
    return (eye_l[1] + eye_r[1]) / 2, (eye_l[2] + eye_r[2]) / 2


def hair_cover(x, y, z, marks):
    ey, ez = face_frame(marks)
    neck = marks['neck'][1]
    turn = np.abs(np.arctan2(x, z - (ez - 0.085))) / np.pi
    line = ey + 0.068 - 0.006 * ss(0.03, 0.055, np.abs(x)) - 0.04 * ss(0.2, 0.42, turn)
    line = line + (neck + 0.03 - (ey + 0.028)) * ss(0.62, 0.85, turn)
    return ss(line - 0.006, line + 0.008, y) * (y > neck)


def scalp_cover(P, edge):
    e = np.asarray(edge, np.float32)
    cx, cz = e[:, 0].mean(), e[:, 2].mean()
    az = np.arctan2(e[:, 0] - cx, e[:, 2] - cz)
    order = np.argsort(az)
    turn = np.arctan2(P[..., 0] - cx, P[..., 2] - cz)
    line = np.interp(turn, az[order], e[order, 1], period=2 * np.pi)
    reach = np.interp(turn, az[order], np.hypot(e[order, 0] - cx, e[order, 2] - cz), period=2 * np.pi)
    inside = ss(reach + SCALP_REACH, reach, np.hypot(P[..., 0] - cx, P[..., 2] - cz))
    return ss(line - SCALP_REACH, line - SCALP_REACH / 3, P[..., 1]) * inside


def skin_texture(size, tri_uv, tri_p, marks, skin):
    P, mask = rasterize(size, tri_uv, tri_p)
    x, y, z = P[..., 0], P[..., 1], P[..., 2]
    eye_l, eye_r, mouth, neck = (marks[k] for k in ('eye_l', 'eye_r', 'mouth', 'neck'))
    ey, ez = face_frame(marks)
    on_head = y > neck[1]
    front = ss(ez - 0.06, ez - 0.03, z) * on_head

    mottle = np.sin(x * 37 + y * 11) * np.sin(y * 29 - z * 17)
    col = np.asarray(skin['tone'], np.float32) * (1 + 0.012 * mottle[..., None])
    col = paint(col, 0.06 * ss(0.5, 0.0, y), skin['shade'])
    rough = np.full(x.shape, 0.55, np.float32)

    nose = ss(1.0, 0.0, np.hypot(x / 0.016, (y - ey + 0.045) / 0.014)) * ss(ez + 0.0, ez + 0.02, z)
    col = paint(col, 0.18 * nose, skin['blush'])
    ears = ss(0.064, 0.072, np.abs(x)) * ss(ez - 0.15, ez - 0.12, z) * ss(ez - 0.04, ez - 0.07, z)
    ears = ears * ss(ey - 0.06, ey - 0.04, y) * ss(ey + 0.04, ey + 0.02, y)
    col = paint(col, 0.22 * ears, skin['blush'])
    tzone = np.maximum(ss(1.0, 0.0, np.hypot(x / 0.028, (y - ey - 0.045) / 0.025)), ss(1.0, 0.0, np.hypot(x / 0.013, (y - ey + 0.025) / 0.03)))
    rough -= 0.17 * tzone * front

    for e, side in ((eye_l, 1), (eye_r, -1)):
        u = (x - e[0]) * side
        cheek = ss(1.0, 0.0, np.hypot((u - 0.012) / 0.03, (y - ey + 0.038) / 0.02)) * front
        col = paint(col, 0.15 * cheek, skin['blush'])
        socket = ss(1.0, 0.2, np.hypot(u / 0.022, (y - ey - 0.002) / 0.013)) * front
        col = paint(col, 0.02 * socket, skin['shade'])
        t = np.clip((u + 0.017) / 0.05, 0, 1)
        centre = ey + 0.0165 + 0.0105 * t
        half = 0.0042 * (1 - 0.8 * t * t)
        brow = ss(half, half * 0.5, np.abs(y - centre)) * ss(-0.02, -0.01, u) * ss(0.034, 0.029, u)
        strands = 0.9 + 0.1 * noise(x, y, z, 900.0)
        col = paint(col, 0.94 * brow * strands * front, skin['brows'])

    reach = np.hypot((x - mouth[0]) / 0.021, (y - mouth[1] - 0.0015) / 0.0085)
    lipfront = ss(mouth[2] - 0.012, mouth[2] - 0.004, z)
    lips = ss(1.0, 0.8, reach) * lipfront
    col = paint(col, 0.7 * lips, skin['lips'])
    border = ss(0.09, 0.0, np.abs(reach - 1.04)) * (y > mouth[1] + 0.004) * lipfront
    col = paint(col, 0.22 * border, np.minimum(np.asarray(skin['tone']) * 1.12, 1))
    rough -= 0.2 * lips
    cavity = ss(1.0, 0.6, np.hypot((x - mouth[0]) / 0.026, (y - mouth[1]) / 0.014)) * ss(mouth[2] - 0.003, mouth[2] - 0.01, z)
    seam = ss(0.0017, 0.0006, np.abs(y - mouth[1] - LIP_SEAM)) * ss(0.026, 0.02, np.abs(x - mouth[0])) * ss(mouth[2] + 0.0006, mouth[2] - 0.0012, z)
    inner = np.maximum(cavity, seam)
    col = paint(col, 0.85 * inner, skin['mouth'])
    rough += (0.8 - rough) * inner

    hair = hair_cover(x, y, z, marks)
    col = paint(col, hair * (0.9 + 0.1 * noise(x, y, z, 600.0)), skin['hair'])
    rough += (0.48 - rough) * hair

    rgba = np.concatenate([np.clip(col, 0, 1), np.clip(rough, 0, 1)[..., None]], axis=2)
    rgba = dilate(rgba, mask)
    s = int(LASH_UV[0] * size) - 3
    rgba[s:, s:] = [*skin['lashes'], 0.6]
    return rgba, dilate(front[..., None], mask)[..., 0], P, mask


def eye_texture(src, skin):
    n = src.shape[0]
    yy, xx = np.mgrid[0:n, 0:n].astype(np.float32)
    dark = (src[..., :3].mean(-1) < 0.3) & (src[..., 3] > 0.5)
    ys, xs = np.nonzero(dark)
    out = np.empty((n, n, 4), np.float32)
    out[..., :3] = skin['sclera']
    out[..., 3] = 0.06
    for half in (xs < n / 2, xs >= n / 2):
        cx, cy = xs[half].mean(), ys[half].mean()
        R = np.sqrt(half.sum() / np.pi) * 1.1
        r = np.hypot(xx - cx, yy - cy) / R
        ang = np.arctan2(yy - cy, xx - cx)
        streaks = 0.85 + 0.15 * np.sin(ang * 37) * np.sin(ang * 11 + r * 9)
        iris = np.asarray(skin['iris'], np.float32) * streaks[..., None]
        iris = paint(iris, ss(0.65, 0.4, r) * 0.5, skin['iris_inner'])
        iris = paint(iris, ss(0.82, 1.0, r), skin['limbus'])
        iris = paint(iris, ss(0.34, 0.28, r), (0.015, 0.012, 0.01))
        inside = r < 1.06
        edge = ss(1.06, 0.98, r)[..., None]
        out[..., :3] = np.where(inside[..., None], iris * edge + out[..., :3] * (1 - edge), out[..., :3])
    out[..., :3] *= (0.94 + 0.06 * ss(1.0, 0.0, np.hypot(xx / n - 0.5, yy / n - 0.5) * 1.6))[..., None]
    return out


def catchlights(rgba, eye_points, eye_uvs, size):
    for side in (1, -1):
        ball = eye_points[eye_points[:, 0] * side > 0]
        c = (ball.min(0) + ball.max(0)) / 2
        radius = np.linalg.norm(ball - c, axis=1).max()
        target = c + radius * np.array([0.22, 0.08, 0.97])
        i = np.argmin(np.linalg.norm(eye_points - target, axis=1))
        u, v = eye_uvs[i]
        yy, xx = np.mgrid[0:size, 0:size]
        dot = np.hypot(xx - u * size, yy - v * size) < 0.0026 * size
        rgba[dot] = [1.0, 1.0, 1.0, 0.02]
    return rgba


def image(name, rgba):
    size = rgba.shape[0]
    img = bpy.data.images.new(name, size, size, alpha=True)
    img.pixels.foreach_set(rgba.astype(np.float32).ravel())
    img.pack()
    return img


def bake_ao(obj, size, distance, samples):
    scene = bpy.context.scene
    scene.render.engine = 'CYCLES'
    scene.cycles.device = 'CPU'
    scene.cycles.samples = samples
    if scene.world is None:
        scene.world = bpy.data.worlds.new('bake')
    scene.world.light_settings.distance = distance
    ao = bpy.data.images.new('ao', size, size)
    nodes = obj.data.materials[0].node_tree.nodes
    node = nodes.new('ShaderNodeTexImage')
    node.image = ao
    nodes.active = node
    bpy.ops.object.select_all(action='DESELECT')
    obj.select_set(True)
    bpy.context.view_layer.objects.active = obj
    bpy.ops.object.bake(type='AO', margin=8, use_clear=True)
    nodes.remove(node)
    out = np.array(ao.pixels[:], np.float32).reshape(size, size, 4)[..., 0]
    bpy.data.images.remove(ao)
    return out


def soften(img, passes=2):
    for _ in range(passes):
        img = (img + np.roll(img, 1, 0) + np.roll(img, -1, 0) + np.roll(img, 1, 1) + np.roll(img, -1, 1)) / 5
    return img


def material(name, img, roughness):
    mat = bpy.data.materials.new(name)
    mat.use_nodes = True
    bsdf = mat.node_tree.nodes['Principled BSDF']
    tex = mat.node_tree.nodes.new('ShaderNodeTexImage')
    tex.image = img
    mat.node_tree.links.new(tex.outputs['Color'], bsdf.inputs['Base Color'])
    bsdf.inputs['Roughness'].default_value = roughness
    return mat


def keep_alpha(mat):
    nodes = mat.node_tree.nodes
    mat.node_tree.links.new(nodes['Image Texture'].outputs['Alpha'], nodes['Principled BSDF'].inputs['Alpha'])


def hairline(placed, rest, marks, count=48):
    h = hair_cover(placed[:, 0], placed[:, 1], placed[:, 2], marks)
    edge = np.nonzero((h > 0.3) & (h < 0.7))[0]
    _, ez = face_frame(marks)
    turn = np.arctan2(placed[edge, 0], placed[edge, 2] - (ez - 0.085))
    bins = np.digitize(turn, np.linspace(-np.pi, np.pi, count + 1))
    out = []
    for b in range(1, count + 1):
        pick = edge[bins == b]
        if len(pick):
            out.append([round(float(c), 4) for c in rest[pick].mean(0)])
    return out


def upper_lashes(faces, V):
    out = []
    for groups in LASH_GROUPS.values():
        strips = {g: [f for f in faces if f[2] == g] for g in groups}
        height = {g: V[[i for vi, _, _ in fs for i in vi], 1].mean() for g, fs in strips.items()}
        upper = strips[max(groups, key=height.get)]
        span = np.abs(V[[i for vi, _, _ in upper for i in vi], 0])
        cut = span.min() + LASH_SPAN * (span.max() - span.min())
        out += [f for f in upper if np.abs(V[f[0], 0]).mean() < cut]
    return out


def hug_lid(verts, lash_ids, body_ids, amount):
    body = verts[body_ids]
    for i in lash_ids:
        nearest = body[np.argmin(np.linalg.norm(body - verts[i], axis=1))]
        verts[i] += amount * (nearest - verts[i])


def cloth_joints(verts, J):
    pelvis, spine, head = np.array(J['pelvis']), np.array(J['spine_01']), np.array(J['Head'])
    waist = pelvis[1] + 0.6 * (spine[1] - pelvis[1])
    slab = verts[(np.abs(verts[:, 1] - waist) < 0.02) & (np.abs(verts[:, 0]) < 0.04)]
    knot = head[1] + 0.1
    skull = verts[(np.abs(verts[:, 1] - knot) < 0.01) & (np.abs(verts[:, 0]) < 0.03)]
    return {
        'robe_f': [0.0, waist, float(slab[:, 2].max())],
        'robe_b': [0.0, waist, float(slab[:, 2].min())],
        'skirt_l': list(J['thigh_l']),
        'skirt_r': list(J['thigh_r']),
        'hair': [0.0, knot, float(skull[:, 2].min())],
    }


def main():
    ap = argparse.ArgumentParser(description='Design a MakeHuman body and export it skinned in the UAL rest pose.')
    ap.add_argument('cache', help='MakeHuman data directory (run.mjs fetch)')
    ap.add_argument('design', help='design JSON: targets, height, skin colours')
    ap.add_argument('skeleton', help='UAL skeleton JSON (skeleton.mjs)')
    ap.add_argument('out', help='output GLB: the body skinned in the UAL rest pose')
    ap.add_argument('--joints', required=True, help='output JSON: rest joints and cloth-bone anchors, glTF axes')
    ap.add_argument('--texture', type=int, default=2048)
    ap.add_argument('--ao', type=float, default=0.75, help='strength of baked ambient occlusion in the skin texture')
    ap.add_argument('--cap-edge', help='hair-cap lower edge JSON in rest space (garments build); the scalp above it is painted hair')
    a = ap.parse_args()

    design = json.load(open(a.design))
    ual = json.load(open(a.skeleton))['joints']
    V, VT, faces = read_obj(os.path.join(a.cache, '3dobjs/base.obj'))
    apply_targets(V, a.cache, design['targets'])
    skel = json.load(open(os.path.join(a.cache, 'rigs/default.mhskel')))
    eyes_v, eyes_obj = fit_proxy(os.path.join(a.cache, 'eyes/high-poly/high-poly.mhclo'), V)
    _, eVT, efaces = read_obj(eyes_obj)
    eyes_img = bpy.data.images.load(os.path.join(a.cache, 'eyes/materials/brown_eye.png'))
    alpha = np.array(eyes_img.pixels[:], np.float32).reshape(eyes_img.size[1], eyes_img.size[0], 4)[..., 3]
    efaces = [f for f in efaces if opaque(alpha, eVT[f[1]].mean(0))]
    eye_ids = sorted({i for vi, _, _ in efaces for i in vi})

    body_faces = [f for f in faces if f[2] == 'body']
    lash_faces = upper_lashes(faces, V)
    body_ids = sorted({i for vi, _, _ in body_faces for i in vi})
    used = sorted(set(body_ids) | {i for vi, _, _ in lash_faces for i in vi})
    scale = design['height'] / (V[body_ids, 1].max() - V[body_ids, 1].min())
    lift = -V[body_ids, 1].min()

    def place(p):
        return (np.asarray(p) + [0, lift, 0]) * scale

    remap = {old: new for new, old in enumerate(used)}
    verts = np.concatenate([place(V[used]), place(eyes_v[eye_ids])])
    eye0 = len(used)
    verts[eye0:, 2] += EYE_PUSH
    body_set = set(body_ids)
    hug_lid(verts, [remap[i] for i in used if i not in body_set], [remap[i] for i in body_ids], LASH_HUG)
    eye_remap = {old: eye0 + new for new, old in enumerate(eye_ids)}
    polys, uvs = [], []
    for vi, ti, _ in body_faces:
        polys.append([remap[i] for i in vi])
        uvs.append([VT[t] for t in ti])
    for vi, _, _ in lash_faces:
        polys.append([remap[i] for i in vi])
        uvs.append([LASH_UV] * len(vi))
    for vi, ti, _ in efaces:
        polys.append([eye_remap[i] for i in vi])
        uvs.append([(EYE_RECT[0] + EYE_RECT[2] * eVT[t][0], EYE_RECT[1] + EYE_RECT[2] * eVT[t][1]) for t in ti])

    me = bpy.data.meshes.new(design['name'])
    me.from_pydata([to_blender(v) for v in verts], [], polys)
    uv = me.uv_layers.new(name='UVMap')
    for p in me.polygons:
        p.use_smooth = True
        for li, t in zip(p.loop_indices, uvs[p.index]):
            uv.data[li].uv = t
    me.validate()

    J_mh = {name: V[idx].mean(0) for name, idx in skel['joints'].items()}
    marks = {k: place(J_mh[j]) for k, j in MARKS.items()}
    tri_uv, tri_p = [], []
    for vi, ti, _ in body_faces:
        for j in range(1, len(vi) - 1):
            tri_uv.append(VT[[ti[0], ti[j], ti[j + 1]]])
            tri_p.append(place(V[[vi[0], vi[j], vi[j + 1]]]))
    rgba, face, texel_p, texel_mask = skin_texture(a.texture, np.array(tri_uv), np.array(tri_p), marks, design['skin'])
    n = int(EYE_RECT[2] * a.texture)
    eyes_img.scale(n, n)
    u0, v0 = int(EYE_RECT[0] * a.texture), int(EYE_RECT[1] * a.texture)
    rgba[v0:v0 + n, u0:u0 + n] = eye_texture(np.array(eyes_img.pixels[:], np.float32).reshape(n, n, 4), design['skin'])
    eye_uv = np.zeros((len(eye_ids), 2))
    for vi, ti, _ in efaces:
        for i, t in zip(vi, ti):
            eye_uv[eye_remap[i] - eye0] = (EYE_RECT[0] + EYE_RECT[2] * eVT[t][0], EYE_RECT[1] + EYE_RECT[2] * eVT[t][1])
    rgba = catchlights(rgba, verts[eye0:], eye_uv, a.texture)
    keep = {'eyes': rgba[v0:v0 + n, u0:u0 + n].copy(), 'lashes': rgba[-8:, -8:].copy()}
    skin = image(f"{design['name']}-skin", rgba)
    me.materials.append(material('skin', skin, 0.5))

    obj = bpy.data.objects.new('body', me)
    bpy.context.scene.collection.objects.link(obj)
    groups = {n: obj.vertex_groups.new(name=n) for n in UAL_DEFORM}
    acc = {}
    for bone, pairs in json.load(open(os.path.join(a.cache, 'rigs/default_weights.mhw')))['weights'].items():
        target = ual_bone_of(bone, skel['bones'])
        for vi, w in pairs:
            if vi in remap:
                acc[(remap[vi], target)] = acc.get((remap[vi], target), 0.0) + w
    for (vi, bone), w in acc.items():
        groups[bone].add([vi], w, 'ADD')
    groups['Head'].add(list(range(eye0, len(verts))), 1.0, 'REPLACE')

    arm = repose(obj, {n: place(J_mh[m]) for n, m in MH_JOINT.items()}, {n: place(J_mh[m]) for n, m in MH_TIP.items()}, ual)
    joints = {n: to_gltf(p) for n, p in posed_joints(arm).items()}
    rest_verts = np.array([to_gltf(v.co) for v in obj.data.vertices])
    if a.cap_edge:
        head = verts[:eye0, 1] > marks['neck'][1] + 0.05
        offset = (rest_verts[:eye0] - verts[:eye0])[head].mean(0)
        cap = scalp_cover(texel_p + offset, json.load(open(a.cap_edge))['cap_edge']) * texel_mask
        cap = dilate(cap[..., None], texel_mask)[..., 0]
        rgba[..., :3] = paint(rgba[..., :3], cap, design['skin']['hair'])
        rgba[..., 3] += (0.48 - rgba[..., 3]) * cap
        skin.pixels.foreach_set(rgba.astype(np.float32).ravel())
    if a.ao > 0:
        ao = bake_ao(obj, a.texture // 2, 0.12, 24)
        occlusion = np.kron(soften(ao), np.ones((2, 2), np.float32))[..., None]
        strength = a.ao * (1 - FACE_AO_RELIEF * face)[..., None]
        rgba[..., :3] *= 1 - strength * (1 - occlusion) * WARM_AO
        rgba[v0:v0 + n, u0:u0 + n] = keep['eyes']
        rgba[v0:v0 + n, u0:u0 + n, :3] *= 1 - EYE_AO * (1 - occlusion[v0:v0 + n, u0:u0 + n])
        rgba[-8:, -8:] = keep['lashes']
        skin.pixels.foreach_set(rgba.astype(np.float32).ravel())
        skin.pack()
    keep_alpha(obj.data.materials[0])
    export_glb([obj, arm], a.out)
    report = {
        'design': design['name'],
        'height': design['height'],
        'axes': 'glTF (+Y up, faces +Z, left +X), metres',
        'rest_pose': 'UAL',
        'vertices': len(obj.data.vertices),
        'triangles': sum(len(p.vertices) - 2 for p in obj.data.polygons),
        'joints': joints,
        'cloth': cloth_joints(rest_verts, joints),
        'hairline': hairline(verts[:eye0], rest_verts[:eye0], marks),
    }
    with open(a.joints, 'w') as f:
        json.dump(report, f, indent=1)
    print(json.dumps({k: report[k] for k in ('design', 'vertices', 'triangles')}))


if __name__ == '__main__':
    main()
