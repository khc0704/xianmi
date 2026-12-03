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
MARK_GROUPS = ('joint-l-eye', 'joint-r-eye', 'joint-mouth', 'joint-neck')
LASH_UV = (0.996, 0.996)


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


def skin_texture(size, tri_uv, tri_p, marks, skin):
    P, mask = rasterize(size, tri_uv, tri_p)
    x, y, z = P[..., 0], P[..., 1], P[..., 2]
    eye_l, eye_r, mouth, neck = (marks[g] for g in MARK_GROUPS)
    ey, ez = (eye_l[1] + eye_r[1]) / 2, (eye_l[2] + eye_r[2]) / 2
    on_head = y > neck[1]
    front = ss(ez - 0.055, ez - 0.025, z) * on_head

    grain = np.sin(x * 211 + y * 37) * np.sin(y * 173 - z * 59) + np.sin(z * 301 + x * 97)
    col = np.asarray(skin['tone'], np.float32) * (1 + 0.018 * grain[..., None])
    col = paint(col, 0.05 * ss(0.4, 0.0, y), skin['shade'])

    for e, side in ((eye_l, 1), (eye_r, -1)):
        u = (x - e[0]) * side
        cheek = ss(1.0, 0.0, np.hypot((u - 0.012) / 0.03, (y - ey + 0.04) / 0.02)) * front
        col = paint(col, 0.07 * cheek, skin['blush'])
        socket = ss(1.0, 0.3, np.hypot(u / 0.024, (y - ey) / 0.014)) * front
        col = paint(col, 0.08 * socket, skin['shade'])
        rise = (u + 0.024) / 0.056
        centre = ey + 0.019 + 0.008 * rise
        half = 0.0036 - 0.0016 * rise
        brow = ss(half, half * 0.35, np.abs(y - centre)) * ss(-0.026, -0.02, u) * ss(0.034, 0.027, u)
        hairs = 0.8 + 0.2 * np.sin(u * 1800 + (y - centre) * 2400 * side)
        col = paint(col, 0.92 * brow * hairs * front, skin['brows'])

    lips = ss(1.0, 0.7, np.hypot((x - mouth[0]) / 0.025, (y - mouth[1]) / 0.0095)) * ss(mouth[2] + 0.005, mouth[2] + 0.015, z)
    col = paint(col, 0.55 * lips, skin['lips'])

    turn = np.abs(np.arctan2(x, z - (ez - 0.09))) / np.pi
    line = ey + 0.082 - 0.004 * ss(0.0, 0.03, np.abs(x)) - 0.046 * ss(0.12, 0.42, turn)
    line = line + (neck[1] + 0.035 - (ey + 0.036)) * ss(0.6, 0.86, turn)
    hair = ss(line - 0.002, line + 0.008, y) * on_head
    col = paint(col, hair, skin['hair']) * (1 + 0.1 * hair * np.sin(x * 1500 + z * 400))[..., None]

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
    a = ap.parse_args()

    design = json.load(open(a.design))
    ual = json.load(open(a.skeleton))['joints']
    V, VT, faces = read_obj(os.path.join(a.cache, '3dobjs/base.obj'))
    apply_targets(V, a.cache, design['targets'])
    skel = json.load(open(os.path.join(a.cache, 'rigs/default.mhskel')))
    eyes_v, eyes_obj = fit_proxy(os.path.join(a.cache, 'eyes/high-poly/high-poly.mhclo'), V)
    _, eVT, efaces = read_obj(eyes_obj)

    body_faces = [f for f in faces if f[2] == 'body']
    lash_faces = [f for f in faces if f[2] in LASH_GROUPS]
    body_ids = sorted({i for vi, _, _ in body_faces for i in vi})
    used = sorted(set(body_ids) | {i for vi, _, _ in lash_faces for i in vi})
    scale = design['height'] / (V[body_ids, 1].max() - V[body_ids, 1].min())
    lift = -V[body_ids, 1].min()

    def place(p):
        return (np.asarray(p) + [0, lift, 0]) * scale

    remap = {old: new for new, old in enumerate(used)}
    verts = np.concatenate([place(V[used]), place(eyes_v)])
    eye0 = len(used)
    polys, uvs, mats = [], [], []
    for vi, ti, _ in body_faces:
        polys.append([remap[i] for i in vi])
        uvs.append([VT[t] for t in ti])
        mats.append(0)
    for vi, _, _ in lash_faces:
        polys.append([remap[i] for i in vi])
        uvs.append([LASH_UV] * len(vi))
        mats.append(0)
    for vi, ti, _ in efaces:
        polys.append([eye0 + i for i in vi])
        uvs.append([eVT[t] for t in ti])
        mats.append(1)

    me = bpy.data.meshes.new(design['name'])
    me.from_pydata([to_blender(v) for v in verts], [], polys)
    uv = me.uv_layers.new(name='UVMap')
    for p in me.polygons:
        p.material_index = mats[p.index]
        p.use_smooth = True
        for li, t in zip(p.loop_indices, uvs[p.index]):
            uv.data[li].uv = t
    me.validate()

    marks = {g: place(V[sorted({i for vi, _, gg in faces if gg == g for i in vi})].mean(0)) for g in MARK_GROUPS}
    tri_uv, tri_p = [], []
    for vi, ti, _ in body_faces:
        for j in range(1, len(vi) - 1):
            tri_uv.append(VT[[ti[0], ti[j], ti[j + 1]]])
            tri_p.append(place(V[[vi[0], vi[j], vi[j + 1]]]))
    skin = image(f"{design['name']}-skin", skin_texture(a.texture, np.array(tri_uv), np.array(tri_p), marks, design['skin']))
    eyes = bpy.data.images.load(os.path.join(a.cache, 'eyes/materials/brown_eye.png'))
    eyes.scale(256, 256)
    eyes.pack()
    me.materials.append(material('skin', skin, 0.5))
    me.materials.append(material('eyes', eyes, 0.12))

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

    J_mh = {name: V[idx].mean(0) for name, idx in skel['joints'].items()}
    arm = repose(obj, {n: place(J_mh[m]) for n, m in MH_JOINT.items()}, {n: place(J_mh[m]) for n, m in MH_TIP.items()}, ual)
    joints = {n: to_gltf(p) for n, p in posed_joints(arm).items()}
    rest_verts = np.array([to_gltf(v.co) for v in obj.data.vertices])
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
