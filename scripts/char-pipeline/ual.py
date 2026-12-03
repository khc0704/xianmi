import numpy as np
import bpy
from mathutils import Matrix, Vector

UAL_DEFORM = (
    'pelvis', 'spine_01', 'spine_02', 'spine_03', 'neck_01', 'Head',
    'clavicle_l', 'upperarm_l', 'lowerarm_l', 'hand_l', 'thigh_l', 'calf_l', 'foot_l', 'ball_l',
    'clavicle_r', 'upperarm_r', 'lowerarm_r', 'hand_r', 'thigh_r', 'calf_r', 'foot_r', 'ball_r',
)
CLOTH_PARENT = {'robe_f': 'pelvis', 'robe_b': 'pelvis', 'skirt_l': 'pelvis', 'skirt_r': 'pelvis', 'hair': 'Head'}
UAL_CHILD = {
    'pelvis': 'spine_01', 'spine_01': 'spine_02', 'spine_02': 'spine_03', 'spine_03': 'neck_01', 'neck_01': 'Head',
    'clavicle_l': 'upperarm_l', 'upperarm_l': 'lowerarm_l', 'lowerarm_l': 'hand_l', 'hand_l': 'middle_01_l',
    'thigh_l': 'calf_l', 'calf_l': 'foot_l', 'foot_l': 'ball_l',
}
REPOSED = ('upperarm_l', 'lowerarm_l', 'hand_l', 'thigh_l', 'calf_l', 'foot_l')


def flip(name):
    if '.L' in name:
        return name.replace('.L', '.R')
    return name[:-2] + '_r' if name.endswith('_l') else name


def mirror_names(table):
    out = dict(table)
    for k, v in table.items():
        out[flip(k)] = flip(v) if isinstance(v, str) else v
    return out


UAL_CHILD = mirror_names(UAL_CHILD)
REPOSED = REPOSED + tuple(flip(n) for n in REPOSED)


def to_blender(p):
    return Vector((p[0], -p[2], p[1]))


def to_gltf(v):
    return [v[0], v[2], -v[1]]


def build_armature(name, heads, tails, parent):
    arm = bpy.data.objects.new(name, bpy.data.armatures.new(name))
    bpy.context.scene.collection.objects.link(arm)
    bpy.context.view_layer.objects.active = arm
    bpy.ops.object.mode_set(mode='EDIT')
    for n in heads:
        eb = arm.data.edit_bones.new(n)
        eb.head = heads[n]
        eb.tail = tails[n]
    for n in heads:
        if parent.get(n) in heads:
            arm.data.edit_bones[n].parent = arm.data.edit_bones[parent[n]]
    bpy.ops.object.mode_set(mode='OBJECT')
    return arm


def attach(obj, arm):
    obj.parent = arm
    obj.modifiers.clear()
    mod = obj.modifiers.new('Armature', 'ARMATURE')
    mod.object = arm


def tails_from(heads, tips):
    tails = {}
    for n, h in heads.items():
        child = UAL_CHILD.get(n)
        t = heads.get(child) if child in heads else tips.get(n)
        tails[n] = t if t is not None and (t - h).length > 1e-4 else h + Vector((0, 0, 0.05))
    return tails


def repose(obj, J, tips, ual):
    parent = {n: ual[n]['parent'] for n in UAL_DEFORM}
    heads = {n: to_blender(J[n]) for n in UAL_DEFORM}
    arm = build_armature('fit', heads, tails_from(heads, {n: to_blender(p) for n, p in tips.items()}), parent)
    attach(obj, arm)
    for n in REPOSED:
        bpy.context.view_layer.update()
        pb = arm.pose.bones[n]
        target = (to_blender(ual[UAL_CHILD[n]]['p']) - to_blender(ual[n]['p'])).normalized()
        turn = (pb.tail - pb.head).normalized().rotation_difference(target).to_matrix().to_4x4()
        pivot = Matrix.Translation(pb.head)
        pb.matrix = pivot @ turn @ pivot.inverted() @ pb.matrix
    bpy.context.view_layer.update()
    posed = {n: arm.pose.bones[n].head.copy() for n in UAL_DEFORM}
    posed_tips = {n: arm.pose.bones[n].tail.copy() for n in UAL_DEFORM}

    dg = bpy.context.evaluated_depsgraph_get()
    baked = bpy.data.meshes.new_from_object(obj.evaluated_get(dg), preserve_all_data_layers=True, depsgraph=dg)
    ground = Vector((0, 0, -min(v.co.z for v in baked.vertices)))
    baked.transform(Matrix.Translation(ground))
    old = obj.data
    obj.modifiers.clear()
    obj.parent = None
    obj.data = baked
    bpy.data.meshes.remove(old)
    bpy.data.objects.remove(arm)

    posed = {n: p + ground for n, p in posed.items()}
    posed_tips = {n: p + ground for n, p in posed_tips.items()}
    rest = build_armature('UAL', posed, tails_from(posed, posed_tips), parent)
    attach(obj, rest)
    return rest


def posed_joints(arm):
    return {b.name: b.head_local.copy() for b in arm.data.bones}


def export_glb(objects, path, attributes=False):
    bpy.ops.object.select_all(action='DESELECT')
    for o in objects:
        o.select_set(True)
    bpy.ops.export_scene.gltf(
        filepath=path,
        export_format='GLB',
        use_selection=True,
        export_skins=True,
        export_animations=False,
        export_yup=True,
        export_attributes=attributes,
    )


def apply_modifier(obj, mod):
    with bpy.context.temp_override(object=obj, active_object=obj):
        bpy.ops.object.modifier_apply(modifier=mod.name)


def weight_matrix(obj, names):
    index = {vg.index: names.index(vg.name) for vg in obj.vertex_groups if vg.name in names}
    W = np.zeros((len(obj.data.vertices), len(names)))
    for v in obj.data.vertices:
        for g in v.groups:
            if g.group in index:
                W[v.index, index[g.group]] = g.weight
    return W


def write_weights(obj, W, names, fallback='pelvis'):
    top = np.argsort(-W, axis=1)[:, :4]
    for vg in list(obj.vertex_groups):
        obj.vertex_groups.remove(vg)
    groups = [obj.vertex_groups.new(name=n) for n in names]
    for i in range(W.shape[0]):
        w = W[i, top[i]]
        total = w.sum()
        if total < 1e-8:
            groups[names.index(fallback)].add([i], 1.0, 'REPLACE')
            continue
        for j, wj in zip(top[i], w / total):
            if wj > 1e-4:
                groups[j].add([i], float(wj), 'REPLACE')
