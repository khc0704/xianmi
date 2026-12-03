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
LASH_GROUPS = ('helper-l-eyelashes-1', 'helper-l-eyelashes-2', 'helper-r-eyelashes-1', 'helper-r-eyelashes-2')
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


def skin_texture(size, tri_uv, tri_p, marks, skin):
    P, mask = rasterize(size, tri_uv, tri_p)
    x, y, z = P[..., 0], P[..., 1], P[..., 2]
    eye_l, eye_r, mouth, neck = (marks[k] for k in ('eye_l', 'eye_r', 'mouth', 'neck'))
    ey, ez = (eye_l[1] + eye_r[1]) / 2, (eye_l[2] + eye_r[2]) / 2
    on_head = y > neck[1]
    front = ss(ez - 0.06, ez - 0.03, z) * on_head

    mottle = np.sin(x * 37 + y * 11) * np.sin(y * 29 - z * 17)
    col = np.asarray(skin['tone'], np.float32) * (1 + 0.012 * mottle[..., None])
    col = paint(col, 0.06 * ss(0.5, 0.0, y), skin['shade'])

    for e, side in ((eye_l, 1), (eye_r, -1)):
        u = (x - e[0]) * side
        cheek = ss(1.0, 0.0, np.hypot((u - 0.01) / 0.028, (y - ey + 0.042) / 0.02)) * front
        col = paint(col, 0.06 * cheek, skin['blush'])
        socket = ss(1.0, 0.2, np.hypot(u / 0.022, (y - ey - 0.002) / 0.013)) * front
        col = paint(col, 0.07 * socket, skin['shade'])
        t = np.clip((u + 0.017) / 0.05, 0, 1)
        centre = ey + 0.019 + 0.007 * t - 0.003 * t * t
        half = 0.0056 - 0.0036 * t
        brow = ss(half * 1.1, half * 0.2, np.abs(y - centre)) * ss(-0.019, -0.013, u) * ss(0.036, 0.028, u)
        strands = 0.75 + 0.25 * noise(x, y, z, 900.0)
        col = paint(col, 0.9 * brow * strands * front, skin['brows'])

    lips = ss(1.0, 0.65, np.hypot((x - mouth[0]) / 0.021, (y - mouth[1] - 0.0015) / 0.0085))
    lips = lips * ss(mouth[2] - 0.012, mouth[2] - 0.004, z)
    col = paint(col, 0.6 * lips, skin['lips'])

    side = np.abs(x)
    turn = np.abs(np.arctan2(x, z - (ez - 0.085))) / np.pi
    line = ey + 0.068 - 0.006 * ss(0.03, 0.055, side) - 0.04 * ss(0.3, 0.48, turn)
    line = line + (neck[1] + 0.03 - (ey + 0.026)) * ss(0.62, 0.85, turn)
    hair = ss(line - 0.003, line + 0.006, y) * on_head
    col = paint(col, hair * (0.9 + 0.1 * noise(x, y, z, 600.0)), skin['hair'])

    rgba = np.concatenate([np.clip(col, 0, 1), np.ones((size, size, 1), np.float32)], axis=2)
    rgba = dilate(rgba, mask)
    s = int(LASH_UV[0] * size) - 3
    rgba[s:, s:, :3] = skin['lashes']
    return rgba


def image(name, rgba):
    size = rgba.shape[0]
    img = bpy.data.images.new(name, size, size)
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


def material(name, img, roughness):
    mat = bpy.data.materials.new(name)
    mat.use_nodes = True
    bsdf = mat.node_tree.nodes['Principled BSDF']
    tex = mat.node_tree.nodes.new('ShaderNodeTexImage')
    tex.image = img
    mat.node_tree.links.new(tex.outputs['Color'], bsdf.inputs['Base Color'])
    bsdf.inputs['Roughness'].default_value = roughness
    return mat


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
    lash_faces = [f for f in faces if f[2] in LASH_GROUPS]
    body_ids = sorted({i for vi, _, _ in body_faces for i in vi})
    used = sorted(set(body_ids) | {i for vi, _, _ in lash_faces for i in vi})
    scale = design['height'] / (V[body_ids, 1].max() - V[body_ids, 1].min())
    lift = -V[body_ids, 1].min()

    def place(p):
        return (np.asarray(p) + [0, lift, 0]) * scale

    remap = {old: new for new, old in enumerate(used)}
    verts = np.concatenate([place(V[used]), place(eyes_v[eye_ids])])
    eye0 = len(used)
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
    rgba = skin_texture(a.texture, np.array(tri_uv), np.array(tri_p), marks, design['skin'])
    lashes = rgba[-8:, -8:].copy()
    n = int(EYE_RECT[2] * a.texture)
    eyes_img.scale(n, n)
    u0, v0 = int(EYE_RECT[0] * a.texture), int(EYE_RECT[1] * a.texture)
    rgba[v0:v0 + n, u0:u0 + n, :3] = np.array(eyes_img.pixels[:], np.float32).reshape(n, n, 4)[..., :3]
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
    if a.ao > 0:
        ao = bake_ao(obj, a.texture // 2, 0.12, 24)
        occlusion = np.kron(ao, np.ones((2, 2), np.float32))[..., None]
        rgba[..., :3] *= 1 - a.ao * (1 - occlusion)
        rgba[-8:, -8:] = lashes
        skin.pixels.foreach_set(rgba.astype(np.float32).ravel())
        skin.pack()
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
    }
    with open(a.joints, 'w') as f:
        json.dump(report, f, indent=1)
    print(json.dumps({k: report[k] for k in ('design', 'vertices', 'triangles')}))


main()
