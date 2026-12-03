import argparse
import json
import math
import os
import sys

import bpy
import numpy as np
from mathutils import Matrix, Vector

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from ual import UAL_DEFORM, export_rest, mirror_names, posed_joints, repose, to_blender, to_gltf  # noqa: E402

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
KEEP_GROUPS = ('body',)
LASH_GROUPS = ('helper-l-eyelashes-1', 'helper-l-eyelashes-2', 'helper-r-eyelashes-1', 'helper-r-eyelashes-2')
SWATCH_LASH = (0.992, 0.992)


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
                faces.append(([int(r[0]) - 1 for r in refs], [int(r[1]) - 1 if len(r) > 1 and r[1] else -1 for r in refs], group))
    return np.array(V), np.array(VT) if VT else np.zeros((0, 2)), faces


def apply_targets(V, cache, targets):
    for name, weight in targets.items():
        with open(os.path.join(cache, 'targets', name + '.target')) as f:
            rows = [line.split() for line in f if line[:1].isdigit()]
        idx = np.array([int(r[0]) for r in rows])
        delta = np.array([[float(x) for x in r[1:4]] for r in rows])
        np.add.at(V, idx, delta * weight)


def mhclo_fit(path, V):
    scales, refs, obj = {}, [], None
    in_verts = False
    with open(path) as f:
        for line in f:
            words = line.split()
            if not words or words[0].startswith('#'):
                in_verts = False if not words else in_verts
                continue
            if words[0] in ('x_scale', 'y_scale', 'z_scale'):
                i, j, d = int(words[1]), int(words[2]), float(words[3])
                axis = 'xyz'.index(words[0][0])
                scales[axis] = abs(V[i, axis] - V[j, axis]) / d
            elif words[0] == 'obj_file':
                obj = words[1]
            elif words[0] == 'verts':
                in_verts = True
            elif in_verts and len(words) in (1, 9):
                refs.append(words)
            elif in_verts:
                in_verts = False
    out = []
    for r in refs:
        if len(r) == 1:
            out.append(V[int(r[0])])
            continue
        v = np.array([int(x) for x in r[:3]])
        w = np.array([float(x) for x in r[3:6]])
        d = np.array([float(x) for x in r[6:9]]) * np.array([scales[0], scales[1], scales[2]])
        out.append((V[v] * w[:, None]).sum(0) + d)
    return np.array(out), os.path.join(os.path.dirname(path), obj)


def mh_joints(skel, V):
    return {name: V[idx].mean(0) for name, idx in skel['joints'].items()}


def mh_group_centers(V, faces, names):
    out = {}
    for name in names:
        idx = sorted({i for vi, _, g in faces if g == name for i in vi})
        if idx:
            out[name] = V[idx].mean(0)
    return out


def ual_bone_of(mh_bone, skel):
    b = mh_bone
    while b is not None:
        if b in MH_BONE:
            return MH_BONE[b]
        b = skel['bones'][b]['parent']
    return 'pelvis'


def smooth(e0, e1, x):
    t = np.clip((x - e0) / (e1 - e0), 0.0, 1.0)
    return t * t * (3 - 2 * t)


def rasterize(size, tri_uv, tri_p):
    P = np.zeros((size, size, 3), np.float32)
    N = np.zeros((size, size, 3), np.float32)
    mask = np.zeros((size, size), bool)
    px = tri_uv * size - 0.5
    for t in range(len(px)):
        a, b, c = px[t]
        x0, y0 = np.floor(np.minimum(np.minimum(a, b), c)).astype(int)
        x1, y1 = np.ceil(np.maximum(np.maximum(a, b), c)).astype(int)
        x0, y0 = max(x0, 0), max(y0, 0)
        x1, y1 = min(x1, size - 1), min(y1, size - 1)
        if x1 < x0 or y1 < y0:
            continue
        xs, ys = np.meshgrid(np.arange(x0, x1 + 1), np.arange(y0, y1 + 1))
        det = (b[1] - c[1]) * (a[0] - c[0]) + (c[0] - b[0]) * (a[1] - c[1])
        if abs(det) < 1e-12:
            continue
        l0 = ((b[1] - c[1]) * (xs - c[0]) + (c[0] - b[0]) * (ys - c[1])) / det
        l1 = ((c[1] - a[1]) * (xs - c[0]) + (a[0] - c[0]) * (ys - c[1])) / det
        l2 = 1 - l0 - l1
        inside = (l0 >= -0.02) & (l1 >= -0.02) & (l2 >= -0.02)
        if not inside.any():
            continue
        pa, pb, pc = tri_p[t]
        p = l0[..., None] * pa + l1[..., None] * pb + l2[..., None] * pc
        n = np.cross(pb - pa, pc - pa)
        n = n / (np.linalg.norm(n) + 1e-12)
        yy, xx = ys[inside], xs[inside]
        P[yy, xx] = p[inside]
        N[yy, xx] = n
        mask[yy, xx] = True
    return P, N, mask


def dilate(img, mask, passes=8):
    img = img.copy()
    mask = mask.copy()
    for _ in range(passes):
        grown = img.copy()
        newmask = mask.copy()
        for dy, dx in ((0, 1), (0, -1), (1, 0), (-1, 0)):
            shifted = np.roll(np.roll(img, dy, 0), dx, 1)
            smask = np.roll(np.roll(mask, dy, 0), dx, 1)
            take = smask & ~newmask
            grown[take] = shifted[take]
            newmask |= take
        img, mask = grown, newmask
    return img


def skin_texture(size, tri_uv, tri_p, marks, design):
    P, N, mask = rasterize(size, tri_uv, tri_p)
    x, y, z = P[..., 0], P[..., 1], P[..., 2]
    tone = np.array(design['tone'], np.float32)
    grain = 0.5 + 0.25 * np.sin(x * 211 + y * 37) * np.sin(y * 173 - z * 59) + 0.25 * np.sin(z * 301 + x * 97)
    col = tone[None, None, :] * (0.97 + 0.05 * grain[..., None])
    eye_l, eye_r, mouth = marks['eye_l'], marks['eye_r'], marks['mouth']
    front = smooth(eye_l[2] - 0.05, eye_l[2] - 0.02, z)

    cheek = np.zeros_like(x)
    for e in (eye_l, eye_r):
        d = np.hypot((x - e[0]) / 0.03, (y - (e[1] - 0.035)) / 0.022)
        cheek = np.maximum(cheek, smooth(1.0, 0.0, d))
    col = col * (1 - 0.06 * cheek[..., None]) + np.array([0.92, 0.6, 0.55]) * 0.06 * cheek[..., None]

    lip_d = np.hypot((x - mouth[0]) / 0.024, (y - mouth[1]) / 0.0105)
    lips = smooth(1.0, 0.75, lip_d) * smooth(mouth[2] - 0.02, mouth[2] - 0.004, z)
    col = col * (1 - lips[..., None] * 0.85) + np.array(design['lips']) * lips[..., None] * 0.85

    brows = np.zeros_like(x)
    for e, side in ((eye_l, 1), (eye_r, -1)):
        u = (x - e[0]) * side
        v = y - e[1]
        arch = 0.0175 + 0.0045 * (1 - np.clip(((u - 0.006) / 0.026) ** 2, 0, 1))
        thick = 0.0042 - 0.0022 * smooth(-0.015, 0.028, u)
        body = smooth(thick, thick * 0.45, np.abs(v - arch)) * smooth(-0.021, -0.016, u) * smooth(0.031, 0.024, u)
        strands = 0.75 + 0.25 * np.sin((u * 900 + v * 2600) * side)
        brows = np.maximum(brows, body * strands * front)
    col = col * (1 - brows[..., None]) + np.array(design['brows']) * brows[..., None]

    head = marks['head']
    rel = z - head[2]
    hairline = np.where(rel > 0, eye_l[1] + 0.068 - 0.02 * smooth(0.0, 0.04, np.abs(x)) * 0, 0) + 0
    fwd = smooth(-0.02, 0.07, rel)
    line = (eye_l[1] + 0.07) * fwd + (marks['neck'][1] + 0.05) * (1 - fwd)
    temple = smooth(0.055, 0.07, np.abs(x)) * smooth(0.04, 0.0, rel)
    line = line - 0.035 * temple * smooth(eye_l[1] + 0.0, eye_l[1] + 0.03, y)
    hair = smooth(line - 0.004, line + 0.006, y) * (y > marks['neck'][1])
    strands = 0.85 + 0.15 * np.sin(x * 1400 + z * 300)
    col = col * (1 - hair[..., None]) + np.array(design['hair']) * strands[..., None] * hair[..., None]
    del hairline

    rgba = np.concatenate([np.clip(col, 0, 1), np.ones((size, size, 1), np.float32)], axis=2)
    rgba = dilate(rgba, mask)
    s0 = int(SWATCH_LASH[0] * size) - 2
    rgba[s0:, s0:, :3] = design['brows']
    return rgba


def image(name, rgba):
    size = rgba.shape[0]
    img = bpy.data.images.new(name, size, size, alpha=False)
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


def main():
    ap = argparse.ArgumentParser(description='Design a MakeHuman body and export it skinned in the UAL rest pose.')
    ap.add_argument('cache', help='MakeHuman data directory (from run.mjs fetch)')
    ap.add_argument('design', help='design JSON (targets, height, skin colours)')
    ap.add_argument('skeleton', help='UAL skeleton JSON (from skeleton.mjs)')
    ap.add_argument('out', help='output GLB (body in the UAL rest pose)')
    ap.add_argument('--joints', required=True)
    ap.add_argument('--texture', type=int, default=2048)
    a = ap.parse_args()

    design = json.load(open(a.design))
    ual = json.load(open(a.skeleton))['joints']
    V, VT, faces = read_obj(os.path.join(a.cache, '3dobjs/base.obj'))
    apply_targets(V, a.cache, design['targets'])
    skel = json.load(open(os.path.join(a.cache, 'rigs/default.mhskel')))
    J_mh = mh_joints(skel, V)
    centers = mh_group_centers(V, faces, ('joint-l-eye', 'joint-r-eye', 'joint-mouth', 'joint-head', 'joint-neck'))
    eyes_v, eyes_obj = mhclo_fit(os.path.join(a.cache, 'eyes/high-poly/high-poly.mhclo'), V)
    eV, eVT, efaces = read_obj(eyes_obj)

    body_faces = [f for f in faces if f[2] in KEEP_GROUPS]
    lash_faces = [f for f in faces if f[2] in LASH_GROUPS]
    used = sorted({i for vi, _, _ in body_faces + lash_faces for i in vi})
    ys = V[sorted({i for vi, _, _ in body_faces for i in vi}), 1]
    scale = design['height'] / (ys.max() - ys.min())
    lift = -ys.min()
    place = lambda p: (np.asarray(p) + [0, lift, 0]) * scale
    remap = {old: new for new, old in enumerate(used)}

    verts = [place(V[i]) for i in used] + [place(v) for v in eyes_v]
    eye0 = len(used)
    poly, uvs, mats = [], [], []
    for vi, ti, _ in body_faces:
        poly.append([remap[i] for i in vi])
        uvs.append([VT[t] for t in ti])
        mats.append(0)
    for vi, _, _ in lash_faces:
        poly.append([remap[i] for i in vi])
        uvs.append([SWATCH_LASH] * len(vi))
        mats.append(0)
    for vi, ti, _ in efaces:
        poly.append([eye0 + i for i in vi])
        uvs.append([eVT[t] for t in ti])
        mats.append(1)

    me = bpy.data.meshes.new(design['name'])
    me.from_pydata([to_blender(v) for v in verts], [], poly)
    me.validate()
    uv = me.uv_layers.new(name='UVMap')
    k = 0
    for p, face_uv in zip(me.polygons, uvs):
        p.material_index = mats[p.index]
        p.use_smooth = True
        for li, t in zip(p.loop_indices, face_uv):
            uv.data[li].uv = t
        k += 1

    marks = {
        'eye_l': place(centers['joint-l-eye']),
        'eye_r': place(centers['joint-r-eye']),
        'mouth': place(centers['joint-mouth']),
        'head': place(centers['joint-head']),
        'neck': place(centers['joint-neck']),
    }
    tri_uv, tri_p = [], []
    for vi, ti, _ in body_faces:
        for j in range(1, len(vi) - 1):
            tri_uv.append([VT[ti[0]], VT[ti[j]], VT[ti[j + 1]]])
            tri_p.append([place(V[vi[0]]), place(V[vi[j]]), place(V[vi[j + 1]])])
    skin = image('skin', skin_texture(a.texture, np.array(tri_uv), np.array(tri_p), marks, design['skin']))
    eye_img = bpy.data.images.load(os.path.join(a.cache, 'eyes/materials/brown_eye.png'))
    eye_img.scale(512, 512)
    eye_img.pack()
    me.materials.append(material('skin', skin, 0.55))
    me.materials.append(material('eyes', eye_img, 0.15))

    obj = bpy.data.objects.new(design['name'], me)
    bpy.context.scene.collection.objects.link(obj)

    weights = json.load(open(os.path.join(a.cache, 'rigs/default_weights.mhw')))['weights']
    groups = {n: obj.vertex_groups.new(name=n) for n in UAL_DEFORM}
    acc = {}
    for bone, pairs in weights.items():
        target = ual_bone_of(bone, skel)
        for vi, w in pairs:
            if vi in remap:
                key = (remap[vi], target)
                acc[key] = acc.get(key, 0.0) + w
    for (vi, bone), w in acc.items():
        groups[bone].add([vi], w, 'ADD')
    groups['Head'].add(list(range(eye0, len(verts))), 1.0, 'REPLACE')

    J = {n: place(J_mh[m]) for n, m in MH_JOINT.items()}
    tips = {n: place(J_mh[m]) for n, m in MH_TIP.items()}
    arm = repose(obj, J, tips, ual)
    rest = posed_joints(arm)
    export_rest(obj, arm, a.out)
    with open(a.joints, 'w') as f:
        json.dump({
            'design': design['name'],
            'height': design['height'],
            'scale_from_makehuman_units': scale,
            'vertices': len(me.vertices),
            'triangles': sum(len(p.vertices) - 2 for p in me.polygons),
            'joints': {n: to_gltf(p) for n, p in rest.items()},
        }, f, indent=1)
    print(json.dumps({'out': a.out, 'vertices': len(me.vertices), 'triangles': sum(len(p.vertices) - 2 for p in me.polygons)}))


main()
