import argparse
import copy
import json
import os
import sys
import time

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
sys.path.insert(0, os.path.join(HERE, '..', 'hair'))

import bpy  # noqa: E402
import numpy as np  # noqa: E402
from mathutils import Vector  # noqa: E402

import accessories  # noqa: E402
import atlas  # noqa: E402
import hair  # noqa: E402
import outfit  # noqa: E402
import preview  # noqa: E402
from fitting import Body, Surface, normalize  # noqa: E402
from piece import SURFACES, mirror_x  # noqa: E402
from shading import Library, Shader, hex_rgb, linear_to_srgb  # noqa: E402

PALETTE = json.load(open(os.path.join(HERE, 'palette.json')))
START = time.time()
AO_FLOOR = 0.35


def log(msg):
    print(f'[{time.time() - START:6.1f}s] {msg}', flush=True)


def finish_geometry(pieces):
    out = []
    for p in pieces:
        n_half = len(p.V)
        if getattr(p, 'mirror_half', False):
            full = mirror_x(p)
            for key, value in vars(p).items():
                if key not in ('V', 'F', 'uv', 'surf', 'bind', 'ramp', 'seams', 'mirror'):
                    setattr(full, key, value)
            full.half_faces = len(p.F)
            p = full
        else:
            p.half_faces = len(p.F)
        p.V_tex = p.V[:n_half].copy()
        if getattr(p, 'post', None):
            p.post(p)
        out.append(p)
    return out


def texture_view(p):
    view = copy.copy(p)
    view.V = p.V_tex
    view.V_final = p.V[:len(p.V_tex)]
    view.F = p.F[:p.half_faces]
    view.uv = p.uv[:p.half_faces]
    view.surf = p.surf[:p.half_faces]
    return view


def occluders(body, pieces):
    V, T, off = [body.V], [body.T], len(body.V)
    for p in pieces:
        V.append(p.V)
        T.append(np.array([[f[0], f[i], f[i + 1]] for f in p.F for i in range(1, len(f) - 1)]) + off)
        off += len(p.V)
    return Surface(np.concatenate(V), np.concatenate(T))


def bake_ao(td, scenes, which, step, rays=16, reach=0.2):
    sel = np.nonzero((td['x'] % step == 0) & (td['y'] % step == 0))[0]
    rng = np.random.default_rng(5)
    u1, u2 = (np.arange(rays) + rng.random(rays)) / rays, rng.random(rays)
    local = np.stack([np.sqrt(u1) * np.cos(2 * np.pi * u2), np.sqrt(u1) * np.sin(2 * np.pi * u2), np.sqrt(1 - u1)], 1)
    P, N = td['P_final'][sel], td['N_final'][sel]
    which = which[sel]
    helper = np.where(np.abs(N[:, 2:3]) < 0.9, [[0.0, 0.0, 1.0]], [[1.0, 0.0, 0.0]])
    A = normalize(np.cross(N, helper))
    B = np.cross(N, A)
    open_sky = np.ones(len(sel))
    for k in range(len(sel)):
        o = Vector(P[k] + N[k] * 0.003)
        blocked = 0.0
        for d in local[:, :1] * A[k] + local[:, 1:2] * B[k] + local[:, 2:] * N[k]:
            hit = scenes[which[k]].bvh.ray_cast(o, Vector(d), reach)
            if hit[0] is not None:
                blocked += 1.0 - 0.6 * (hit[3] / reach) ** 2
        open_sky[k] = 1.0 - blocked / rays
    low = td['size'] // step
    img = np.zeros((low, low, 1), np.float32)
    mask = np.zeros((low, low), bool)
    img[td['y'][sel] // step, td['x'][sel] // step, 0] = open_sky
    mask[td['y'][sel] // step, td['x'][sel] // step] = True
    img = atlas.dilate(img, mask, 4)[0][..., 0]
    fx = (td['x'] + 0.5) / step - 0.5
    fy = (td['y'] + 0.5) / step - 0.5
    x0 = np.clip(np.floor(fx).astype(int), 0, low - 1)
    y0 = np.clip(np.floor(fy).astype(int), 0, low - 1)
    x1, y1 = np.minimum(x0 + 1, low - 1), np.minimum(y0 + 1, low - 1)
    ax, ay = np.clip(fx - x0, 0, 1), np.clip(fy - y0, 0, 1)
    return img[y0, x0] * (1 - ax) * (1 - ay) + img[y0, x1] * ax * (1 - ay) + img[y1, x0] * (1 - ax) * ay + img[y1, x1] * ax * ay


def outfit_textures(pieces, body, lm, tex_dir, out_dir, size, ao_step):
    views = [texture_view(p) for p in pieces if p.mat == 'outfit']
    hi = size * 2
    td = atlas.texel_data(views, hi)
    log(f'rasterized {len(td["x"])} texels at {hi}')
    shader = Shader(td, views, Library(tex_dir), PALETTE, lm)
    shader.run()
    log('shaded')
    casters = [p for p in pieces if p.mat == 'outfit' or p.name == 'hair_cap']
    symmetric = [p for p in casters if getattr(p, 'mirror_half', False) or p.name == 'hair_cap']
    mirrored = np.array([getattr(v, 'mirror_half', False) for v in views], int)[td['piece']]
    ao = bake_ao(td, (occluders(body, casters), occluders(body, symmetric)), mirrored, ao_step)
    ao = np.clip(ao ** 1.2, AO_FLOOR, 1.0)
    shader.ao *= ao
    shader.albedo *= (0.6 + 0.4 * ao ** 0.7)[:, None]
    log('ao baked')
    albedo, nrm, orm, mask = shader.maps(hi)
    albedo, lo_mask = atlas.downsample_covered(albedo, mask)
    nrm = normalize(atlas.downsample_covered(nrm, mask)[0])
    orm = atlas.downsample_covered(orm, mask)[0]
    albedo = atlas.dilate(albedo, lo_mask, 8)[0]
    orm = atlas.dilate(orm, lo_mask, 8)[0]
    nrm, grown = atlas.dilate(nrm, lo_mask, 8)
    nrm[~grown] = (0.0, 0.0, 1.0)
    orm[~grown] = (1.0, 0.8, 0.0)
    paths = {k: os.path.join(out_dir, f'lead_outfit_{k}.png') for k in ('basecolor', 'normal', 'orm')}
    atlas.save_png(paths['basecolor'], linear_to_srgb(albedo), srgb=True)
    atlas.save_png(paths['normal'], normalize(nrm) * 0.5 + 0.5, srgb=False)
    atlas.save_png(paths['orm'], orm, srgb=False)
    coverage = float(lo_mask.mean())
    return paths, coverage


def hair_texture(out_dir, size):
    surfaces = PALETTE['surfaces']
    img = hair.texture(size, {'hair': hex_rgb(surfaces['hair_card']['color'])})
    img[..., :3] = linear_to_srgb(img[..., :3])
    path = os.path.join(out_dir, 'lead_hair_basecolor.png')
    atlas.save_png(path, img, srgb=True)
    return path


def image_node(nodes, path, colorspace):
    node = nodes.new('ShaderNodeTexImage')
    node.image = bpy.data.images.load(path)
    node.image.colorspace_settings.name = colorspace
    return node


def gltf_output_group():
    group = bpy.data.node_groups.get('glTF Material Output')
    if group is None:
        group = bpy.data.node_groups.new('glTF Material Output', 'ShaderNodeTree')
        group.interface.new_socket('Occlusion', in_out='INPUT', socket_type='NodeSocketFloat')
    return group


def outfit_material(paths):
    m = bpy.data.materials.new('outfit')
    nodes, links = m.node_tree.nodes, m.node_tree.links
    bsdf = nodes['Principled BSDF']
    links.new(image_node(nodes, paths['basecolor'], 'sRGB').outputs['Color'], bsdf.inputs['Base Color'])
    sep = nodes.new('ShaderNodeSeparateColor')
    links.new(image_node(nodes, paths['orm'], 'Non-Color').outputs['Color'], sep.inputs['Color'])
    links.new(sep.outputs['Green'], bsdf.inputs['Roughness'])
    links.new(sep.outputs['Blue'], bsdf.inputs['Metallic'])
    nmap = nodes.new('ShaderNodeNormalMap')
    links.new(image_node(nodes, paths['normal'], 'Non-Color').outputs['Color'], nmap.inputs['Color'])
    links.new(nmap.outputs['Normal'], bsdf.inputs['Normal'])
    out = nodes.new('ShaderNodeGroup')
    out.node_tree = gltf_output_group()
    links.new(sep.outputs['Red'], out.inputs['Occlusion'])
    m.use_backface_culling = False
    return m


def hair_material(path):
    m = bpy.data.materials.new('hair')
    nodes, links = m.node_tree.nodes, m.node_tree.links
    bsdf = nodes['Principled BSDF']
    tex = image_node(nodes, path, 'sRGB')
    links.new(tex.outputs['Color'], bsdf.inputs['Base Color'])
    clip = nodes.new('ShaderNodeMath')
    clip.operation = 'ROUND'
    links.new(tex.outputs['Alpha'], clip.inputs[0])
    links.new(clip.outputs[0], bsdf.inputs['Alpha'])
    bsdf.inputs['Roughness'].default_value = 0.55
    m.use_backface_culling = False
    return m


def preview_materials():
    mats = {}
    for name in SURFACES:
        spec = PALETTE['surfaces'][name]
        m = bpy.data.materials.new(name)
        bsdf = m.node_tree.nodes['Principled BSDF']
        bsdf.inputs['Base Color'].default_value = (*hex_rgb(spec['color']), 1)
        bsdf.inputs['Roughness'].default_value = spec.get('roughness', 0.7)
        bsdf.inputs['Metallic'].default_value = spec.get('metallic', 0.0)
        mats[name] = m
    return mats


def to_object(p, mats, textured):
    me = bpy.data.meshes.new(p.name)
    me.from_pydata(p.V.tolist(), [], p.F)
    if p.uv is not None:
        layer = me.uv_layers.new(name='UVMap')
        layer.data.foreach_set('uv', np.array([c for f in p.uv for c in f], float).ravel())
    for poly in me.polygons:
        poly.use_smooth = True
    if textured:
        me.materials.append(mats[p.mat])
    else:
        for name in SURFACES:
            me.materials.append(mats[name])
        me.polygons.foreach_set('material_index', p.surf.astype(int))
    for name, values in (('_XM_BIND', p.bind), ('_XM_RAMP', p.ramp)):
        me.attributes.new(name, 'FLOAT', 'POINT').data.foreach_set('value', np.asarray(values, np.float32))
    obj = bpy.data.objects.new(p.name, me)
    bpy.context.scene.collection.objects.link(obj)
    return obj


def export(path, objs):
    for o in bpy.context.scene.objects:
        o.select_set(o in objs)
    bpy.ops.export_scene.gltf(filepath=path, export_format='GLB', use_selection=True, export_attributes=True, export_yup=True,
                              export_animations=False, export_skins=False, export_morph=False, export_tangents=False)


def render_preview(a, body):
    before = set(bpy.data.objects)
    bpy.ops.import_scene.gltf(filepath=a.body)
    for o in set(bpy.data.objects) - before:
        if o.type == 'ARMATURE':
            o.data.pose_position = 'REST'
        if o.type == 'MESH' and len(o.data.vertices) < 200:
            bpy.data.objects.remove(o)
    preview.render(a.preview, body.H, a.views.split(','), 'CYCLES', a.samples, tuple(int(v) for v in a.res.split('x')))


def main():
    argv = sys.argv[sys.argv.index('--') + 1:] if '--' in sys.argv else sys.argv[1:]
    ap = argparse.ArgumentParser(description='Build the lead outfit (garments, accessories, hair) around a body in the UAL rest pose.')
    ap.add_argument('body', help='body GLB in the UAL rest pose (glTF axes)')
    ap.add_argument('joints', help='body joints JSON')
    ap.add_argument('out', help='output GLB; textures are written next to it')
    ap.add_argument('--textures', help='Poly Haven cache from fetch-textures.mjs; without it only flat-colour previews are made')
    ap.add_argument('--size', type=int, default=1024, help='atlas size')
    ap.add_argument('--ao-step', type=int, default=4, help='AO is ray cast every N texels of the supersampled atlas')
    ap.add_argument('--preview', help='render Cycles previews with this path prefix')
    ap.add_argument('--samples', type=int, default=12)
    ap.add_argument('--res', default='420x700')
    ap.add_argument('--views', default='front,three_quarter,back,closeup')
    ap.add_argument('--only', help='comma-separated piece names to keep')
    a = ap.parse_args(argv)

    body = Body(a.body, a.joints)
    lm, sk, pieces = outfit.build(body)
    coat = next(p for p in pieces if p.name == 'coat_torso')
    sleeve = next(p for p in pieces if p.name == 'sleeve')
    pieces += accessories.build(body, lm, sk, coat, sleeve)
    pieces += hair.build(body)
    log('geometry built')

    textured = bool(a.textures)
    if textured:
        src = [p for p in pieces if p.mat == 'outfit']
        for p in src:
            if p.uv is None:
                atlas.unwrap(p)
        atlas.pack(src)
        log('uv packed')
    pieces = finish_geometry(pieces)
    if a.only:
        pieces = [p for p in pieces if p.name in a.only.split(',')]
    report = {
        'pieces': {p.name: p.tris() for p in pieces},
        'garments': sum(p.tris() for p in pieces if p.mat == 'outfit' and p.bind[0] not in (5, 6)),
        'head_gear': sum(p.tris() for p in pieces if p.mat == 'outfit' and p.bind[0] in (5, 6)),
        'hair': sum(p.tris() for p in pieces if p.mat == 'hair'),
    }

    if textured:
        out_dir = os.path.dirname(os.path.abspath(a.out))
        paths, coverage = outfit_textures(pieces, body, lm, a.textures, out_dir, a.size, a.ao_step)
        report['atlas_coverage'] = round(coverage, 3)
        mats = {'outfit': outfit_material(paths), 'hair': hair_material(hair_texture(out_dir, a.size))}
        log('textures written')
    else:
        mats = preview_materials()
    objs = [to_object(p, mats, textured) for p in pieces]
    print(json.dumps(report))
    if textured:
        export(a.out, objs)
        log(f'exported {a.out}')
    if a.preview:
        render_preview(a, body)
        log('previews rendered')


if __name__ == '__main__':
    main()
