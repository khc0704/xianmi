import argparse
import json
import os
import sys

import bpy
import bmesh
import numpy as np
from mathutils import Vector
from mathutils.bvhtree import BVHTree
from mathutils.kdtree import KDTree

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
sys.path.insert(1, os.path.join(HERE, '..'))

import paint  # noqa: E402
import skin  # noqa: E402
from ual import to_blender, weight_matrix, write_weights  # noqa: E402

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


def hair_normals(me, N, design, ellipsoid, top):
    co = np.zeros((len(me.vertices), 3))
    me.vertices.foreach_get('co', co.ravel())
    hair = vertex_mask(me, polygon_groups(me) == 'toon_hair')
    centre = np.array(ellipsoid['centre'])
    radii = np.array(ellipsoid['radii']) + design['hair_shell']
    E = (co - centre) / radii ** 2
    E /= np.linalg.norm(E, axis=1, keepdims=True)
    z = co[:, 2] - centre[2]
    w = np.clip((z + 0.07) / 0.06, 0, 1) * np.clip((top + 0.012 - co[:, 2]) / 0.012, 0, 1) * design['hair_normal_blend']
    w[~hair] = 0.0
    out = N * (1 - w[:, None]) + E * w[:, None]
    return out / np.linalg.norm(out, axis=1, keepdims=True)


def add_hair_chain(arm, cloth, count):
    bpy.context.view_layer.objects.active = arm
    bpy.ops.object.mode_set(mode='EDIT')
    parent = 'hair'
    names = []
    for k in range(1, count + 1):
        eb = arm.data.edit_bones.new(f'hair_{k}')
        eb.head = to_blender(cloth[f'hair_{k}'])
        eb.tail = eb.head + Vector((0, 0, 0.05))
        eb.parent = arm.data.edit_bones[parent]
        parent = eb.name
        names.append(eb.name)
    bpy.ops.object.mode_set(mode='OBJECT')
    return names


def chain_weights(me, W, bones, spine, knots):
    co = np.zeros((len(me.vertices), 3))
    me.vertices.foreach_get('co', co.ravel())
    P = np.array([to_blender(p)[:] for p in spine])
    seg = np.diff(P, axis=0)
    arc = np.concatenate([[0.0], np.cumsum(np.linalg.norm(seg, axis=1))])
    rows = np.nonzero(W[:, bones.index('hair')] > 0)[0]
    best = np.full(len(rows), np.inf)
    s = np.zeros(len(rows))
    for i in range(len(seg)):
        t = np.clip(((co[rows] - P[i]) @ seg[i]) / (seg[i] @ seg[i]), 0, 1)
        d = np.linalg.norm(co[rows] - (P[i] + t[:, None] * seg[i]), axis=1)
        closer = d < best
        best[closer] = d[closer]
        s[closer] = (arc[i] + t[closer] * (arc[i + 1] - arc[i])) / arc[-1]
    chain = ['hair'] + [f'hair_{k}' for k in range(1, len(knots))]
    share = np.zeros((len(rows), len(chain)))
    for j in range(len(chain)):
        lo = knots[j - 1] if j > 0 else -np.inf
        hi = knots[j + 1] if j + 1 < len(knots) else np.inf
        up = np.clip((s - lo) / (knots[j] - lo), 0, 1) if j > 0 else np.ones(len(rows))
        down = 1 - np.clip((s - knots[j]) / (hi - knots[j]), 0, 1) if j + 1 < len(knots) else np.ones(len(rows))
        share[:, j] = paint.ss(0, 1, np.minimum(up, down))
    share /= share.sum(1, keepdims=True)
    total = W[rows, bones.index('hair')].copy()
    for j, name in enumerate(chain):
        W[rows, bones.index(name)] = total * share[:, j]
    return {'vertices': int(len(rows)), 'tip_share': float(share[:, -1].max())}


def face_loops(me):
    groups = polygon_groups(me)
    uv = me.uv_layers.active.data
    loops = [li for p in me.polygons if groups[p.index] == 'toon_face' for li in p.loop_indices]
    co = np.array([me.vertices[me.loops[li].vertex_index].co[:] for li in loops])
    st = np.array([uv[li].uv[:] for li in loops])
    return co, st


def mirror_axis(me):
    co, st = face_loops(me)
    tree = KDTree(len(co))
    for i, c in enumerate(co):
        tree.insert(c, i)
    tree.balance()
    cx = (co[:, 0].max() + co[:, 0].min()) / 2
    side = np.nonzero(co[:, 0] > cx + 0.002)[0]
    found = [(i, [j for _, j, _ in tree.find_range((2 * cx - co[i, 0], co[i, 1], co[i, 2]), 2e-4)]) for i in side]
    found = [(i, js) for i, js in found if js]
    axis = float(np.median([(st[i, 0] + st[js[0], 0]) / 2 for i, js in found]))
    mismatch = lambda i, j: abs(st[i, 0] + st[j, 0] - 2 * axis) + abs(st[i, 1] - st[j, 1])
    pairs = [(i, min(js, key=lambda j: mismatch(i, j))) for i, js in found]
    mid = np.array([(st[i, 0] + st[j, 0]) / 2 for i, j in pairs])
    dv = np.array([abs(st[i, 1] - st[j, 1]) for i, j in pairs])
    return axis, {'pairs': len(pairs), 'of': int(len(side)), 'axis_u': axis, 'centre_x': float(cx),
                  'u_error_max': float(np.abs(mid - axis).max()), 'v_error_max': float(dv.max())}


def nose_tip(me, eye_z, mouth_z):
    co, _ = face_loops(me)
    ridge = co[(np.abs(co[:, 0] - co[:, 0].mean()) < 0.006) & (co[:, 2] > mouth_z + 0.01) & (co[:, 2] < eye_z - 0.01)]
    return ridge[ridge[:, 1].argmin()]


def nose_shadow(P, tip, nose):
    away = tip[0] - P[..., 0]
    rise = P[..., 2] - tip[2]
    profile = np.clip((rise + nose['below']) / nose['below'], 0, 1) * np.clip((nose['height'] - rise) / nose['height'], 0, 1)
    reach = np.maximum(away, 0) / np.maximum(nose['width'] * profile, 1e-6)
    return np.where((profile > 0) & (away > -0.001), nose['start'] + nose['span'] * reach, 180.0)


def face_sdf(me, design, ellipsoid, head, out_dir):
    spec = design['face_sdf']
    size = spec['size']
    groups = polygon_groups(me)
    co = np.zeros((len(me.vertices), 3))
    me.vertices.foreach_get('co', co.ravel())
    me.calc_loop_triangles()
    uv = me.uv_layers.active.data
    tris = [t for t in me.loop_triangles if groups[t.polygon_index] == 'toon_face']
    tri_uv = np.array([[uv[i].uv[:] for i in t.loops] for t in tris])
    tri_v = np.array([list(t.vertices) for t in tris])
    P, owner = paint.rasterize((size, size), tri_uv, co[tri_v])
    inside = owner >= 0
    N = (P - np.array(ellipsoid['centre'])) / np.array(ellipsoid['radii']) ** 2
    N /= np.maximum(np.linalg.norm(N, axis=-1, keepdims=True), 1e-9)
    left, forward = N[..., 0], -N[..., 1]
    across = np.maximum(np.hypot(left, forward), 1e-6)
    reach = np.degrees(np.arccos(np.clip(spec['terminator'] / across, -1, 1)))
    eye_z = float(np.mean([e[1] for e in head['eyes']]))
    mouth_z = head['mouth'][1]
    tip = nose_tip(me, eye_z, mouth_z)
    bow = spec['bow'] * ((P[..., 2] - (eye_z + mouth_z) / 2) / 0.07) ** 2
    phi = np.minimum(np.degrees(np.arctan2(left, forward)) + reach + bow, nose_shadow(P, tip, spec['nose']))
    t = np.clip(phi / 180.0, 0, 1).astype(np.float32)
    t = np.where(inside, paint.masked_blur(t, inside, size * spec['blur']), 1.0)
    filled, _ = paint.dilate(t[..., None], inside, 6)
    t = np.where(inside, t, filled[..., 0])
    axis, symmetry = mirror_axis(me)
    path = os.path.join(out_dir, 'toon_face_sdf.png')
    paint.save_png(path, np.repeat(t[..., None], 3, axis=2))
    return {'image': path, 'axis_u': axis}, {**symmetry, 'texels': int(inside.sum()), 'nose_tip': tip.tolist()}


def group_tree(me, co, groups, wanted):
    polys = [list(p.vertices) for p, g in zip(me.polygons, groups) if g in wanted]
    return BVHTree.FromPolygons([Vector(c) for c in co], polys)


def cone(axis, spread, n=8):
    axis = np.asarray(axis, float) / np.linalg.norm(axis)
    helper = np.array([1.0, 0.0, 0.0])
    a = np.cross(axis, helper)
    a /= np.linalg.norm(a)
    b = np.cross(axis, a)
    dirs = [axis]
    for k in range(n):
        t = 2 * np.pi * k / n
        d = axis + np.tan(spread) * (np.cos(t) * a + np.sin(t) * b)
        dirs.append(d / np.linalg.norm(d))
    return dirs


def occlusion(P, Nrm, mask, tree, light, reach, spread):
    out = np.zeros(mask.shape, np.float32)
    dirs = cone(light, spread)
    for y, x in zip(*np.nonzero(mask)):
        o = Vector(P[y, x] + Nrm[y, x] * 0.002)
        hit = 0.0
        for d in dirs:
            loc, _, _, dist = tree.ray_cast(o, Vector(d), reach)
            if loc is not None:
                hit += 1.0 - 0.5 * (dist / reach)
        out[y, x] = hit / len(dirs)
    return out


def contact_shadow(me, co, N, groups, group, casters, design, select, light, reach, spread, strength):
    mat = next(m for m in me.materials if group_of(m.name) == group)
    img = next(n.image for n in mat.node_tree.nodes if n.type == 'TEX_IMAGE')
    rgba = paint.pixels(img)
    h, w = rgba.shape[:2]
    me.calc_loop_triangles()
    uv = me.uv_layers.active.data
    tris = [t for t in me.loop_triangles if groups[t.polygon_index] == group]
    tri_uv = np.array([[uv[i].uv[:] for i in t.loops] for t in tris])
    tri_v = np.array([list(t.vertices) for t in tris])
    P, owner = paint.rasterize((w, h), tri_uv, co[tri_v])
    Nrm, _ = paint.rasterize((w, h), tri_uv, N[tri_v])
    Nrm /= np.maximum(np.linalg.norm(Nrm, axis=-1, keepdims=True), 1e-6)
    weight = select(P) * (owner >= 0)
    occ = occlusion(P, Nrm, weight > 0, group_tree(me, co, groups, casters), light, reach, spread)
    occ = paint.soft_blur(occ, w * design['contact_shadow']['feather']) * weight
    shade = paint.srgb_to_linear(paint.hex_srgb(design['colors'][f'{group[5:]}_shade']))
    tint = paint.mix(shade, paint.luminance(shade), design['contact_shadow']['desaturate'])
    k = (paint.ss(0.0, 0.8, occ) * strength)[..., None]
    lin = paint.srgb_to_linear(rgba[..., :3])
    rgba[..., :3] = paint.linear_to_srgb(lin * (1 - k + tint * k))
    name = img.name
    img.name = name + '_source'
    painted = paint.to_image(name, rgba)
    for m in me.materials:
        for n in m.node_tree.nodes:
            if n.type == 'TEX_IMAGE' and n.image == img:
                n.image = painted
    return {'texels': int((weight > 0).sum()), 'shadowed': int((k[..., 0] > 0.05).sum())}


def paint_contact_shadows(me, N, design, head):
    co = np.zeros((len(me.vertices), 3))
    me.vertices.foreach_get('co', co.ravel())
    groups = polygon_groups(me)
    eye_z = float(np.mean([e[1] for e in head['eyes']]))
    chin = head['chin']
    forehead = contact_shadow(me, co, N, groups, 'toon_face', ('toon_hair',), design,
                              lambda P: paint.ss(eye_z - 0.035, eye_z - 0.02, P[..., 2]), (0.0, -1.0, 1.1), 0.045, np.radians(8), 0.75)
    neck = contact_shadow(me, co, N, groups, 'toon_skin', ('toon_face', 'toon_hair'), design,
                          lambda P: paint.ss(chin - 0.085, chin - 0.03, P[..., 2]) * paint.ss(chin + 0.03, chin + 0.01, P[..., 2]) * paint.ss(0.075, 0.045, np.abs(P[..., 0])),
                          (0.0, -0.6, 1.0), 0.08, np.radians(12), 0.5)
    return {'forehead': forehead, 'neck': neck}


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
    anchors = json.load(open(a.anchors))
    spine = anchors.pop('hair_spine')
    rest['cloth'].update(anchors)
    loaded = skin.load(a.rest)
    arm = next(o for o in loaded if o.type == 'ARMATURE')
    body = next(o for o in loaded if o.type == 'MESH')
    skin.weld(body)
    skin.add_cloth_bones(arm, rest['cloth'])
    chain = add_hair_chain(arm, rest['cloth'], len(design['hair_chain']))

    report = {'body_in': skin.tris(body)}
    garments = [o for o in skin.load(a.outfit) if o.type == 'MESH']
    report['bind_classes'] = {o.name: skin.garment_weights(o, body, arm, design['robe']['skirt_share'], design['robe']['calf_share']) for o in garments}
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
    bones = skin.BONES + chain
    W = weight_matrix(body, bones)
    report['hair_chain'] = chain_weights(me, W, bones, spine, [0.0] + design['hair_chain'])
    write_weights(body, W, bones)

    N = vertex_normals(me)
    report['contact_shadows'] = paint_contact_shadows(me, N, design, rest['head'])
    shaded, report['face_ellipsoid'] = face_normals(me, N, design, rest['head'])
    shaded = hair_normals(me, shaded, design, report['face_ellipsoid'], rest['head']['top'])
    face_sdf_info, report['face_sdf'] = face_sdf(me, design, report['face_ellipsoid'], rest['head'], os.path.dirname(os.path.abspath(a.out)))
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
        json.dump({'rest_pose': True, 'height': rest['height'], 'joints': {**rest['joints'], **rest['cloth']}, 'face_sdf': face_sdf_info, 'report': report}, f, indent=1)
    print(json.dumps({k: v for k, v in report.items() if k != 'bind_classes'}))


if __name__ == '__main__':
    main()
