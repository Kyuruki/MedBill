import bpy, sys, math
from mathutils import Vector
a = sys.argv[sys.argv.index("--") + 1:]
bill, phone, out, res, samples = a[0], a[1], a[2], int(a[3]), int(a[4])
bpy.ops.wm.read_factory_settings(use_empty=True)
sc = bpy.context.scene
sc.render.engine = "CYCLES"
pr = bpy.context.preferences.addons["cycles"].preferences
for dev in ("OPTIX", "CUDA"):
    try:
        pr.compute_device_type = dev; break
    except TypeError:
        pass
pr.get_devices()
for d in pr.devices: d.use = True
sc.cycles.device = "GPU"; sc.cycles.samples = samples; sc.cycles.use_denoising = True
sc.render.resolution_x = res; sc.render.resolution_y = int(res * 0.75)
sc.render.film_transparent = True
sc.render.image_settings.color_mode = "RGBA"
sc.view_settings.view_transform = "Standard"; sc.view_settings.look = "None"

def mat(name, color=None, img=None, rough=0.5, emit=0.0):
    m = bpy.data.materials.new(name); m.use_nodes = True
    nt = m.node_tree; b = next(n for n in nt.nodes if n.type == "BSDF_PRINCIPLED")
    b.inputs["Roughness"].default_value = rough
    if img:
        t = nt.nodes.new("ShaderNodeTexImage"); t.image = bpy.data.images.load(img)
        t.interpolation = "Cubic"
        if not emit:
            nt.links.new(t.outputs["Color"], b.inputs["Base Color"])
        else:
            b.inputs["Base Color"].default_value = (0, 0, 0, 1)
            b.inputs["Specular IOR Level"].default_value = 0.15
            nt.links.new(t.outputs["Color"], b.inputs["Emission Color"])
            b.inputs["Emission Strength"].default_value = emit
    else:
        b.inputs["Base Color"].default_value = (*color, 1)
    return m

# Shadow catcher floor: the page itself becomes the desk.
bpy.ops.mesh.primitive_plane_add(size=4, location=(0, 0, -0.004))
bpy.context.object.is_shadow_catcher = True

# The bill: A4-ish sheet with a gentle curl.
bpy.ops.mesh.primitive_plane_add(size=1, location=(-0.02, 0.0, 0.003))
p = bpy.context.object; p.scale = (0.21, 0.28, 1); p.rotation_euler.z = math.radians(-7)
bpy.ops.object.transform_apply(scale=True)
bpy.ops.object.mode_set(mode="EDIT"); bpy.ops.mesh.subdivide(number_cuts=40); bpy.ops.object.mode_set(mode="OBJECT")
for v in p.data.vertices:
    x = v.co.x / 0.105
    v.co.z = 0.006 * max(0, x - 0.4) ** 2 + 0.0015 * math.sin(v.co.y * 16)
bpy.ops.object.shade_smooth()
p.data.materials.append(mat("Bill", img=bill, rough=0.85))

# Phone, resting on the right edge of the bill.
bpy.ops.mesh.primitive_cube_add(size=1, location=(0.135, -0.06, 0.012))
ph = bpy.context.object; ph.scale = (0.074, 0.158, 0.008); ph.rotation_euler.z = math.radians(9)
bv = ph.modifiers.new("b", "BEVEL"); bv.width = 0.009; bv.segments = 10; bv.limit_method = "NONE"
ph.data.materials.append(mat("Body", color=(0.012, 0.03, 0.028), rough=0.25))
bpy.ops.object.shade_smooth()
bpy.ops.mesh.primitive_plane_add(size=1, location=(0.135, -0.06, 0.01605))
sc_ = bpy.context.object; sc_.scale = (0.066, 0.143, 1); sc_.rotation_euler.z = math.radians(9)
sc_.data.materials.append(mat("Screen", img=phone, rough=0.12, emit=1.0))

# Highlighter, lying across the lower-left of the bill.
def cyl(r, d, loc, col, rough):
    bpy.ops.mesh.primitive_cylinder_add(radius=r, depth=d, location=loc, vertices=48)
    o = bpy.context.object; o.rotation_euler = (math.radians(90), 0, math.radians(58))
    bv = o.modifiers.new("b", "BEVEL"); bv.width = 0.0015; bv.segments = 4
    bpy.ops.object.shade_smooth(); o.data.materials.append(mat("m", color=col, rough=rough)); return o
dirv = Vector((math.cos(math.radians(58 + 90)), math.sin(math.radians(58 + 90)), 0))
base = Vector((-0.075, -0.125, 0.0105))
cyl(0.0095, 0.105, base, (0.95, 0.78, 0.04), 0.35)
cyl(0.0102, 0.038, base + dirv * 0.072, (0.006, 0.11, 0.095), 0.3)

# Light: a big soft key from upper left, a little fill from the world.
bpy.ops.object.light_add(type="AREA", location=(-0.35, -0.25, 0.75))
k = bpy.context.object; k.data.size = 0.9; k.data.energy = 18
k.rotation_euler = (Vector((0, 0, 0)) - k.location).to_track_quat("-Z", "Y").to_euler()
w = bpy.data.worlds.new("W"); sc.world = w; w.use_nodes = True
w.node_tree.nodes["Background"].inputs["Strength"].default_value = 0.3

bpy.ops.object.camera_add(location=(0.04, -0.33, 0.44))
cam = bpy.context.object; sc.camera = cam; cam.data.lens = 46
cam.rotation_euler = (Vector((0.03, -0.03, 0)) - cam.location).to_track_quat("-Z", "Y").to_euler()
sc.render.filepath = out
bpy.ops.render.render(write_still=True)
print("RENDERED", out)
