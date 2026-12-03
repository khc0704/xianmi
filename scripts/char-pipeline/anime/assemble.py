import argparse
import json
import os
import sys

import bpy
import bmesh
import numpy as np

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
sys.path.insert(1, os.path.join(HERE, '..'))

import skin  # noqa: E402
from ual import weight_matrix, write_weights  # noqa: E402

OCCLUDERS = ('toon_cloth', 'toon_leather')
OUTLINE_WIDTH = {'toon_skin': 1.0, 'toon_face': 0.8, 'toon_eye': 0.0, 'toon_brow': 0.0, 'toon_hair': 0.9,
                 'toon_cloth': 1.0, 'toon_leather': 1.0, 'toon_metal': 0.7, 'toon_jade': 0.6}
FACE_GROUPS = ('toon_face', 'toon_eye', 'toon_brow')
HEAD_KEEP = 0.3


def group_of(name):
    return next(g for g in OUTLINE_WIDTH if name.startswith(g))


def polygon_groups(me):
    names = [group_of(m.name) for m in me.materials]
    index = np.zeros(len(me.polygons), int)
    me.polygons.foreach_get('material_index', index)
    return np.array(names)[index]


def vertex_mask(me, poly_mask):
    out = np.zeros(len(me.vertices), bool)
    for p in np.nonzero(poly_mask)[0]:
        out[list(me.polygons[p].vertices)] = True
    return out


def bone_weight(obj, bone):
    gi = obj.vertex_groups[bone].index
    return np.array([next((e.weight for e in v.groups if e.group == gi), 0.0) for v in obj.data.vertices])


def cull_hidden(body, tree, reach):
    me = body.data
    keep = (bone_weight(body, 'Head') > HEAD_KEEP) | vertex_mask(me, np.isin(polygon_groups(me), FACE_GROUPS))
    hidden = np.zeros(len(me.vertices), bool)
    for v in me.vertices:
        if not keep[v.index]:
            hit = tree.ray_cast(v.co - v.normal * 0.002, v.normal, reach)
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


def vertex_normals(me):
    N = np.zeros((len(me.vertices), 3))
    me.vertex_normals.foreach_get('vector', N.ravel())
    return N


def welded_normals(me, N, tol=1e-4):
    co = np.zeros((len(me.vertices), 3))
    me.vertices.foreach_get('co', co.ravel())
    _, inverse = np.unique(np.round(co / tol).astype(np.int64), axis=0, return_inverse=True)
    acc = np.zeros((inverse.max() + 1, 3))
    np.add.at(acc, inverse.ravel(), N)
    out = acc[inverse.ravel()]
    return out / np.maximum(np.linalg.norm(out, axis=1, keepdims=True), 1e-9)


def head_ellipsoid(me, face_verts, eyes):
    co = np.zeros((len(me.vertices), 3))
    me.vertices.foreach_get('co', co.ravel())
    eye_z = float(np.mean([e[2] for e in eyes]))
    head = co[face_verts]
    flesh = vertex_mask(me, np.isin(polygon_groups(me), ('toon_skin', 'toon_face')))
    slab = co[flesh & (np.abs(co[:, 2] - (eye_z + 0.03)) < 0.01) & (np.abs(co[:, 0]) < 0.15)]
    top = head[:, 2].max()
    centre = np.array([0.0, (slab[:, 1].min() + slab[:, 1].max()) / 2, eye_z + 0.01])
    radii = np.array([np.abs(slab[:, 0]).max(), (slab[:, 1].max() - slab[:, 1].min()) / 2, top - centre[2]])
    return centre, radii


def face_normals(me, N, design, head):
    groups = polygon_groups(me)
    face = vertex_mask(me, np.isin(groups, FACE_GROUPS))
    eyes = [np.array([e[0], -e[2], e[1]]) for e in head['eyes']]
    centre, radii = head_ellipsoid(me, face, eyes)
    co = np.zeros((len(me.vertices), 3))
    me.vertices.foreach_get('co', co.ravel())
    E = (co - centre) / radii ** 2
    E /= np.linalg.norm(E, axis=1, keepdims=True)
    chin = head['chin']
    w = np.clip((co[:, 2] - (chin - 0.02)) / 0.035, 0, 1) * design.get('face_normal_blend', 1.0)
    w[~face] = 0.0
    out = N * (1 - w[:, None]) + E * w[:, None]
    return out / np.linalg.norm(out, axis=1, keepdims=True), {'centre': centre.tolist(), 'radii': radii.tolist()}


def outline_width(me, head):
    groups = polygon_groups(me)
    width = np.ones(len(me.vertices))
    order = sorted(OUTLINE_WIDTH, key=lambda g: -OUTLINE_WIDTH[g])
    for g in order:
        width[vertex_mask(me, groups == g)] = OUTLINE_WIDTH[g]
    co = np.zeros((len(me.vertices), 3))
    me.vertices.foreach_get('co', co.ravel())
    for e in head['eyes']:
        eb = np.array([e[0], -e[2], e[1]])
        d = np.linalg.norm((co - eb) * [1.0, 1.0, 1.4], axis=1)
        width = np.minimum(width, np.clip((d - 0.022) / 0.02, 0, 1) * width.max())
    mouth = np.array([head['mouth'][0], -head['mouth'][2], head['mouth'][1]])
    width = np.minimum(width, np.clip((np.linalg.norm(co - mouth, axis=1) - 0.012) / 0.015, 0, 1))
    return width


def write_attributes(obj, outline, width):
    me = obj.data
    gl = np.stack([outline[:, 0], outline[:, 2], -outline[:, 1]], 1).astype(np.float32)
    me.attributes.new('_XM_OUTLINE', 'FLOAT_VECTOR', 'POINT').data.foreach_set('vector', gl.ravel())
    col = me.color_attributes.new('Color', 'FLOAT_COLOR', 'POINT')
    rgba = np.ones((len(me.vertices), 4), np.float32)
    rgba[:, 0] = width
    col.data.foreach_set('color', rgba.ravel())
    me.color_attributes.active_color = col


def main():
    ap = argparse.ArgumentParser(description='Skin the dressed anime lead to the UAL skeleton and add the toon attributes.')
    ap.add_argument('rest', help='anime rest GLB (anime/body.py)')
    ap.add_argument('rest_json', help='anime rest JSON (anime/body.py)')
    ap.add_argument('outfit', help='outfit GLB (anime/dress.py)')
    ap.add_argument('anchors', help='cloth anchors JSON (anime/dress.py)')
    ap.add_argument('design', help='design JSON (lead-anime.json)')
    ap.add_argument('out', help='rigged GLB for finish.mjs')
    ap.add_argument('--joints', required=True, help='output joints JSON for finish.mjs')
    ap.add_argument('--tris', type=int, default=25000)
    ap.add_argument('--reach', type=float, default=0.05)
    a = ap.parse_args()

    bpy.ops.wm.read_factory_settings(use_empty=True)
    rest = json.load(open(a.rest_json))
    design = json.load(open(a.design))
    rest['cloth'].update(json.load(open(a.anchors)))
    loaded = skin.load(a.rest)
    arm = next(o for o in loaded if o.type == 'ARMATURE')
    body = next(o for o in loaded if o.type == 'MESH')
    skin.weld(body)
    skin.add_cloth_bones(arm, rest['cloth'])

    report = {'body_in': skin.tris(body)}
    garments = [o for o in skin.load(a.outfit) if o.type == 'MESH']
    report['bind_classes'] = {o.name: skin.garment_weights(o, body) for o in garments}
    skin.OCCLUDER_MATERIAL = OCCLUDERS
    report['culled_faces'] = cull_hidden(body, skin.occluder(garments), a.reach)
    garment_tris = sum(skin.tris(o) for o in garments)
    report['garments'] = garment_tris
    if skin.tris(body) + garment_tris > a.tris:
        report['body_before'], report['body'] = skin.decimate(body, a.tris - garment_tris, 8.0)
    else:
        report['body'] = skin.tris(body)

    bpy.ops.object.select_all(action='DESELECT')
    for o in (body, *garments):
        o.select_set(True)
    bpy.context.view_layer.objects.active = body
    bpy.ops.object.join()
    me = body.data
    W = weight_matrix(body, skin.BONES)
    write_weights(body, W, skin.BONES)

    N = vertex_normals(me)
    shaded, report['face_ellipsoid'] = face_normals(me, N, design, rest['head'])
    write_attributes(body, welded_normals(me, N), outline_width(me, rest['head']))
    me.normals_split_custom_set_from_vertices([tuple(n) for n in shaded])
    shades = {'toon_skin': design['colors']['skin_shade'], 'toon_face': design['colors']['face_shade'], **design['shade']}
    for m in me.materials:
        g = group_of(m.name)
        if g in shades:
            m['shade'] = shades[g]
    for name in ('_XM_BIND', '_XM_RAMP'):
        if name in me.attributes:
            me.attributes.remove(me.attributes[name])
    report['materials'] = [m.name for m in me.materials]
    report['triangles'] = skin.tris(body)

    bpy.ops.object.select_all(action='DESELECT')
    for o in (body, arm):
        o.select_set(True)
    bpy.ops.export_scene.gltf(filepath=a.out, export_format='GLB', use_selection=True, export_skins=True, export_animations=False,
                              export_yup=True, export_attributes=True, export_extras=True, export_vertex_color='ACTIVE',
                              export_all_vertex_colors=False)
    with open(a.joints, 'w') as f:
        json.dump({'rest_pose': True, 'height': rest['height'], 'joints': {**rest['joints'], **rest['cloth']}, 'report': report}, f, indent=1)
    print(json.dumps({k: v for k, v in report.items() if k != 'bind_classes'}))


if __name__ == '__main__':
    main()
