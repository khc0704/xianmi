import argparse
import math
import os

import bpy
import bmesh
import numpy as np
from mathutils import Matrix, Vector


def a_pose(arm, degrees):
    for name, sign, angle in (
        ('upperarm_l', 1, degrees),
        ('upperarm_r', -1, degrees),
        ('lowerarm_l', 1, 12),
        ('lowerarm_r', -1, 12),
    ):
        pb = arm.pose.bones[name]
        head = pb.head.copy()
        turn = Matrix.Rotation(math.radians(angle) * sign, 4, 'Y')
        pb.matrix = Matrix.Translation(head) @ turn @ Matrix.Translation(-head) @ pb.matrix
        bpy.context.view_layer.update()


def baked_body(arm):
    body = next(o for o in bpy.data.objects if o.type == 'MESH' and o.parent == arm)
    dg = bpy.context.evaluated_depsgraph_get()
    me = bpy.data.meshes.new_from_object(body.evaluated_get(dg), depsgraph=dg)
    me.transform(body.matrix_world)
    return me


def add_robe(bm, top=1.07, hem=0.16, rows=12, segs=40):
    rings = []
    for r in range(rows + 1):
        t = r / rows
        z = top + (hem - top) * t
        radius = 0.165 + 0.17 * t**1.3
        ring = []
        for s in range(segs):
            a = 2 * math.pi * s / segs
            ring.append(bm.verts.new((math.sin(a) * radius, -0.01 + math.cos(a) * radius * 0.82, z)))
        rings.append(ring)
    for r in range(rows):
        for s in range(segs):
            a, b = rings[r][s], rings[r][(s + 1) % segs]
            c, d = rings[r + 1][(s + 1) % segs], rings[r + 1][s]
            bm.faces.new((a, b, c, d))


def band_texture(size):
    v = (np.arange(size) + 0.5) / size
    u = (np.arange(size) + 0.5) / size
    bands = [
        (0.0, (0.13, 0.09, 0.07)),
        (0.045, (0.85, 0.66, 0.30)),
        (0.075, (0.24, 0.48, 0.80)),
        (0.11, (0.92, 0.93, 0.95)),
        (0.565, (0.20, 0.42, 0.72)),
        (0.60, (0.92, 0.93, 0.95)),
        (0.80, (0.85, 0.66, 0.30)),
        (0.82, (0.93, 0.76, 0.64)),
        (0.925, (0.08, 0.07, 0.07)),
    ]
    rgb = np.zeros((size, 3), np.float32)
    for start, color in bands:
        rgb[v >= start] = color
    stripe = 0.94 + 0.06 * (np.sin(u * math.pi * 64) > 0)
    img = rgb[:, None, :] * stripe[None, :, None]
    return np.concatenate([img, np.ones((size, size, 1), np.float32)], axis=2)


def save_image(name, pixels, path, color):
    size = pixels.shape[0]
    img = bpy.data.images.new(name, size, size, alpha=True)
    img.colorspace_settings.name = 'sRGB' if color else 'Non-Color'
    img.pixels.foreach_set(pixels.astype(np.float32).ravel())
    img.filepath_raw = path
    img.file_format = 'PNG'
    img.save()
    return img


def material(work, size):
    flat = np.zeros((size, size, 4), np.float32)
    flat[..., :] = (0.5, 0.5, 1.0, 1.0)
    orm = np.zeros((size, size, 4), np.float32)
    orm[..., :] = (1.0, 0.72, 0.0, 1.0)
    images = {
        'base': save_image('standin_base', band_texture(size), os.path.join(work, 'standin_base.png'), True),
        'normal': save_image('standin_normal', flat, os.path.join(work, 'standin_normal.png'), False),
        'orm': save_image('standin_orm', orm, os.path.join(work, 'standin_orm.png'), False),
    }
    mat = bpy.data.materials.new('standin')
    mat.use_nodes = True
    nodes, links = mat.node_tree.nodes, mat.node_tree.links
    bsdf = nodes['Principled BSDF']
    tex = {}
    for key, img in images.items():
        n = nodes.new('ShaderNodeTexImage')
        n.image = img
        tex[key] = n
    links.new(tex['base'].outputs['Color'], bsdf.inputs['Base Color'])
    nmap = nodes.new('ShaderNodeNormalMap')
    links.new(tex['normal'].outputs['Color'], nmap.inputs['Color'])
    links.new(nmap.outputs['Normal'], bsdf.inputs['Normal'])
    sep = nodes.new('ShaderNodeSeparateColor')
    links.new(tex['orm'].outputs['Color'], sep.inputs['Color'])
    links.new(sep.outputs['Green'], bsdf.inputs['Roughness'])
    links.new(sep.outputs['Blue'], bsdf.inputs['Metallic'])
    return mat


def cylindrical_uv(bm, height):
    uv = bm.loops.layers.uv.new('UVMap')
    for face in bm.faces:
        for loop in face.loops:
            p = loop.vert.co
            loop[uv].uv = (math.atan2(p.x, -p.y) / (2 * math.pi) + 0.5, p.z / height)


def main():
    ap = argparse.ArgumentParser(description='Unrigged stand-in for the character rig pipeline.')
    ap.add_argument('source', help='UAL2_Standard.glb from the Quaternius UAL2 archive')
    ap.add_argument('out')
    ap.add_argument('--work', required=True)
    ap.add_argument('--arm-angle', type=float, default=42)
    ap.add_argument('--scale', type=float, default=1.17)
    ap.add_argument('--yaw', type=float, default=90)
    ap.add_argument('--texture', type=int, default=2048)
    a = ap.parse_args()

    bpy.ops.wm.read_factory_settings(use_empty=True)
    bpy.ops.import_scene.gltf(filepath=a.source)
    arm = next(o for o in bpy.data.objects if o.type == 'ARMATURE')
    a_pose(arm, a.arm_angle)
    me = baked_body(arm)
    for o in list(bpy.data.objects):
        bpy.data.objects.remove(o)

    bm = bmesh.new()
    bm.from_mesh(me)
    add_robe(bm)
    height = max(v.co.z for v in bm.verts)
    cylindrical_uv(bm, height)
    bmesh.ops.transform(
        bm,
        matrix=Matrix.Translation(Vector((0.4, -0.25, 0.03)))
        @ Matrix.Rotation(math.radians(a.yaw), 4, 'Z')
        @ Matrix.Scale(a.scale, 4),
        verts=bm.verts,
    )
    out_me = bpy.data.meshes.new('standin')
    bm.to_mesh(out_me)
    bm.free()
    out_me.validate()
    out_me.materials.clear()
    out_me.materials.append(material(a.work, a.texture))
    for poly in out_me.polygons:
        poly.material_index = 0
        poly.use_smooth = True
    obj = bpy.data.objects.new('standin', out_me)
    bpy.context.scene.collection.objects.link(obj)
    bpy.ops.export_scene.gltf(
        filepath=a.out,
        export_format='GLB',
        export_animations=False,
        export_skins=False,
        export_morph=False,
    )
    print(f'standin: {len(out_me.polygons)} faces, height {height * a.scale:.3f} m -> {a.out}')


main()
