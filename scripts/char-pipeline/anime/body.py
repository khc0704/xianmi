import argparse
import json
import math
import os
import struct
import sys

import bpy
import bmesh
import numpy as np
from mathutils import Matrix, Vector
from mathutils.bvhtree import BVHTree

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
sys.path.insert(0, os.path.dirname(HERE))
import paint  # noqa: E402
from ual import UAL_DEFORM, export_glb, posed_joints, repose, to_gltf, write_weights  # noqa: E402

CENTER = {'Hips': 'pelvis', 'Spine': 'spine_01', 'Chest': 'spine_02', 'UpperChest': 'spine_03', 'Neck': 'neck_01', 'Head': 'Head'}
LIMB = {'Shoulder': 'clavicle', 'UpperArm': 'upperarm', 'LowerArm': 'lowerarm', 'Hand': 'hand',
        'UpperLeg': 'thigh', 'LowerLeg': 'calf', 'Foot': 'foot', 'ToeBase': 'ball'}
VROID = {f'J_Bip_C_{k}': v for k, v in CENTER.items()}
VROID.update({f'J_Bip_{s}_{k}': f'{v}_{s.lower()}' for s in 'LR' for k, v in LIMB.items()})
TIPS = {'hand_l': 'J_Bip_L_Middle1', 'hand_r': 'J_Bip_R_Middle1', 'ball_l': 'J_Bip_L_ToeBase_end', 'ball_r': 'J_Bip_R_ToeBase_end'}
FORWARD = Vector((0, 1, 0))
TURN = Matrix.Rotation(math.pi, 4, 'Z')
EYE_REACH = (0.002, 0.04)


def gl(p):
    return [float(x) for x in to_gltf(p)]


def vrm_document(path):
    with open(path, 'rb') as f:
        magic, _, _ = struct.unpack('<4sII', f.read(12))
        size, kind = struct.unpack('<I4s', f.read(8))
        if magic != b'glTF' or kind != b'JSON':
            raise SystemExit(f'{path}: not a VRM/GLB file')
        return json.loads(f.read(size))


def require_cc0(path):
    meta = vrm_document(path).get('extensions', {}).get('VRM', {}).get('meta', {})
    if meta.get('licenseName') != 'CC0':
        raise SystemExit(f'{path}: VRM meta licenseName is {meta.get("licenseName")!r}, only CC0 is allowed (D-026)')
    return {k: meta.get(k) for k in ('title', 'author', 'licenseName', 'commercialUssageName', 'otherLicenseUrl')}



def image_of(mat):
    for n in mat.node_tree.nodes:
        if n.type == 'TEX_IMAGE' and n.image is not None:
            return n.image
    raise RuntimeError(f'{mat.name}: no base colour image')


def triangles(obj, keys):
    me = obj.data
    me.calc_loop_triangles()
    uv = me.uv_layers.active.data
    names = [m.name for m in me.materials]
    P, UV = [], []
    for t in me.loop_triangles:
        if any(k in names[t.material_index] for k in keys):
            P.append([me.vertices[i].co[:] for i in t.vertices])
            UV.append([uv[li].uv[:] for li in t.loops])
    return np.array(P, np.float32).reshape(-1, 3, 3), np.array(UV, np.float32).reshape(-1, 3, 2)


def material_named(obj, key):
    return next(m for m in obj.data.materials if key in m.name)


def apply_expression(obj, weights):
    me = obj.data
    if not weights or me.shape_keys is None:
        obj.shape_key_clear()
        return
    keys = me.shape_keys.key_blocks
    n = len(me.vertices)
    basis = np.empty(n * 3, np.float32)
    keys[0].data.foreach_get('co', basis)
    co = basis.copy()
    for index, w in weights.items():
        k = np.empty(n * 3, np.float32)
        keys[int(index) + 1].data.foreach_get('co', k)
        co += w * (k - basis)
    obj.shape_key_clear()
    me.vertices.foreach_set('co', co)
    me.update()


def recolor_iris(rgba, stops):
    a = rgba[..., 3]
    lum = paint.luminance(rgba[..., :3])
    sel = a > 0.5
    lo, hi = np.percentile(lum[sel], 2), np.percentile(lum[sel], 98)
    out = rgba.copy()
    out[..., :3] = paint.gradient_map((lum - lo) / (hi - lo), stops)
    return out


def layer_lookup(P, mask, tris, uvs, image):
    bvh = BVHTree.FromPolygons([tuple(v) for t in tris for v in t], [(3 * i, 3 * i + 1, 3 * i + 2) for i in range(len(tris))])
    out = np.zeros(P.shape[:2] + (4,), np.float32)
    ys, xs = np.nonzero(mask)
    for y, x in zip(ys, xs):
        o = Vector(P[y, x]) - FORWARD * EYE_REACH[0]
        loc, _, idx, _ = bvh.ray_cast(o, FORWARD, EYE_REACH[1])
        if loc is None:
            continue
        a, b, c = (Vector(v) for v in tris[idx])
        v0, v1, v2 = b - a, c - a, loc - a
        d00, d01, d11, d20, d21 = v0.dot(v0), v0.dot(v1), v1.dot(v1), v2.dot(v0), v2.dot(v1)
        den = d00 * d11 - d01 * d01
        if abs(den) < 1e-14:
            continue
        w1 = (d11 * d20 - d01 * d21) / den
        w2 = (d00 * d21 - d01 * d20) / den
        uv = uvs[idx, 0] * (1 - w1 - w2) + uvs[idx, 1] * w1 + uvs[idx, 2] * w2
        out[y, x] = paint.sample(image, uv[None])[0]
    return out


def composite_eyes(face, design):
    white_mat = material_named(face, design['face_materials']['toon_eye'][0])
    white = paint.pixels(image_of(white_mat))
    h, w = white.shape[:2]
    tri_p, tri_uv = triangles(face, design['face_materials']['toon_eye'])
    P, owner = paint.rasterize((w, h), tri_uv, tri_p)
    mask = owner >= 0
    out = white.copy()
    for key in design['eye_layers']:
        layer = paint.pixels(image_of(material_named(face, key)))
        if 'Iris' in key:
            layer = recolor_iris(layer, design['colors']['iris'])
        lt, luv = triangles(face, [key])
        top = layer_lookup(P, mask, lt, luv, layer)
        a = top[..., 3:4]
        out[..., :3] = out[..., :3] * (1 - a) + top[..., :3] * a
    out[..., 3] = 1.0
    return out, mask


def crop_rect(uv, size, margin=6):
    w, h = size
    lo = np.floor(uv.reshape(-1, 2).min(0) * [w, h]).astype(int) - margin
    hi = np.ceil(uv.reshape(-1, 2).max(0) * [w, h]).astype(int) + margin
    lo = np.maximum(lo, 0)
    hi = np.minimum(hi, [w, h])
    return lo, hi


def tinted(rgba, colour):
    out = rgba.copy()
    out[..., :3] = rgba[..., :3] * paint.hex_srgb(colour)
    return out


def has_content(img, uv, threshold=0.05):
    h, w = img.shape[:2]
    out = np.zeros(len(uv), bool)
    for i, t in enumerate(uv * [w, h]):
        lo = np.clip(np.floor(t.min(0)).astype(int), 0, [w - 1, h - 1])
        hi = np.clip(np.ceil(t.max(0)).astype(int) + 1, 1, [w, h])
        out[i] = img[lo[1]:hi[1], lo[0]:hi[0], 3].max(initial=0) > threshold
    return out


def feature_crops(face, design, eye_rgba, eye_scale=0.5, line_scale=0.75):
    sources = []
    eye_key = design['face_materials']['toon_eye'][0]
    _, uv = triangles(face, [eye_key])
    sources.append((eye_key, eye_rgba, uv, eye_scale))
    colours = {'FaceBrow': design['colors']['brow'], 'FaceEyelash': design['colors']['lash'], 'FaceEyeline': design['colors']['lash']}
    for key in design['face_materials']['toon_brow']:
        img = paint.pixels(image_of(material_named(face, key)))
        colour = next(c for k, c in colours.items() if k in key)
        _, uv = triangles(face, [key])
        sources.append((key, tinted(img, colour), uv, line_scale))
    crops = []
    for key, img, uv, scale in sources:
        right = uv[:, :, 0].mean(1) >= 0.5
        keep = has_content(img, uv)
        for side in (0, 1):
            lo, hi = crop_rect(uv[(right == side) & keep], (img.shape[1], img.shape[0]))
            crops.append(((key, side), img[lo[1]:hi[1], lo[0]:hi[0]], lo, img.shape[1::-1], scale))
    return crops


def head_atlas(face_key, face_rgba, crops, size=1024, gap=4):
    scaled = []
    for key, img, lo, src, scale in crops:
        dims = (max(1, round(img.shape[1] * scale)), max(1, round(img.shape[0] * scale)))
        scaled.append((key, paint.resize(img, dims), lo, src, img.shape[1::-1]))
    scaled.append((None, np.zeros((4, 4, 4), np.float32), None, None, None))
    places, strip = paint.skyline_pack([(c[1].shape[1], c[1].shape[0]) for c in scaled], size, gap)
    top = strip + gap
    atlas = np.zeros((size, size, 4), np.float32)
    blank = np.array(places[-1], np.float32) + 2
    transforms = {}
    for (key, img, lo, src, dims), (x, y) in zip(scaled, places):
        atlas[y:y + img.shape[0], x:x + img.shape[1]] = img
        if key is not None:
            k = np.array([img.shape[1] / dims[0], img.shape[0] / dims[1]], np.float32)
            transforms[key] = (np.array(src, np.float32), lo.astype(np.float32), (lo + dims).astype(np.float32), k, np.array([x, y], np.float32))
    feat = atlas[:top].copy()
    rgb, _ = paint.dilate(feat[..., :3], feat[..., 3] > 0.004, 4)
    atlas[:top, :, :3] = rgb
    atlas[top:] = paint.resize(face_rgba, (size, size - top))
    atlas[top:, :, 3] = 1.0
    src = np.array(face_rgba.shape[1::-1], np.float32)
    transforms[(face_key, None)] = (src, np.zeros(2, np.float32), src, np.array([size, size - top], np.float32) / src, np.array([0, top], np.float32))
    return atlas, {k: v + (np.array([size, size], np.float32), blank) for k, v in transforms.items()}


def remap_uvs(obj, transforms):
    me = obj.data
    uv = me.uv_layers.active.data
    names = [m.name for m in me.materials]
    for p in me.polygons:
        key = next((k for k, _ in transforms if k in names[p.material_index]), None)
        if key is None:
            continue
        side = int(np.mean([uv[li].uv[0] for li in p.loop_indices]) >= 0.5)
        src, lo, hi, k, at, size, blank = transforms.get((key, None)) or transforms[(key, side)]
        px = np.array([uv[li].uv[:] for li in p.loop_indices], np.float32) * src
        inside = (px >= lo - 0.5).all() and (px <= hi + 0.5).all()
        for li, q in zip(p.loop_indices, px):
            uv[li].uv = tuple(((q - lo) * k + at if inside else blank) / size)


def landmarks(face, design):
    me = face.data
    names = [m.name for m in me.materials]
    co = np.array([v.co[:] for v in me.vertices], np.float32)
    of = {}
    for p in me.polygons:
        for v in p.vertices:
            of.setdefault(names[p.material_index], set()).add(v)
    eye = co[sorted(of[next(n for n in names if design['face_materials']['toon_eye'][0] in n)])]
    mouth = co[sorted(of[next(n for n in names if 'FaceMouth' in n)])]
    front = mouth[mouth[:, 1] > mouth[:, 1].max() - 0.004]
    eyes = [eye[eye[:, 0] * s > 0] for s in (1, -1)]
    return {
        'mouth': np.array([0.0, front[:, 1].max(), front[:, 2].mean()], np.float32),
        'eyes': [np.array([(e[:, 0].min() + e[:, 0].max()) / 2, e[:, 1].max(), (e[:, 2].min() + e[:, 2].max()) / 2], np.float32) for e in eyes],
    }


def face_texture(face, design, marks):
    mat = material_named(face, design['face_materials']['toon_face'][0])
    img = paint.pixels(image_of(mat))
    h, w = img.shape[:2]
    tri_p, tri_uv = triangles(face, design['face_materials']['toon_face'])
    P, owner = paint.rasterize((w, h), tri_uv, tri_p)
    inside = owner >= 0
    rgb = img[..., :3].copy()
    lum, sat = paint.luminance(rgb), paint.saturation(rgb)
    m = marks['mouth']
    d_mouth = np.linalg.norm(P - m, axis=-1)
    spot = inside & (d_mouth < 0.034) & (P[..., 2] < m[2]) & (lum > 0.9) & (sat < 0.14)
    for _ in range(2):
        spot = spot | (np.roll(spot, 1, 0) | np.roll(spot, -1, 0) | np.roll(spot, 1, 1) | np.roll(spot, -1, 1)) & inside & (d_mouth < 0.036)
    filled, _ = paint.dilate(rgb, ~spot, 12)
    rgb[spot] = paint.blur(filled, 3)[spot]
    line = inside & (d_mouth < 0.036) & (np.abs(P[..., 2] - m[2]) < 0.014) & (sat > 0.3) & (lum < 0.8)
    strength = paint.ss(0.3, 0.55, sat) * line
    rgb = paint.mix(rgb, paint.hex_srgb(design['colors']['mouth']), strength * 0.85)
    skin = np.median(rgb[inside & (sat < 0.3) & (lum > 0.7)], axis=0)
    for e in marks['eyes']:
        d = np.linalg.norm((P - e) * [1.0, 1.0, 1.3], axis=-1)
        near = inside & paint.ss(0.034, 0.02, d).astype(bool)
        red = np.clip(rgb[..., 0] - rgb[..., 1] - (skin[0] - skin[1]), 0, None)
        calm = paint.ss(0.034, 0.018, d) * paint.ss(0.02, 0.12, red) * 0.55
        rgb[near] = paint.mix(rgb[near], skin, calm[near])
    img[..., :3] = flatten_skin(rgb, inside, design['skin_flat'])
    img[..., 3] = 1.0
    return img


def flatten_skin(rgb, region, flat, tolerance=1.0):
    lum, sat = paint.luminance(rgb), paint.saturation(rgb)
    base = np.median(rgb[region], axis=0)
    dl, ds = flat['lum'] * tolerance, flat['sat'] * tolerance
    weight = region * paint.ss(dl, dl * 0.6, np.abs(lum - paint.luminance(base))) * paint.ss(ds, ds * 0.6, np.abs(sat - paint.saturation(base)))
    soft = paint.masked_blur(rgb, weight, rgb.shape[1] * flat['radius'])
    even = base + (soft - base) * flat['keep']
    return paint.mix(rgb, even, weight)


def downscale(img, size):
    f = img.shape[0] // size
    return img.reshape(size, f, img.shape[1] // f, f, -1).mean((1, 3)) if f > 1 else img


def pose_proportions(arm, p):
    bones, pose = arm.data.bones, arm.pose.bones
    for s in 'LR':
        for child in ('LowerLeg', 'Foot', 'UpperArm', 'Shoulder'):
            bones[f'J_Bip_{s}_{child}'].inherit_scale = 'NONE'
        pose[f'J_Bip_{s}_UpperLeg'].scale = (1, p['leg'], 1)
        pose[f'J_Bip_{s}_LowerLeg'].scale = (1, p['leg'], 1)
        pose[f'J_Bip_{s}_Shoulder'].scale = (1, p['shoulder'], 1)
    for s in 'LR':
        pose[f'J_Bip_{s}_Hand'].scale = (p.get('hand', 1.0),) * 3
    bones['J_Bip_C_Neck'].inherit_scale = 'NONE'
    pose['J_Bip_C_UpperChest'].scale = (p['chest'], 1, 1)
    pose['J_Bip_C_Head'].scale = (p['head'],) * 3
    bpy.context.view_layer.update()


def relax_fingers(arm, spec):
    bones, pose = arm.data.bones, arm.pose.bones
    palm = Vector((0, 0, -1))
    for s in 'LR':
        mid = (bones[f'J_Bip_{s}_Middle1'].tail_local - bones[f'J_Bip_{s}_Middle1'].head_local).normalized()
        for finger, factor in spec['fingers'].items():
            for k, curl in enumerate(spec['curl'], 1):
                bone = bones[f'J_Bip_{s}_{finger}{k}']
                d = (bone.tail_local - bone.head_local).normalized()
                turn = Matrix.Identity(3)
                if k == 1 and finger not in ('Middle', 'Thumb'):
                    turn = Matrix.Rotation(d.angle(mid) * spec['spread'], 3, d.cross(mid).normalized())
                bend = Matrix.Rotation(math.radians(curl * factor), 3, (turn @ d).cross(palm).normalized())
                M = bone.matrix_local.to_3x3()
                pb = pose[bone.name]
                pb.rotation_mode = 'QUATERNION'
                pb.rotation_quaternion = (M.inverted() @ bend @ turn @ M).to_quaternion()
    bpy.context.view_layer.update()


def bake(obj):
    dg = bpy.context.evaluated_depsgraph_get()
    baked = bpy.data.meshes.new_from_object(obj.evaluated_get(dg), preserve_all_data_layers=True, depsgraph=dg)
    baked.transform(obj.matrix_world)
    old = obj.data
    obj.modifiers.clear()
    obj.parent = None
    obj.matrix_world = Matrix.Identity(4)
    obj.data = baked
    bpy.data.meshes.remove(old)


def keep_faces(obj, keep):
    bm = bmesh.new()
    bm.from_mesh(obj.data)
    names = [m.name for m in obj.data.materials]
    dead = [f for f in bm.faces if not any(k in names[f.material_index] for k in keep)]
    bmesh.ops.delete(bm, geom=dead, context='FACES')
    bmesh.ops.delete(bm, geom=[v for v in bm.verts if not v.link_faces], context='VERTS')
    bm.to_mesh(obj.data)
    bm.free()


def ual_bone(name, parents):
    while name is not None:
        if name in VROID:
            return VROID[name]
        name = parents.get(name)
    return 'pelvis'


def remap_weights(obj, parents):
    names = list(UAL_DEFORM)
    groups = {vg.index: names.index(ual_bone(vg.name, parents)) for vg in obj.vertex_groups}
    W = np.zeros((len(obj.data.vertices), len(names)))
    for v in obj.data.vertices:
        for g in v.groups:
            W[v.index, groups[g.group]] += g.weight
    write_weights(obj, W, names)


def head_frame(face_co, eyes):
    skull = face_co[face_co[:, 2] > eyes[0][2] - 0.01]
    lo, hi = skull.min(0), skull.max(0)
    top = face_co[:, 2].max()
    chin = face_co[:, 2].min()
    centre = np.array([0.0, (lo[1] + hi[1]) / 2, (top + chin) / 2 + 0.012])
    radii = np.array([(hi[0] - lo[0]) / 2 * 0.98, (hi[1] - lo[1]) / 2 * 1.02, (top - chin) / 2 * 1.04])
    return centre, radii, top, chin


def cloth_anchors(verts, J, head):
    pelvis, spine = np.array(J['pelvis']), np.array(J['spine_01'])
    waist = pelvis[1] + 0.6 * (spine[1] - pelvis[1])
    slab = verts[(np.abs(verts[:, 1] - waist) < 0.02) & (np.abs(verts[:, 0]) < 0.04)]
    c, r = np.array(head['centre']), np.array(head['radii'])
    return {
        'robe_f': [0.0, waist, float(slab[:, 2].max())],
        'robe_b': [0.0, waist, float(slab[:, 2].min())],
        'skirt_l': list(J['thigh_l']),
        'skirt_r': list(J['thigh_r']),
        'hair': [0.0, float(c[1] + 0.55 * r[1]), float(c[2] - 0.8 * r[2])],
    }


def main():
    ap = argparse.ArgumentParser(description='Turn a CC0 VRoid sample into the anime lead body in the UAL rest pose.')
    ap.add_argument('vrm', help='VRoid sample (VRM 0.x)')
    ap.add_argument('design', help='design JSON (lead-anime.json)')
    ap.add_argument('skeleton', help='UAL skeleton JSON (skeleton.mjs)')
    ap.add_argument('out', help='output GLB: body + face, skinned, UAL rest pose')
    ap.add_argument('--joints', required=True, help='output JSON: joints, cloth anchors, head frame (glTF axes)')
    ap.add_argument('--textures', help='also write the processed textures as PNG into this directory')
    a = ap.parse_args()

    licence = require_cc0(a.vrm)
    design = json.load(open(a.design))
    ual = json.load(open(a.skeleton))['joints']
    bpy.ops.wm.read_factory_settings(use_empty=True)
    bpy.ops.import_scene.gltf(filepath=a.vrm, bone_heuristic='TEMPERANCE')
    arm = next(o for o in bpy.data.objects if o.type == 'ARMATURE')
    for o in [o for o in bpy.data.objects if o.type == 'MESH' and not o.data.materials]:
        bpy.data.objects.remove(o)
    body, face = bpy.data.objects['Body'], bpy.data.objects['Face']
    apply_expression(face, design.get('expression'))

    marks = landmarks(face, design)
    eye_rgba, eye_mask = composite_eyes(face, design)
    face_rgba = face_texture(face, design, marks)
    face_key = design['face_materials']['toon_face'][0]
    head_rgba, transforms = head_atlas(face_key, face_rgba, feature_crops(face, design, eye_rgba))
    skin_rgba = downscale(paint.pixels(image_of(material_named(body, design['body_materials']['toon_skin'][0]))), design['skin_texture'])
    skin_rgba[..., :3] = flatten_skin(skin_rgba[..., :3], paint.luminance(skin_rgba) > 0.35, design['skin_flat'], design['skin_flat']['body_tolerance'])
    skin_rgba[..., 3] = 1.0
    remap_uvs(face, transforms)

    keep_faces(body, design['body_materials']['toon_skin'])
    keep_faces(face, [k for ks in design['face_materials'].values() for k in ks])
    pose_proportions(arm, design['proportions'])
    relax_fingers(arm, design['hands'])
    joints_b = {u: arm.matrix_world @ arm.pose.bones[v].head for v, u in VROID.items()}
    tips_b = {u: arm.matrix_world @ arm.pose.bones[v].head for u, v in TIPS.items()}
    parents = {b.name: b.parent.name if b.parent else None for b in arm.data.bones}
    for o in (body, face):
        bake(o)
    bpy.data.objects.remove(arm)

    for o in (body, face):
        o.data.transform(TURN)
    face_co = np.array([v.co[:] for v in face.data.vertices], np.float32)
    body_co = np.array([v.co[:] for v in body.data.vertices], np.float32)
    bottom, top = min(body_co[:, 2].min(), face_co[:, 2].min()), face_co[:, 2].max()
    scale = design['height'] / (top - bottom)
    G = Matrix.Diagonal((scale, scale, scale, 1)) @ Matrix.Translation((0, 0, -bottom)) @ TURN
    for o in (body, face):
        o.data.transform(Matrix.Diagonal((scale, scale, scale, 1)) @ Matrix.Translation((0, 0, -bottom)))
    joints_b = {k: G @ v for k, v in joints_b.items()}
    tips_b = {k: G @ v for k, v in tips_b.items()}
    turn = lambda p: np.array(G @ Vector(p))
    marks = {'mouth': turn(marks['mouth']), 'eyes': [turn(e) for e in marks['eyes']]}
    face_co = np.array([v.co[:] for v in face.data.vertices], np.float32)
    centre, radii, skull_top, chin = head_frame(face_co, marks['eyes'])
    tips_b['Head'] = Vector((0, joints_b['Head'].y, skull_top))

    mats = {
        'toon_skin': paint.toon_material('toon_skin', paint.to_image('toon_skin', skin_rgba), shade=design['colors']['skin_shade']),
    }
    head_img = paint.to_image('toon_head', head_rgba)
    mats['toon_face'] = paint.toon_material('toon_face', head_img, shade=design['colors']['face_shade'])
    mats['toon_eye'] = paint.toon_material('toon_eye', head_img)
    mats['toon_brow'] = paint.toon_material('toon_brow', head_img, alpha=True)
    order = list(mats)
    for o, groups in ((body, design['body_materials']), (face, design['face_materials'])):
        names = [m.name for m in o.data.materials]
        index = [order.index(next(g for g, keys in groups.items() if any(k in n for k in keys))) if any(k in n for keys in groups.values() for k in keys) else 0 for n in names]
        mi = [index[p.material_index] for p in o.data.polygons]
        o.data.materials.clear()
        for name in order:
            o.data.materials.append(mats[name])
        o.data.polygons.foreach_set('material_index', mi)

    bpy.ops.object.select_all(action='DESELECT')
    face.select_set(True)
    body.select_set(True)
    bpy.context.view_layer.objects.active = body
    bpy.ops.object.join()
    body.name = 'body'
    remap_weights(body, parents)
    J = {k: to_gltf(v) for k, v in joints_b.items()}
    tips = {k: to_gltf(v) for k, v in tips_b.items()}
    head_before = np.array(joints_b['Head'])
    rest = repose(body, J, tips, ual)
    joints = {n: gl(p) for n, p in posed_joints(rest).items()}
    shift = np.array(rest.data.bones['Head'].head_local) - head_before
    centre_b = centre + shift
    head = {'centre': gl(centre_b), 'radii': [float(radii[0]), float(radii[2]), float(radii[1])],
            'top': float(skull_top + shift[2]), 'chin': float(chin + shift[2]),
            'eyes': [gl(e + shift) for e in marks['eyes']], 'mouth': gl(marks['mouth'] + shift)}
    rest_verts = np.array([to_gltf(v.co) for v in body.data.vertices])
    export_glb([body, rest], a.out)
    if a.textures:
        os.makedirs(a.textures, exist_ok=True)
        for name, img in (('toon_skin', skin_rgba), ('toon_head', head_rgba)):
            paint.save_png(os.path.join(a.textures, f'{name}.png'), img)
    report = {
        'design': design['name'],
        'height': design['height'],
        'axes': 'glTF (+Y up, faces +Z, left +X), metres',
        'rest_pose': 'UAL',
        'source': licence,
        'vertices': len(body.data.vertices),
        'triangles': sum(len(p.vertices) - 2 for p in body.data.polygons),
        'joints': joints,
        'cloth': cloth_anchors(rest_verts, joints, head),
        'head': head,
        'hairline': [],
        'heads_tall': round(design['height'] / (head['top'] - head['chin']), 2),
    }
    with open(a.joints, 'w') as f:
        json.dump(report, f, indent=1)
    print(json.dumps({k: report[k] for k in ('design', 'vertices', 'triangles', 'heads_tall')}))


if __name__ == '__main__':
    main()
