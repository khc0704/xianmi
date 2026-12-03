import math

import bpy
from mathutils import Vector

VIEWS = {
    'front': (0.0, 0.5, 1.25, 34, 0.04),
    'three_quarter': (-38.0, 0.5, 1.25, 34, 0.04),
    'back': (180.0, 0.5, 1.25, 34, 0.04),
    'side': (-90.0, 0.5, 1.25, 34, 0.04),
    'closeup': (-24.0, 0.78, 0.5, 50, 0.08),
    'portrait': (-18.0, 0.87, 0.28, 50, 0.05),
    'feet': (-30.0, 0.1, 0.35, 50, 0.4),
    'shoulder': (-55.0, 0.78, 0.4, 50, 0.3),
    'top': (-25.0, 0.5, 1.4, 38, 0.9),
    'back_head': (150.0, 0.8, 0.5, 50, 0.2),
}


def scene(engine, samples, res):
    sc = bpy.context.scene
    sc.render.engine = engine
    sc.render.resolution_x, sc.render.resolution_y = res
    sc.render.film_transparent = False
    sc.view_settings.view_transform = 'AgX'
    sc.view_settings.look = 'AgX - Medium High Contrast'
    if engine == 'CYCLES':
        sc.cycles.device = 'CPU'
        sc.cycles.samples = samples
        sc.cycles.use_denoising = True
        sc.cycles.max_bounces = 4
        sc.cycles.transparent_max_bounces = 16
    else:
        sh = sc.display.shading
        sh.light = 'STUDIO'
        sh.color_type = 'MATERIAL'
        sh.show_cavity = True
        sh.cavity_type = 'BOTH'
        sh.show_shadows = False
    world = bpy.data.worlds.get('preview') or bpy.data.worlds.new('preview')
    world.use_nodes = True
    bg = world.node_tree.nodes['Background']
    bg.inputs['Color'].default_value = (0.11, 0.12, 0.14, 1)
    bg.inputs['Strength'].default_value = 1.0
    sc.world = world
    lights(sc)


def lights(sc):
    for o in [o for o in sc.objects if o.type == 'LIGHT']:
        bpy.data.objects.remove(o)
    def add(name, kind, energy, color, rot, size=1.0):
        data = bpy.data.lights.new(name, kind)
        data.energy = energy
        data.color = color
        if kind == 'SUN':
            data.angle = math.radians(size)
        else:
            data.size = size
        o = bpy.data.objects.new(name, data)
        o.rotation_euler = [math.radians(a) for a in rot]
        sc.collection.objects.link(o)
        return o
    add('key', 'SUN', 4.2, (1.0, 0.93, 0.82), (52, 0, -32), 3)
    add('rim', 'SUN', 3.0, (0.75, 0.85, 1.0), (60, 0, 160), 2)
    add('fill', 'SUN', 0.9, (0.8, 0.88, 1.0), (75, 0, 70), 10)


def camera(sc, view, H):
    yaw, height, dist, lens, tilt = VIEWS[view]
    cam = sc.camera
    if cam is None:
        cam = bpy.data.objects.new('cam', bpy.data.cameras.new('cam'))
        sc.collection.objects.link(cam)
        sc.camera = cam
    cam.data.lens = lens
    target = Vector((0, 0, H * height))
    d = H * dist * lens / 34
    a = math.radians(yaw)
    pos = target + Vector((math.sin(a) * d * math.cos(tilt), -math.cos(a) * d * math.cos(tilt), d * math.sin(tilt)))
    cam.location = pos
    cam.rotation_euler = (target - pos).to_track_quat('-Z', 'Y').to_euler()
    return cam


def render(out_prefix, H, views=('front', 'three_quarter', 'back', 'closeup'), engine='BLENDER_WORKBENCH', samples=24, res=(520, 860)):
    sc = bpy.context.scene
    scene(engine, samples, res)
    paths = []
    for name in views:
        camera(sc, name, H)
        sc.render.filepath = f'{out_prefix}_{name}.png'
        bpy.ops.render.render(write_still=True)
        paths.append(sc.render.filepath)
    return paths
