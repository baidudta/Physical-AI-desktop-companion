import bpy
from mathutils import Vector
from pathlib import Path
root=Path(__file__).resolve().parents[1]/'PrintPackage_v4_TwoScrews/02_Previews'
scene=bpy.context.scene
for o in bpy.data.objects:
 if o.name.startswith('REF_'):o.hide_render=True
world=scene.world;world.use_nodes=True;world.node_tree.nodes['Background'].inputs[0].default_value=(.65,.69,.75,1);world.node_tree.nodes['Background'].inputs[1].default_value=.5
mat=bpy.data.materials.new('Studio beige');mat.diffuse_color=(.72,.68,.6,1)
bpy.ops.mesh.primitive_cube_add(size=1,location=(0,0,-3));ground=bpy.context.object;ground.dimensions=(5000,5000,4);ground.data.materials.append(mat)
for name,pos,power,size in [('Key',(-250,-300,400),1300000,240),('Fill',(240,-100,300),650000,220)]:
 d=bpy.data.lights.new(name,'AREA');d.energy=power;d.size=size;o=bpy.data.objects.new(name,d);scene.collection.objects.link(o);o.location=pos;o.rotation_euler=(Vector((0,0,100))-o.location).to_track_quat('-Z','Y').to_euler()
d=bpy.data.cameras.new('Render camera');cam=bpy.data.objects.new('Render camera',d);scene.collection.objects.link(cam);scene.camera=cam;d.type='ORTHO';d.ortho_scale=285
scene.render.engine='CYCLES';scene.cycles.samples=28;scene.cycles.use_denoising=True;scene.render.resolution_x=1200;scene.render.resolution_y=1200;scene.view_settings.view_transform='AgX'
for filename,pos,target in [('assembled.png',(220,-650,290),(10,0,113)),('open_top.png',(260,-390,445),(0,0,118))]:
 cam.location=pos;cam.rotation_euler=(Vector(target)-cam.location).to_track_quat('-Z','Y').to_euler();scene.render.filepath=str(root/filename);bpy.ops.render.render(write_still=True)
