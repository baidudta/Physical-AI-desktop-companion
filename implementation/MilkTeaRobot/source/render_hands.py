"""Run with the saved project open: blender -b MilkTeaRobot.blend --python source/render_hands.py."""
from pathlib import Path

import bpy
from mathutils import Vector

scene = bpy.context.scene
camera = scene.camera
camera.location = (0, -650, 143)
camera.rotation_euler = (Vector((0, -73, 119)) - camera.location).to_track_quat('-Z', 'Y').to_euler()
camera.data.ortho_scale = 181
scene.render.resolution_x = 1200
scene.render.resolution_y = 650
scene.cycles.samples = 36
scene.render.filepath = str(Path(__file__).resolve().parents[1] / 'preview' / 'hands.png')
bpy.ops.render.render(write_still=True)
