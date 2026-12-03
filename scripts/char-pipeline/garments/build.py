import argparse
import json
import os
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
sys.path.insert(0, os.path.join(HERE, '..', 'hair'))

import bpy  # noqa: E402
import numpy as np  # noqa: E402

import accessories  # noqa: E402
import hair  # noqa: E402
import outfit  # noqa: E402
import preview  # noqa: E402
from fitting import Body  # noqa: E402
from piece import SURFACES, mirror_x  # noqa: E402

PALETTE = json.load(open(os.path.join(HERE, 'palette.json')))


def srgb_to_linear(c):
    c = np.asarray(c, float)
    return np.where(c <= 0.04045, c / 12.92, ((c + 0.055) / 1.055) ** 2.4)


def hex_rgb(h):
    return srgb_to_linear([int(h[i:i + 2], 16) / 255 for i in (1, 3, 5)])


def surface_materials():
    mats = []
    for name in SURFACES:
        spec = PALETTE['surfaces'][name]
        m = bpy.data.materials.new(name)
        m.use_nodes = True
        bsdf = m.node_tree.nodes['Principled BSDF']
        rgb = hex_rgb(spec['color'])
        bsdf.inputs['Base Color'].default_value = (*rgb, 1)
        bsdf.inputs['Roughness'].default_value = spec.get('roughness', 0.7)
        bsdf.inputs['Metallic'].default_value = spec.get('metallic', 0.0)
        m.diffuse_color = (*rgb, 1)
        mats.append(m)
    return mats


def to_object(p, mats=None):
    me = bpy.data.meshes.new(p.name)
    me.from_pydata(p.V.tolist(), [], p.F)
    if p.uv is not None:
        layer = me.uv_layers.new(name='UVMap')
        flat = [uv for face in p.uv for uv in face]
        layer.data.foreach_set('uv', np.array(flat, float).ravel())
    for poly in me.polygons:
        poly.use_smooth = True
    if mats is not None:
        for m in mats:
            me.materials.append(m)
        me.polygons.foreach_set('material_index', p.surf.astype(int))
    obj = bpy.data.objects.new(p.name, me)
    bpy.context.scene.collection.objects.link(obj)
    return obj


def finish_geometry(pieces, lm):
    out = []
    for p in pieces:
        if getattr(p, 'mirror_half', False):
            half = p
            p = mirror_x(half)
            p.source = half
        if getattr(p, 'post', None):
            p.post(p)
        out.append(p)
    return out


def main():
    argv = sys.argv[sys.argv.index('--') + 1:] if '--' in sys.argv else sys.argv[1:]
    ap = argparse.ArgumentParser(description='Build the lead outfit (garments, accessories, hair) around a body in the UAL rest pose.')
    ap.add_argument('body', help='body GLB in the UAL rest pose (glTF axes)')
    ap.add_argument('joints', help='body joints JSON')
    ap.add_argument('out', help='output GLB')
    ap.add_argument('--preview', help='render preview PNGs with this path prefix')
    ap.add_argument('--samples', type=int, default=12)
    ap.add_argument('--res', default='420x700')
    ap.add_argument('--views', default='front,three_quarter,back,closeup')
    ap.add_argument('--only', help='comma-separated piece names to keep (previews)')
    a = ap.parse_args(argv)

    body = Body(a.body, a.joints)
    lm, sk, pieces = outfit.build(body)
    coat = next(p for p in pieces if p.name == 'coat_torso')
    pieces += accessories.build(body, lm, sk, coat)
    pieces += hair.build(body)
    pieces = finish_geometry(pieces, lm)
    if a.only:
        pieces = [p for p in pieces if p.name in a.only.split(',')]
    report = {p.name: p.tris() for p in pieces}
    report['total'] = sum(report.values())
    print(json.dumps(report))

    mats = surface_materials()
    for p in pieces:
        to_object(p, mats)
    if a.preview:
        before = set(bpy.data.objects)
        bpy.ops.import_scene.gltf(filepath=a.body)
        for o in set(bpy.data.objects) - before:
            if o.type == 'ARMATURE':
                o.data.pose_position = 'REST'
            if o.type == 'MESH' and len(o.data.vertices) < 200:
                bpy.data.objects.remove(o)
        preview.render(a.preview, body.H, a.views.split(','), 'CYCLES', a.samples, tuple(int(v) for v in a.res.split('x')))


main()
