import argparse
import json
import os
import sys

import bpy
import bmesh
import numpy as np
from mathutils import Vector
from mathutils.bvhtree import BVHTree

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from ual import CLOTH_PARENT, UAL_DEFORM, apply_modifier, export_glb, to_blender, weight_matrix, write_weights  # noqa: E402

BONES = list(UAL_DEFORM) + list(CLOTH_PARENT)
PANEL = {1: 'robe_f', 2: 'robe_b', 3: 'skirt_l', 4: 'skirt_r'}
HAIR, HEAD, RIGID, SKIRT_BLEND = 5, 6, 7, 8
BLEND_WIDTH = 0.07
SEAM_WIDTH = 0.04
LEG_SPREAD = (0.0, 0.11)
LEG_SHARE = 0.9
OCCLUDER_MATERIAL = 'outfit'
HANDS = ('hand_l', 'hand_r')
HAND_KEEP = 0.3
PROTECT = ('Head', 'neck_01', *HANDS)


def load(path):
    before = set(bpy.data.objects)
    bpy.ops.import_scene.gltf(filepath=path)
    return [o for o in bpy.data.objects if o not in before]


def tris(obj):
    return sum(len(p.vertices) - 2 for p in obj.data.polygons)


def weld(obj):
    me = obj.data
    bm = bmesh.new()
    bm.from_mesh(me)
    bmesh.ops.remove_doubles(bm, verts=bm.verts, dist=1e-5)
    bm.to_mesh(me)
    bm.free()
    if 'custom_normal' in me.attributes:
        me.attributes.remove(me.attributes['custom_normal'])
    me.shade_smooth()


def add_cloth_bones(arm, cloth):
    bpy.context.view_layer.objects.active = arm
    bpy.ops.object.mode_set(mode='EDIT')
    for name, parent in CLOTH_PARENT.items():
        eb = arm.data.edit_bones.new(name)
        eb.head = to_blender(cloth[name])
        eb.tail = eb.head + Vector((0, 0, 0.08))
        eb.parent = arm.data.edit_bones[parent]
    bpy.ops.object.mode_set(mode='OBJECT')


def attribute(me, name):
    a = me.attributes.get(name)
    out = np.zeros(len(me.vertices))
    if a is not None and a.domain == 'POINT':
        a.data.foreach_get('value', out)
    return out


def smooth(t):
    t = np.clip(t, 0, 1)
    return t * t * (3 - 2 * t)


def leg_frame(obj, arm, rows):
    bones = arm.data.bones
    head = lambda n: arm.matrix_world @ bones[n].head_local
    hip = (head('thigh_l') + head('thigh_r')) / 2
    knee = (head('calf_l').z + head('calf_r').z) / 2
    P = np.array([tuple(obj.matrix_world @ obj.data.vertices[i].co) for i in rows]).reshape(-1, 3)
    d = P[:, :2] - np.array([hip.x, hip.y])
    facing = d[:, 1] / np.maximum(np.linalg.norm(d, axis=1), 1e-6)
    return facing, smooth((knee - P[:, 2]) / 0.2)


def garment_weights(obj, body, arm=None, skirt_share=1.0, calf_share=0.0):
    for n in BONES:
        obj.vertex_groups.new(name=n)
    dt = obj.modifiers.new('weights', 'DATA_TRANSFER')
    dt.object = body
    dt.use_vert_data = True
    dt.data_types_verts = {'VGROUP_WEIGHTS'}
    dt.vert_mapping = 'POLYINTERP_NEAREST'
    dt.layers_vgroup_select_src = 'ALL'
    dt.layers_vgroup_select_dst = 'NAME'
    apply_modifier(obj, dt)
    W = weight_matrix(obj, BONES)
    bind = np.rint(attribute(obj.data, '_XM_BIND')).astype(int)
    ramp = np.clip(attribute(obj.data, '_XM_RAMP'), 0, 1)
    col = {n: i for i, n in enumerate(BONES)}
    x = np.array([(obj.matrix_world @ v.co).x for v in obj.data.vertices])
    leg = LEG_SHARE * np.clip((np.abs(x) - LEG_SPREAD[0]) / (LEG_SPREAD[1] - LEG_SPREAD[0]), 0, 1) ** 2
    skirt = np.where(x > 0, col['skirt_l'], col['skirt_r'])
    for cls, bone in PANEL.items():
        rows = np.nonzero(bind == cls)[0]
        share = leg[rows] if bone in ('robe_f', 'robe_b') else np.zeros(len(rows))
        W[rows] *= (1 - ramp[rows])[:, None]
        W[rows, col[bone]] += ramp[rows] * (1 - share)
        W[rows, skirt[rows]] += ramp[rows] * share
    rows = np.nonzero(bind == SKIRT_BLEND)[0]
    for side in ('l', 'r'):
        W[rows, col[f'skirt_{side}']] += W[rows, col[f'thigh_{side}']]
        W[rows, col[f'thigh_{side}']] = 0
    mirror = [col.get(n[:-2] + {'_l': '_r', '_r': '_l'}[n[-2:]], i) if n[-2:] in ('_l', '_r') else i for i, n in enumerate(BONES)]
    seam = smooth(1 - np.abs(x[rows]) / SEAM_WIDTH)[:, None] / 2
    W[rows] = W[rows] * (1 - seam) + W[rows][:, mirror] * seam
    left = smooth((x[rows] + BLEND_WIDTH) / (2 * BLEND_WIDTH))
    facing, low = leg_frame(obj, arm, rows) if arm else (np.zeros(len(rows)), np.zeros(len(rows)))
    back = smooth(facing + 0.5)
    calf = calf_share * smooth(facing / 0.8) * low
    follow = (1 - calf) * (skirt_share + (1 - skirt_share) * back * low)
    hang = ramp[rows] * (1 - calf - follow)
    W[rows] *= (1 - ramp[rows])[:, None]
    for side, share in (('l', left), ('r', 1 - left)):
        W[rows, col[f'skirt_{side}']] += ramp[rows] * share * follow
        W[rows, col[f'calf_{side}']] += ramp[rows] * share * calf
    W[rows, col['robe_b']] += hang * back
    W[rows, col['robe_f']] += hang * (1 - back)
    rows = bind == HAIR
    W[rows] = 0
    W[rows, col['Head']] = 1 - ramp[rows]
    W[rows, col['hair']] = ramp[rows]
    W[bind == HEAD] = 0
    W[bind == HEAD, col['Head']] = 1
    rows = bind == RIGID
    if rows.any():
        bone = np.bincount(W[rows].argmax(1), minlength=len(BONES)).argmax()
        W[rows] = 0
        W[rows, bone] = 1
    write_weights(obj, W, BONES)
    return {int(c): int((bind == c).sum()) for c in np.unique(bind)}


def occluder(garments):
    bm = bmesh.new()
    for obj in garments:
        keep = {i for i, m in enumerate(obj.data.materials) if m and m.name.startswith(OCCLUDER_MATERIAL)}
        part = bmesh.new()
        part.from_mesh(obj.data)
        part.transform(obj.matrix_world)
        bmesh.ops.delete(part, geom=[f for f in part.faces if f.material_index not in keep], context='FACES')
        me = bpy.data.meshes.new('occluder')
        part.to_mesh(me)
        part.free()
        bm.from_mesh(me)
        bpy.data.meshes.remove(me)
    tree = BVHTree.FromBMesh(bm)
    bm.free()
    return tree


def cull_hidden(body, tree, reach):
    me = body.data
    hidden = np.zeros(len(me.vertices), bool)
    for v in me.vertices:
        n = v.normal
        hit = tree.ray_cast(v.co - n * 0.002, n, reach)
        hidden[v.index] = hit[0] is not None
    bm = bmesh.new()
    bm.from_mesh(me)
    bm.verts.ensure_lookup_table()
    dead = [f for f in bm.faces if all(hidden[v.index] for v in f.verts)]
    bmesh.ops.delete(bm, geom=dead, context='FACES')
    bmesh.ops.delete(bm, geom=[v for v in bm.verts if not v.link_faces], context='VERTS')
    bm.to_mesh(me)
    bm.free()
    return len(dead)


def weight_group(obj, name, bones):
    group = obj.vertex_groups.new(name=name)
    index = {obj.vertex_groups[b].index for b in bones if b in obj.vertex_groups}
    for v in obj.data.vertices:
        w = max((e.weight for e in v.groups if e.group in index), default=0.0)
        if w > 0:
            group.add([v.index], w, 'REPLACE')
    return group.name


def collapse(obj, ratio, group, invert, strength):
    mod = obj.modifiers.new('decimate', 'DECIMATE')
    mod.ratio = ratio
    mod.use_symmetry = True
    mod.symmetry_axis = 'X'
    mod.use_collapse_triangulate = True
    mod.vertex_group = group
    mod.invert_vertex_group = invert
    mod.vertex_group_factor = strength
    obj.modifiers.move(obj.modifiers.find('decimate'), 0)
    apply_modifier(obj, mod)


def region_tris(obj, group):
    gi = obj.vertex_groups[group].index
    inside = {v.index for v in obj.data.vertices if any(e.group == gi and e.weight > 0.5 for e in v.groups)}
    return sum(len(p.vertices) - 2 for p in obj.data.polygons if all(i in inside for i in p.vertices))


def decimate(obj, target, strength):
    before = tris(obj)
    hands = weight_group(obj, 'hands', HANDS)
    collapse(obj, 1 - region_tris(obj, hands) * (1 - HAND_KEEP) / before, hands, False, strength)
    current = tris(obj)
    if current > target:
        collapse(obj, target / current, weight_group(obj, 'protect', PROTECT), True, strength)
    return before, tris(obj)


def main():
    ap = argparse.ArgumentParser(description='Merge garments onto a rest-pose body, transfer weights, decimate and export.')
    ap.add_argument('rest', help='body GLB in the UAL rest pose (body.py)')
    ap.add_argument('rest_json', help='joints JSON written next to it (body.py)')
    ap.add_argument('out', help='rigged GLB for finish.mjs')
    ap.add_argument('--joints', required=True, help='output joints JSON for finish.mjs')
    ap.add_argument('--outfit', help='unskinned garment GLB in the same space, with _XM_BIND/_XM_RAMP attributes')
    ap.add_argument('--tris', type=int, default=16000, help='triangle budget for the whole character')
    ap.add_argument('--protect', type=float, default=8.0, help='how strongly decimation spares the head')
    ap.add_argument('--reach', type=float, default=0.05, help='body faces this close under the outfit are deleted')
    a = ap.parse_args()

    bpy.ops.wm.read_factory_settings(use_empty=True)
    rest = json.load(open(a.rest_json))
    loaded = load(a.rest)
    arm = next(o for o in loaded if o.type == 'ARMATURE')
    body = next(o for o in loaded if o.type == 'MESH')
    weld(body)
    add_cloth_bones(arm, rest['cloth'])

    report = {'body_in': tris(body)}
    garments = []
    if a.outfit:
        garments = [o for o in load(a.outfit) if o.type == 'MESH']
        report['bind_classes'] = {o.name: garment_weights(o, body) for o in garments}
        report['culled_faces'] = cull_hidden(body, occluder(garments), a.reach)
    garment_tris = sum(tris(o) for o in garments)
    report['garments'] = garment_tris
    report['body_before'], report['body'] = decimate(body, max(a.tris - garment_tris, 4000), a.protect)

    if garments:
        bpy.ops.object.select_all(action='DESELECT')
        for o in (body, *garments):
            o.select_set(True)
        bpy.context.view_layer.objects.active = body
        bpy.ops.object.join()
    W = weight_matrix(body, BONES)
    write_weights(body, W, BONES)
    report['triangles'] = tris(body)

    export_glb([body, arm], a.out)
    with open(a.joints, 'w') as f:
        json.dump({'rest_pose': True, 'height': rest['height'], 'joints': {**rest['joints'], **rest['cloth']}, 'report': report}, f, indent=1)
    print(json.dumps(report))


if __name__ == '__main__':
    main()
