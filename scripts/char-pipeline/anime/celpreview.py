import math

import bpy
from mathutils import Vector

LIGHT = Vector((-0.45, -0.55, 0.7)).normalized()
VIEWS = {
    'front': (0.0, 0.52, 1.25, 34, 0.03),
    'three_quarter': (-35.0, 0.52, 1.25, 34, 0.03),
    'side': (-90.0, 0.52, 1.25, 34, 0.03),
    'back': (180.0, 0.52, 1.25, 34, 0.03),
    'portrait': (-28.0, 0.905, 0.2, 60, 0.04),
    'face': (0.0, 0.92, 0.14, 70, 0.0),
    'bust': (-30.0, 0.83, 0.42, 50, 0.06),
    'back_head': (150.0, 0.86, 0.36, 50, 0.15),
    'top': (-25.0, 0.6, 1.3, 38, 0.75),
}


def _image_of(mat):
    if not mat or not mat.use_nodes:
        return None
    for n in mat.node_tree.nodes:
        if n.type == 'TEX_IMAGE' and n.image is not None:
            return n.image
    return None


def _base_color(mat):
    if not mat or not mat.use_nodes:
        return (0.8, 0.8, 0.8, 1)
    for n in mat.node_tree.nodes:
        if n.type == 'BSDF_PRINCIPLED':
            return tuple(n.inputs['Base Color'].default_value)
    return (0.8, 0.8, 0.8, 1)


def cel_material(name, image, color=(1, 1, 1, 1), shade=(0.72, 0.62, 0.78), alpha_clip=None, flat=False):
    mat = bpy.data.materials.new(name)
    mat.use_nodes = True
    nt = mat.node_tree
    nt.nodes.clear()
    out = nt.nodes.new('ShaderNodeOutputMaterial')
    emit = nt.nodes.new('ShaderNodeEmission')
    if image is not None:
        tex = nt.nodes.new('ShaderNodeTexImage')
        tex.image = image
        albedo, alpha = tex.outputs['Color'], tex.outputs['Alpha']
        if tuple(color[:3]) != (1, 1, 1):
            tint = nt.nodes.new('ShaderNodeMix')
            tint.data_type = 'RGBA'
            tint.blend_type = 'MULTIPLY'
            tint.inputs['Factor'].default_value = 1.0
            nt.links.new(albedo, tint.inputs['A'])
            tint.inputs['B'].default_value = color
            albedo = tint.outputs['Result']
    else:
        rgb = nt.nodes.new('ShaderNodeRGB')
        rgb.outputs[0].default_value = color
        albedo, alpha = rgb.outputs[0], None
    if flat:
        lit = albedo
    else:
        geo = nt.nodes.new('ShaderNodeNewGeometry')
        dot = nt.nodes.new('ShaderNodeVectorMath')
        dot.operation = 'DOT_PRODUCT'
        nt.links.new(geo.outputs['Normal'], dot.inputs[0])
        dot.inputs[1].default_value = LIGHT
        ramp = nt.nodes.new('ShaderNodeValToRGB')
        ramp.color_ramp.interpolation = 'LINEAR'
        ramp.color_ramp.elements[0].position = 0.0
        ramp.color_ramp.elements[1].position = 0.06
        nt.links.new(dot.outputs['Value'], ramp.inputs['Fac'])
        shade_mul = nt.nodes.new('ShaderNodeMix')
        shade_mul.data_type = 'RGBA'
        shade_mul.blend_type = 'MULTIPLY'
        shade_mul.inputs['Factor'].default_value = 1.0
        nt.links.new(albedo, shade_mul.inputs['A'])
        shade_mul.inputs['B'].default_value = (*shade, 1)
        mix = nt.nodes.new('ShaderNodeMix')
        mix.data_type = 'RGBA'
        nt.links.new(ramp.outputs['Color'], mix.inputs['Factor'])
        nt.links.new(shade_mul.outputs['Result'], mix.inputs['A'])
        nt.links.new(albedo, mix.inputs['B'])
        lit = mix.outputs['Result']
    nt.links.new(lit, emit.inputs['Color'])
    if alpha is not None and alpha_clip is not None:
        clip = nt.nodes.new('ShaderNodeMath')
        clip.operation = 'GREATER_THAN' if alpha_clip > 0 else 'MULTIPLY'
        clip.inputs[1].default_value = alpha_clip if alpha_clip > 0 else 1.0
        nt.links.new(alpha, clip.inputs[0])
        transp = nt.nodes.new('ShaderNodeBsdfTransparent')
        mixs = nt.nodes.new('ShaderNodeMixShader')
        nt.links.new(clip.outputs[0], mixs.inputs['Fac'])
        nt.links.new(transp.outputs[0], mixs.inputs[1])
        nt.links.new(emit.outputs[0], mixs.inputs[2])
        nt.links.new(mixs.outputs[0], out.inputs['Surface'])
    else:
        nt.links.new(emit.outputs[0], out.inputs['Surface'])
    return mat


def outline_material(color=(0.16, 0.1, 0.1)):
    mat = bpy.data.materials.get('__outline') or bpy.data.materials.new('__outline')
    mat.use_nodes = True
    nt = mat.node_tree
    nt.nodes.clear()
    out = nt.nodes.new('ShaderNodeOutputMaterial')
    geo = nt.nodes.new('ShaderNodeNewGeometry')
    emit = nt.nodes.new('ShaderNodeEmission')
    emit.inputs['Color'].default_value = (*color, 1)
    transp = nt.nodes.new('ShaderNodeBsdfTransparent')
    mix = nt.nodes.new('ShaderNodeMixShader')
    nt.links.new(geo.outputs['Backfacing'], mix.inputs['Fac'])
    nt.links.new(emit.outputs[0], mix.inputs[1])
    nt.links.new(transp.outputs[0], mix.inputs[2])
    nt.links.new(mix.outputs[0], out.inputs['Surface'])
    return mat


def add_outline(obj, thickness=0.0018):
    mat = outline_material()
    obj.data.materials.append(mat)
    mod = obj.modifiers.new('outline', 'SOLIDIFY')
    mod.thickness = thickness
    mod.offset = 1.0
    mod.use_flip_normals = True
    mod.use_rim = False
    mod.material_offset = len(obj.data.materials) - 1
    mod.material_offset_rim = len(obj.data.materials) - 1


def scene(res, samples=4, background=(0.62, 0.7, 0.78)):
    sc = bpy.context.scene
    sc.render.engine = 'CYCLES'
    sc.cycles.device = 'CPU'
    sc.cycles.samples = samples
    sc.cycles.use_denoising = False
    sc.cycles.max_bounces = 0
    sc.cycles.transparent_max_bounces = 24
    sc.render.resolution_x, sc.render.resolution_y = res
    sc.view_settings.view_transform = 'Standard'
    sc.view_settings.look = 'None'
    sc.render.filter_size = 1.2
    world = bpy.data.worlds.get('cel') or bpy.data.worlds.new('cel')
    world.use_nodes = True
    bg = world.node_tree.nodes['Background']
    bg.inputs['Color'].default_value = (*background, 1)
    bg.inputs['Strength'].default_value = 1.0
    sc.world = world


def camera(view, height, centre_x=0.0):
    sc = bpy.context.scene
    yaw, h, dist, lens, tilt = VIEWS[view]
    cam = sc.camera
    if cam is None:
        cam = bpy.data.objects.new('cam', bpy.data.cameras.new('cam'))
        sc.collection.objects.link(cam)
        sc.camera = cam
    cam.data.lens = lens
    target = Vector((centre_x, 0, height * h))
    d = height * dist * lens / 34
    a = math.radians(yaw)
    cam.location = target + Vector((math.sin(a) * d * math.cos(tilt), -math.cos(a) * d * math.cos(tilt), d * math.sin(tilt)))
    cam.rotation_euler = (target - cam.location).to_track_quat('-Z', 'Y').to_euler()


def render(prefix, height, views, res=(600, 1000), samples=4):
    scene(res, samples)
    paths = []
    for v in views:
        camera(v, height)
        bpy.context.scene.render.filepath = f'{prefix}_{v}.png'
        bpy.ops.render.render(write_still=True)
        paths.append(bpy.context.scene.render.filepath)
    return paths


def celify(objects, alpha_names=(), outline=True, shade_for=None, blend_names=()):
    for obj in objects:
        if obj.type != 'MESH':
            continue
        for i, mat in enumerate(obj.data.materials):
            if mat is None or mat.name == '__outline':
                continue
            img = _image_of(mat)
            clip = 0.5 if any(k in mat.name for k in alpha_names) else None
            if any(k in mat.name for k in blend_names):
                clip = 0.0
            shade = shade_for(mat.name) if shade_for else (0.72, 0.62, 0.78)
            obj.data.materials[i] = cel_material(mat.name + '_cel', img, _base_color(mat), shade, clip)
        if outline:
            add_outline(obj)
