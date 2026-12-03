import argparse
import json
import math

import bpy
import bmesh
import numpy as np
from mathutils import Matrix, Vector

UAL_JOINTS = {
    'pelvis': (0.0, 0.0273, 0.5012),
    'spine_01': (0.0, 0.0087, 0.5743),
    'spine_02': (0.0, 0.0, 0.6416),
    'spine_03': (0.0, 0.0027, 0.7188),
    'neck_01': (0.0, 0.006, 0.8133),
    'Head': (0.0, -0.0027, 0.8576),
    'clavicle_l': (0.0103, -0.039, 0.797),
    'upperarm_l': (0.1049, 0.0358, 0.7877),
    'lowerarm_l': (0.2549, 0.0383, 0.7877),
    'hand_l': (0.404, 0.0358, 0.7877),
    'thigh_l': (0.0487, -0.0008, 0.5096),
    'calf_l': (0.0487, 0.0008, 0.2907),
    'foot_l': (0.0487, 0.0196, 0.0567),
    'ball_l': (0.0487, -0.0619, 0.0083),
}
TORSO_DEPTH = {'pelvis': 0.725, 'spine_01': 0.598, 'spine_02': 0.587, 'spine_03': 0.494, 'neck_01': 0.31, 'Head': 0.445}
ELBOW = 0.3516
WRIST = 0.7011
WAIST = 0.5877
CROTCH = 0.46

PARENT = {
    'pelvis': 'root',
    'spine_01': 'pelvis',
    'spine_02': 'spine_01',
    'spine_03': 'spine_02',
    'neck_01': 'spine_03',
    'Head': 'neck_01',
    'clavicle_l': 'spine_03',
    'upperarm_l': 'clavicle_l',
    'lowerarm_l': 'upperarm_l',
    'hand_l': 'lowerarm_l',
    'thigh_l': 'pelvis',
    'calf_l': 'thigh_l',
    'foot_l': 'calf_l',
    'ball_l': 'foot_l',
    'skirt_l': 'pelvis',
    'robe_f': 'pelvis',
    'robe_b': 'pelvis',
}
CHILD = {
    'pelvis': 'spine_01',
    'spine_01': 'spine_02',
    'spine_02': 'spine_03',
    'spine_03': 'neck_01',
    'neck_01': 'Head',
    'clavicle_l': 'upperarm_l',
    'upperarm_l': 'lowerarm_l',
    'lowerarm_l': 'hand_l',
    'thigh_l': 'calf_l',
    'calf_l': 'foot_l',
    'foot_l': 'ball_l',
}
CLOTH_BONES = ('skirt_l', 'skirt_r', 'robe_f', 'robe_b')


def mirrored(table):
    out = {}
    for name, value in table.items():
        out[name] = value
        if name.endswith('_l'):
            other = name[:-2] + '_r'
            out[other] = (-value[0], *value[1:]) if isinstance(value, tuple) else (value[:-2] + '_r' if value.endswith('_l') else value)
    return out


UAL_JOINTS = mirrored(UAL_JOINTS)
PARENT = mirrored(PARENT)
CHILD = mirrored(CHILD)


def ss(e0, e1, x):
    t = np.clip((x - e0) / (e1 - e0), 0.0, 1.0)
    return t * t * (3 - 2 * t)


def load_mesh(path):
    bpy.ops.wm.read_factory_settings(use_empty=True)
    bpy.ops.import_scene.gltf(filepath=path)
    meshes = [o for o in bpy.data.objects if o.type == 'MESH']
    if not meshes:
        raise SystemExit('no mesh in input')
    dg = bpy.context.evaluated_depsgraph_get()
    bm = bmesh.new()
    materials = []
    for o in meshes:
        me = bpy.data.meshes.new_from_object(o, preserve_all_data_layers=True, depsgraph=dg)
        me.transform(o.matrix_world)
        offset = len(materials)
        for m in me.materials:
            materials.append(m)
        for p in me.polygons:
            p.material_index += offset
        bm.from_mesh(me)
    for o in list(bpy.data.objects):
        bpy.data.objects.remove(o)
    bmesh.ops.remove_doubles(bm, verts=bm.verts, dist=1e-5)
    me = bpy.data.meshes.new('character')
    bm.to_mesh(me)
    bm.free()
    for m in materials:
        me.materials.append(m)
    obj = bpy.data.objects.new('character', me)
    bpy.context.scene.collection.objects.link(obj)
    return obj


def vertices(obj):
    co = np.empty(len(obj.data.vertices) * 3)
    obj.data.vertices.foreach_get('co', co)
    return co.reshape(-1, 3)


def normalize(obj, height, facing):
    v = vertices(obj)
    z0, z1 = v[:, 2].min(), v[:, 2].max()
    h = z1 - z0
    band = v[(v[:, 2] > z0 + 0.45 * h) & (v[:, 2] < z0 + 0.85 * h)][:, :2]
    evals, evecs = np.linalg.eigh(np.cov((band - band.mean(0)).T))
    lateral = evecs[:, 1]
    forward = np.array([-lateral[1], lateral[0]])
    feet = v[v[:, 2] < z0 + 0.03 * h][:, :2]
    shins = v[(v[:, 2] > z0 + 0.05 * h) & (v[:, 2] < z0 + 0.12 * h)][:, :2]
    signal = float((feet.mean(0) - shins.mean(0)) @ forward) / h if len(feet) and len(shins) else 0.0
    if facing == 'auto':
        if abs(signal) > 0.004:
            forward = forward * math.copysign(1, signal)
            how = f'feet ({signal:+.4f})'
        else:
            forward = forward if forward @ np.array([0, -1]) >= 0 else -forward
            how = f'ambiguous ({signal:+.4f}), kept closest to glTF +Z'
    else:
        gltf = {'+z': (0, -1), '-z': (0, 1), '+x': (1, 0), '-x': (-1, 0)}[facing]
        forward = np.array(gltf, float)
        how = 'forced'
    yaw = math.atan2(-1, 0) - math.atan2(forward[1], forward[0])
    rot = Matrix.Rotation(yaw, 4, 'Z')
    s = height / h
    obj.data.transform(Matrix.Scale(s, 4) @ rot @ Matrix.Translation((0, 0, -z0)))
    v = vertices(obj)
    hips = v[(v[:, 2] > 0.46 * height) & (v[:, 2] < 0.56 * height)]
    hips = hips[np.abs(hips[:, 0] - np.median(hips[:, 0])) < 0.12 * height]
    cx = (hips[:, 0].min() + hips[:, 0].max()) / 2
    cy = (hips[:, 1].min() + hips[:, 1].max()) / 2
    obj.data.transform(Matrix.Translation((-cx, -cy, 0)))
    return {'scale': s, 'yaw_degrees': math.degrees(yaw), 'facing': how}


def slab(v, z, half, xmin=-1e9, xmax=1e9):
    m = (np.abs(v[:, 2] - z) < half) & (v[:, 0] > xmin) & (v[:, 0] < xmax)
    return v[m]


def legs_apart(v, z, H):
    sl = slab(v, z, 0.006 * H)
    if len(sl) < 12:
        return False
    return not np.any(np.abs(sl[:, 0]) < 0.012 * H) and np.any(sl[:, 0] > 0) and np.any(sl[:, 0] < 0)


def fit_joints(v, H):
    J = {n: np.array(p, float) * H for n, p in UAL_JOINTS.items()}
    for name, ratio in TORSO_DEPTH.items():
        sl = slab(v, J[name][2], 0.012 * H, -0.0875 * H, 0.0875 * H)
        if len(sl) > 8:
            J[name][1] = sl[:, 1].min() + ratio * (sl[:, 1].max() - sl[:, 1].min())
    for side, sgn in (('l', 1), ('r', -1)):
        for n in (f'clavicle_{side}', f'upperarm_{side}'):
            J[n][1] += J['spine_03'][1] - UAL_JOINTS['spine_03'][1] * H
        for n in (f'thigh_{side}',):
            J[n][1] += J['pelvis'][1] - UAL_JOINTS['pelvis'][1] * H
        sh = J[f'upperarm_{side}']
        arm = v[(sgn * v[:, 0] > 0.14 * H) & (v[:, 2] > 0.38 * H) & (v[:, 2] < 0.9 * H)]
        if len(arm) > 30:
            d = np.linalg.norm(arm - sh, axis=1)
            tip = arm[np.argmax(d)]
            axis = (tip - sh) / np.linalg.norm(tip - sh)
            length = np.linalg.norm(tip - sh)
            along = (arm - sh) @ axis
            for name, t in ((f'lowerarm_{side}', ELBOW), (f'hand_{side}', WRIST)):
                guess = sh + axis * length * t
                ring = arm[np.abs(along - length * t) < 0.025 * H]
                J[name] = ring.mean(0) if len(ring) > 10 else guess
        for name, z in ((f'calf_{side}', J[f'calf_{side}'][2]), (f'foot_{side}', J[f'foot_{side}'][2])):
            if legs_apart(v, z, H):
                sl = slab(v, z, 0.006 * H)
                sl = sl[sgn * sl[:, 0] > 0]
                J[name][0] = (sl[:, 0].min() + sl[:, 0].max()) / 2
                J[name][1] = (sl[:, 1].min() + sl[:, 1].max()) / 2 + (0.0044 * H if name.startswith('foot') else 0)
        foot = J[f'foot_{side}']
        J[f'ball_{side}'] = foot + (np.array(UAL_JOINTS[f'ball_{side}']) - np.array(UAL_JOINTS[f'foot_{side}'])) * H
        J[f'skirt_{side}'] = J[f'thigh_{side}'].copy()
    J['root'] = np.zeros(3)
    J['robe_f'] = np.array([0, J['pelvis'][1] - 0.075 * H, 0.5467 * H])
    J['robe_b'] = np.array([0, J['pelvis'][1] + 0.035 * H, 0.5467 * H])
    return J


def build_armature(J, H):
    data = bpy.data.armatures.new('rig')
    arm = bpy.data.objects.new('rig', data)
    bpy.context.scene.collection.objects.link(arm)
    bpy.context.view_layer.objects.active = arm
    bpy.ops.object.mode_set(mode='EDIT')
    bones = {}
    for name in ['root', *PARENT.keys()]:
        b = data.edit_bones.new(name)
        b.head = Vector(J[name])
        if name in CHILD:
            tail = J[CHILD[name]]
        elif name.startswith('hand'):
            tail = J[name] + (J[name] - J[PARENT[name]]) * 0.35
        elif name == 'Head':
            tail = J[name] + np.array([0, 0, 0.1 * H])
        elif name.startswith('ball'):
            tail = J[name] + np.array([0, -0.04 * H, 0])
        else:
            tail = J[name] + np.array([0, 0, -0.08 * H])
        if np.linalg.norm(tail - J[name]) < 1e-4:
            tail = J[name] + np.array([0, 0, 0.05 * H])
        b.tail = Vector(tail)
        bones[name] = b
    for name, parent in PARENT.items():
        bones[name].parent = bones[parent]
    bpy.ops.object.mode_set(mode='OBJECT')
    for b in data.bones:
        b.use_deform = b.name not in ('root', *CLOTH_BONES)
    return arm


def unweighted(obj):
    count = 0
    for v in obj.data.vertices:
        if sum(g.weight for g in v.groups) < 1e-6:
            count += 1
    return count


def auto_weights(obj, arm):
    bpy.ops.object.select_all(action='DESELECT')
    obj.select_set(True)
    arm.select_set(True)
    bpy.context.view_layer.objects.active = arm
    bpy.ops.object.parent_set(type='ARMATURE_AUTO')


def apply_modifier(obj, mod):
    with bpy.context.temp_override(object=obj, active_object=obj):
        bpy.ops.object.modifier_apply(modifier=mod.name)


def proxy_weights(obj, arm, H):
    dg = bpy.context.evaluated_depsgraph_get()
    proxy = bpy.data.objects.new('proxy', obj.data.copy())
    bpy.context.scene.collection.objects.link(proxy)
    mod = proxy.modifiers.new('remesh', 'REMESH')
    mod.mode = 'VOXEL'
    mod.voxel_size = 0.009 * H
    apply_modifier(proxy, mod)
    auto_weights(proxy, arm)
    for vg in list(obj.vertex_groups):
        obj.vertex_groups.remove(vg)
    for vg in proxy.vertex_groups:
        obj.vertex_groups.new(name=vg.name)
    dt = obj.modifiers.new('weights', 'DATA_TRANSFER')
    dt.object = proxy
    dt.use_vert_data = True
    dt.data_types_verts = {'VGROUP_WEIGHTS'}
    dt.vert_mapping = 'POLYINTERP_NEAREST'
    dt.layers_vgroup_select_src = 'ALL'
    dt.layers_vgroup_select_dst = 'NAME'
    obj.modifiers.move(obj.modifiers.find('weights'), 0)
    apply_modifier(obj, dt)
    bpy.data.objects.remove(proxy)
    del dg


def weight_matrix(obj, names):
    index = {vg.index: names.index(vg.name) for vg in obj.vertex_groups if vg.name in names}
    W = np.zeros((len(obj.data.vertices), len(names)))
    for v in obj.data.vertices:
        for g in v.groups:
            if g.group in index:
                W[v.index, index[g.group]] = g.weight
    return W


def robe_rows(v, H):
    rows = {}
    for k in range(2, int(CROTCH * 100) + 1):
        z = k * 0.01 * H
        rows[k] = 0.0 if legs_apart(v, z, H) else 1.0
    return rows


def cloth_weights(v, W, names, J, H):
    rows = robe_rows(v, H)
    keys = np.array(sorted(rows))
    flags = np.array([rows[k] for k in keys])
    robe = np.interp(v[:, 2] / (0.01 * H), keys, flags, left=flags[0], right=0.0)
    robe *= ss((CROTCH + 0.03) * H, (CROTCH - 0.03) * H, v[:, 2])
    top = WAIST * H
    h = ss(top - 0.01 * H, top - 0.17 * H, v[:, 2])
    y0 = J['pelvis'][1]
    rad = np.hypot(v[:, 0], (v[:, 1] - y0) / 0.84) + 1e-9
    front = -(v[:, 1] - y0) / 0.84 / rad
    left = ss(-0.55, 0.55, v[:, 0] / rad)
    panel = 0.6 * np.maximum(ss(0.2, 0.9, front), ss(0.2, 0.9, -front))
    cloth = np.zeros_like(W)
    col = {n: i for i, n in enumerate(names)}
    cloth[:, col['pelvis']] = 1 - h
    cloth[:, col['skirt_l']] = h * (1 - panel) * left
    cloth[:, col['skirt_r']] = h * (1 - panel) * (1 - left)
    cloth[:, col['robe_f']] = np.where(front > 0, h * panel, 0)
    cloth[:, col['robe_b']] = np.where(front <= 0, h * panel, 0)
    out = W * (1 - robe[:, None]) + cloth * robe[:, None]
    return out, float((robe > 0.5).mean())


def write_weights(obj, W, names):
    top = np.argsort(-W, axis=1)[:, :4]
    for vg in list(obj.vertex_groups):
        obj.vertex_groups.remove(vg)
    groups = [obj.vertex_groups.new(name=n) for n in names]
    for i in range(W.shape[0]):
        w = W[i, top[i]]
        total = w.sum()
        if total < 1e-8:
            groups[names.index('pelvis')].add([i], 1.0, 'REPLACE')
            continue
        for j, wj in zip(top[i], w / total):
            if wj > 1e-4:
                groups[j].add([i], float(wj), 'REPLACE')


def decimate(obj, target):
    tris = sum(len(p.vertices) - 2 for p in obj.data.polygons)
    if tris > target:
        mod = obj.modifiers.new('decimate', 'DECIMATE')
        mod.ratio = target / tris
        apply_modifier(obj, mod)
    return tris


def resize_textures(size):
    resized = []
    for img in bpy.data.images:
        w, h = img.size
        if max(w, h) > size:
            k = size / max(w, h)
            img.scale(max(1, round(w * k)), max(1, round(h * k)))
            resized.append(img.name)
    return resized


def to_gltf(p):
    return [float(p[0]), float(p[2]), float(-p[1])]


def main():
    ap = argparse.ArgumentParser(description='Rig an unrigged humanoid GLB onto the UAL skeleton (stage 1: Blender).')
    ap.add_argument('input')
    ap.add_argument('output', help='intermediate skinned GLB')
    ap.add_argument('--joints', required=True, help='output JSON with fitted joints (glTF axes)')
    ap.add_argument('--height', type=float, default=1.8292)
    ap.add_argument('--facing', default='auto', choices=['auto', '+z', '-z', '+x', '-x'])
    ap.add_argument('--tris', type=int, default=18000)
    ap.add_argument('--texture', type=int, default=1024)
    ap.add_argument('--weights', default='auto', choices=['auto', 'direct', 'proxy'])
    a = ap.parse_args()

    obj = load_mesh(a.input)
    H = a.height
    report = {'input': a.input, **normalize(obj, H, a.facing)}
    report['tris_in'] = decimate(obj, a.tris)
    report['tris_out'] = sum(len(p.vertices) - 2 for p in obj.data.polygons)
    v = vertices(obj)
    J = fit_joints(v, H)
    arm = build_armature(J, H)

    path = a.weights
    if path in ('auto', 'direct'):
        auto_weights(obj, arm)
        missing = unweighted(obj)
        report['direct_unweighted'] = missing
        if path == 'auto' and missing > 0.002 * len(obj.data.vertices):
            path = 'proxy'
    if path == 'proxy':
        proxy_weights(obj, arm, H)
        if obj.parent != arm:
            obj.parent = arm
        if not any(m.type == 'ARMATURE' for m in obj.modifiers):
            obj.modifiers.new('armature', 'ARMATURE').object = arm
    report['weights'] = path

    names = [b.name for b in arm.data.bones if b.name != 'root']
    W = weight_matrix(obj, names)
    W, robe_share = cloth_weights(v, W, names, J, H)
    report['robe_vertices'] = round(robe_share, 3)
    write_weights(obj, W, names)
    for b in arm.data.bones:
        b.use_deform = b.name != 'root'
    report['textures_resized'] = resize_textures(a.texture)

    bpy.ops.export_scene.gltf(
        filepath=a.output,
        export_format='GLB',
        export_animations=False,
        export_skins=True,
        export_morph=False,
        export_yup=True,
    )
    report['joints'] = {n: to_gltf(p) for n, p in J.items()}
    with open(a.joints, 'w') as f:
        json.dump(report, f, indent=1)
    print(json.dumps({k: v for k, v in report.items() if k != 'joints'}))


main()
