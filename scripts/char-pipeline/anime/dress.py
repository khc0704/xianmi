import argparse
import json
import os
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
sys.path.insert(1, os.path.join(HERE, '..', 'garments'))

import bpy  # noqa: E402
import numpy as np  # noqa: E402

import accessories  # noqa: E402
import atlas  # noqa: E402
import build  # noqa: E402
import outfit  # noqa: E402
import paint  # noqa: E402
import toon  # noqa: E402
import tresses  # noqa: E402
from fitting import Body, smoothstep, to_gltf  # noqa: E402
import piece  # noqa: E402
from shading import hex_rgb, linear_to_srgb  # noqa: E402

MATERIALS = ('toon_hair', *toon.GROUPS)
PAULDRON = ((-0.06, 0.05, 1.35, 0.03, 0.012), (0.02, 0.09, 1.28, 0.028, 0.016), (0.065, 0.13, 1.2, 0.025, 0.016))


def pauldron_lames(lm):
    x = lm.J['upperarm_l'][0]
    return [(x + x0, x + x1, half, off, 'leather_dark', gap) for x0, x1, half, off, gap in PAULDRON]


def anime_palette(design):
    base = json.load(open(os.path.join(HERE, '..', 'garments', 'palette.json')))['surfaces']
    for name, colour in design['palette'].items():
        base[name] = {**base.get(name, {}), 'color': colour}
    return {'surfaces': base}


def image_maps(td, size, values):
    out = np.zeros((size, size) + np.shape(values)[1:], np.asarray(values).dtype)
    out[td['y'], td['x']] = values
    return out


def outfit_texture(pieces, body, lm, design, path, size, ao_step):
    views = [build.texture_view(p) for p in pieces if p.mat == 'outfit']
    hi = size * 2
    td = atlas.texel_data(views, hi)
    build.log(f'rasterized {len(td["x"])} texels at {hi}')
    shader = toon.ToonShader(td, views, anime_palette(design), lm)
    shader.run()
    casters = [p for p in pieces if p.mat == 'outfit' or p.name == 'hair_cap']
    symmetric = [p for p in casters if getattr(p, 'mirror_half', False) or p.name == 'hair_cap']
    mirrored = np.array([getattr(v, 'mirror_half', False) for v in views], int)[td['piece']]
    ao = build.bake_ao(td, (build.occluders(body, casters), build.occluders(body, symmetric)), mirrored, ao_step)
    build.log('ao baked')
    occlusion = (1 - smoothstep(0.3, 0.85, ao)) * (shader.metal < 0.5)
    tint = hex_rgb(design['outfit_ao'])
    albedo = shader.albedo * (1 - 0.22 * occlusion[:, None]) + shader.albedo * tint * (0.22 * occlusion[:, None])
    A = image_maps(td, hi, albedo.astype(np.float32))
    cover = image_maps(td, hi, np.ones(len(td['x']), bool))
    piece = image_maps(td, hi, td['piece'].astype(np.int32))
    mirror = image_maps(td, hi, mirrored.astype(bool))
    P = image_maps(td, hi, td['P'].astype(np.float32))
    mpt = image_maps(td, hi, td['mpt'].astype(np.float32))
    line = toon.outline_mask(cover, piece, mirror, P, mpt, design['outfit_line_px'])
    ink = np.maximum(line, image_maps(td, hi, shader.ink.astype(np.float32)))
    A = A * (1 - ink[..., None]) + toon.ink_colour(A) * ink[..., None]
    albedo, lo_mask = atlas.downsample_covered(A, cover)
    albedo = atlas.dilate(albedo, lo_mask, 8)[0]
    atlas.save_png(path, linear_to_srgb(albedo), srgb=True)
    return float(lo_mask.mean())


def hair_texture(design, path):
    img = tresses.texture(colors=design['hair'])
    paint.save_png(path, img)


def to_object(p, mats):
    me = bpy.data.meshes.new(p.name)
    me.from_pydata(p.V.tolist(), [], p.F)
    layer = me.uv_layers.new(name='UVMap')
    layer.data.foreach_set('uv', np.array([c for f in p.uv for c in f], float).ravel())
    for poly in me.polygons:
        poly.use_smooth = True
    for name in MATERIALS:
        me.materials.append(mats[name])
    if p.mat == 'hair':
        index = np.zeros(len(p.F), int)
    else:
        index = np.array([MATERIALS.index(toon.GROUP_OF[int(s)]) for s in p.surf])
    me.polygons.foreach_set('material_index', index)
    for name, values in (('_XM_BIND', p.bind), ('_XM_RAMP', p.ramp)):
        me.attributes.new(name, 'FLOAT', 'POINT').data.foreach_set('value', np.asarray(values, np.float32))
    obj = bpy.data.objects.new(p.name, me)
    bpy.context.scene.collection.objects.link(obj)
    return obj


def hair_anchors(skull, fractions):
    spine = np.asarray(skull.tail)
    arc = np.concatenate([[0.0], np.cumsum(np.linalg.norm(np.diff(spine, axis=0), axis=1))])
    gl = lambda p: [float(v) for v in to_gltf(p)]
    out = {'hair': gl(skull.tie)}
    for k, f in enumerate(fractions, 1):
        out[f'hair_{k}'] = gl([np.interp(f * arc[-1], arc, spine[:, i]) for i in range(3)])
    out['hair_spine'] = [gl(p) for p in spine]
    return out


def main():
    ap = argparse.ArgumentParser(description='Dress the anime lead: refitted garments with flat toon textures, anime hair and crown.')
    ap.add_argument('body', help='anime rest GLB (anime/body.py)')
    ap.add_argument('joints', help='anime rest JSON (anime/body.py)')
    ap.add_argument('design', help='design JSON (lead-anime.json)')
    ap.add_argument('out', help='output GLB: unskinned outfit + hair with _XM_BIND/_XM_RAMP; textures are written next to it')
    ap.add_argument('--anchors', required=True, help='output JSON: cloth bone anchors decided by the outfit (glTF axes)')
    ap.add_argument('--size', type=int, default=1024)
    ap.add_argument('--ao-step', type=int, default=8)
    a = ap.parse_args()

    design = json.load(open(a.design))
    info = json.load(open(a.joints))
    body = Body(a.body, a.joints)
    robe = design['robe']
    bind = lambda key: getattr(piece, robe['binds'][key])
    lm, sk, pieces = outfit.build(body, design['sleeve_volume'], tuple(robe['flare']), (bind('front'), bind('back')),
                                  (bind('lining_front'), bind('lining_back')), bind('coat_back'))
    coat = next(p for p in pieces if p.name == 'coat_torso')
    sleeve = next(p for p in pieces if p.name == 'sleeve')
    pieces += accessories.build(body, lm, sk, coat, sleeve, pauldron_lames(lm))
    skull, hair = tresses.build(body, info)
    pieces += hair + tresses.crown(skull)
    build.log('geometry built')
    src = [p for p in pieces if p.mat == 'outfit']
    for p in src:
        if p.uv is None:
            atlas.unwrap(p)
    atlas.pack(src)
    pieces = build.finish_geometry(pieces)

    out_dir = os.path.dirname(os.path.abspath(a.out))
    outfit_png = os.path.join(out_dir, 'lead_anime_outfit.png')
    hair_png = os.path.join(out_dir, 'lead_anime_hair.png')
    coverage = outfit_texture(pieces, body, lm, design, outfit_png, a.size, a.ao_step)
    hair_texture(design, hair_png)
    build.log('textures written')

    outfit_img = bpy.data.images.load(outfit_png)
    hair_img = bpy.data.images.load(hair_png)
    shade = design['shade']
    mats = {name: paint.toon_material(name, outfit_img, shade=shade[name]) for name in toon.GROUPS}
    mats['toon_hair'] = paint.toon_material('toon_hair', hair_img, alpha=True, shade=shade['toon_hair'])
    objs = [to_object(p, mats) for p in pieces]
    build.export(a.out, objs)
    with open(a.anchors, 'w') as f:
        json.dump(hair_anchors(skull, design['hair_chain']), f)
    report = {
        'garments': sum(p.tris() for p in pieces if p.mat == 'outfit' and p.bind[0] not in (5, 6)),
        'head_gear': sum(p.tris() for p in pieces if p.mat == 'outfit' and p.bind[0] in (5, 6)),
        'hair': sum(p.tris() for p in pieces if p.mat == 'hair'),
        'atlas_coverage': round(coverage, 3),
    }
    print(json.dumps(report))


if __name__ == '__main__':
    main()
