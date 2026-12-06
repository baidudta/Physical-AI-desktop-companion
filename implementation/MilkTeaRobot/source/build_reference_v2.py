"""Reference faithful rounded cup, fixed hugging hands, continuous SG90 mounts.
Blender 5.x; mm. Reuses low-level mesh helpers, no external dependencies.
"""
from pathlib import Path
exec(Path(__file__).with_name('build_model.py').read_text(encoding='utf-8').split('def envelope(')[0])
from mathutils import Vector

def srgb(v):return ((v/255+.055)/1.055)**2.4 if v/255>.04045 else v/255/12.92
def color(m,rgb):
    c=tuple(srgb(v) for v in rgb);m.diffuse_color=(*c,1)
    m.node_tree.nodes['Principled BSDF'].inputs['Base Color'].default_value=(*c,1)
color(yellow,(245,196,64));color(cream,(228,215,176));color(dark,(75,71,60))
screen_w=P['screen_outer_w'];screen_h=P['screen_outer_h']
visible_w=P['screen_visible_w_assumed'];visible_h=P['screen_visible_h_assumed']
profile=[(46,48,44),(48,56,50),(53,64,57),(63,72,65),(79,78,71),(100,81,74),(128,80,74),(157,79,73),(190,78,72),(215,78,72),(218,77.5,71.5)]
def seal_smooth(o,voxel=.55):
    bpy.context.view_layer.objects.active=o
    m=o.modifiers.new('Solid continuous sculpt','REMESH');m.mode='VOXEL';m.voxel_size=voxel
    bpy.ops.object.modifier_apply(modifier=m.name)
    m=o.modifiers.new('Polish','SMOOTH');m.factor=.7;m.iterations=3;bpy.ops.object.modifier_apply(modifier=m.name)
    return o
def radii(z):
    for i in range(len(profile)-1):
        a,b=profile[i:i+2]
        if z<=b[0]:
            span=b[0]-a[0];t=max(0,min(1,(z-a[0])/span))
            def slope(j,k):
                if j==0 or j==len(profile)-1:return 0
                lo,mid,hi=profile[j-1:j+2]
                l=(mid[k]-lo[k])/(mid[0]-lo[0]);r=(hi[k]-mid[k])/(hi[0]-mid[0])
                return 2*l*r/(l+r) if l*r>0 else 0
            return tuple((2*t**3-3*t*t+1)*a[k]+(t**3-2*t*t+t)*span*slope(i,k)+(-2*t**3+3*t*t)*b[k]+(t**3-t*t)*span*slope(i+1,k) for k in (1,2))
    return profile[-1][1:]
def skin_y(x,z):
    rx,ry=radii(z);return -ry*math.sqrt(max(.001,1-(x/rx)**2))
def lathe(name,inside=False):
    zs=[46+i*(172/100) for i in range(101)] if not inside else [50+i*(171/100) for i in range(101)]
    verts=[];N=128
    for z in zs:
        rx,ry=radii(z)
        if inside:rx-=3.2;ry-=3.2
        for i in range(N):
            t=2*math.pi*i/N;verts.append((rx*math.cos(t),ry*math.sin(t),z))
    faces=[]
    for j in range(len(zs)-1):
        for i in range(N):faces.append((j*N+i,j*N+(i+1)%N,(j+1)*N+(i+1)%N,(j+1)*N+i))
    faces.extend([tuple(reversed(range(N))),tuple((len(zs)-1)*N+i for i in range(N))])
    mesh=bpy.data.meshes.new(name);mesh.from_pydata(verts,[],faces);mesh.update()
    ob=bpy.data.objects.new(name,mesh);scene.collection.objects.link(ob);finish(ob,name,yellow);return ob
shell=lathe('01_Rounded_cup_open_top');boolean(shell,lathe('interior',True))
# Only the display area is planar; main cup retains the reference round silhouette.
plate=box('Flush yellow display land',(0,-70.35,164),(screen_w+4,3.4,screen_h+4),yellow,1.1)
join(shell,plate)
cutbox(shell,(0,-72,164),(screen_w+.8,20,screen_h+.8))
for x in (-34,34):
    for y in (-24,24):
        st=cyl('Chassis pillar',(x,y,53),4.5,12,material=yellow);join(shell,st)
        hole(shell,(x,y,52),1.6,26)
for x in (-52,52):
    for y in (-40,40):
        # At Z=78 the inner/outer walls at Y=40 are about X=60/64 mm.
        side=1 if x>0 else -1
        rib=box('Tray support shelf',(side*56.5,y,77),(15,10,8),yellow,1)
        trim=lathe('Outer trim');trim.scale=(.992,.992,1)
        boolean(rib,trim,'INTERSECT');join(shell,rib)
        st=cyl('Tray pillar',(x,y,83),4,15,material=yellow);join(shell,st)
        hole(shell,(x,y,85),1.45,20)
# Tiny camera port near top and microphone below face.
hole(shell,(0,-71,199),4.1,18,'Y')
for x in (-3,0,3):hole(shell,(x,-73,137),.8,15,'Y')
cutbox(shell,(0,70,70),(20,15,10))
for x in (-20,-10,0,10,20):cutbox(shell,(x,71,185),(3,15,15))
addpart(shell,note='Rounded yellow cup, open top, 3.2 mm nominal radial wall; local planar display land.')

bezel=box('02_Flush_yellow_screen_bezel',(0,-72.75,164),(screen_w+3,1.4,screen_h+3),yellow,.6)
cutbox(bezel,(0,-73.2,164),(visible_w,12,visible_h))
addpart(bezel,note='Same yellow as body; tape/adhesive install, no visible screw heads; screen opening provisional.')
for s in (-1,1):
    rail=box('03_Screen_clip_'+str(s),(s*23.4,-65,164),(3.6,9,37),yellow,.7)
    cutbox(rail,(s*22.3,-66.3,164),(2.8,6.8,33))
    addpart(rail,note='Glue clip to inside shell; foam shim to actual display thickness.')

# Larger oval handle, matching high shoulder and low return of the reference.
points=[(74+39*math.sin(i*math.pi/24),7,139+53*math.cos(i*math.pi/24)) for i in range(25)]
handle=tube('04_Fixed_oval_cup_handle',points,9.5,yellow)
seal_smooth(handle)
boolean(handle,lathe('Handle seating surface'))
seal_smooth(handle)
addpart(handle,note='Fixed glue attachment to cup at upper and lower returns; not load rated.')

# Cream oval hugs the curved front of the rounded cup, rather than a flat badge.
vs=[];fs=[];N=128;R=18
for back in (False,True):
    for j in range(R+1):
        rr=.001 if j==0 else j/R
        for i in range(N):
            t=2*math.pi*i/N;x=60*rr*math.cos(t);z=103+40*rr*math.sin(t)
            y=skin_y(x,z)-(.3 if back else 2.5)
            vs.append((x,y,z))
for side in (0,1):
    off=side*(R+1)*N
    for j in range(R):
        for i in range(N):
            face=(off+j*N+i,off+j*N+(i+1)%N,off+(j+1)*N+(i+1)%N,off+(j+1)*N+i)
            fs.append(face if side==0 else tuple(reversed(face)))
    cap=tuple(off+i for i in range(N));fs.append(tuple(reversed(cap)) if side==0 else cap)
for i in range(N):fs.append((R*N+i,R*N+(i+1)%N,(R+1)*N+R*N+(i+1)%N,(R+1)*N+R*N+i))
mesh=bpy.data.meshes.new('Curved belly');mesh.from_pydata(vs,[],fs);mesh.update()
belly=bpy.data.objects.new('06_Curved_cream_belly',mesh);scene.collection.objects.link(belly);finish(belly,belly.name,cream)
# Recalculate normals for this closed parametric patch.
bpy.ops.object.select_all(action='DESELECT');belly.select_set(True);bpy.context.view_layer.objects.active=belly
bpy.ops.object.mode_set(mode='EDIT');bpy.ops.mesh.select_all(action='SELECT');bpy.ops.mesh.normals_make_consistent(inside=False);bpy.ops.object.mode_set(mode='OBJECT')
addpart(belly,note='Curved ivory belly matches round cup; glue attachment.')

def sculpt_sweep(name, stations):
    """Capped, tapered solid with a rounded surface and a shared vertex at each tip."""
    stations=[(Vector(co),radius) for co,radius in stations]
    rows=[]
    for i in range(len(stations)-1):
        a,ra=stations[i];b,rb=stations[i+1]
        p=stations[max(0,i-1)][0];q=stations[min(i+2,len(stations)-1)][0]
        for j in range(12):
            t=j/12
            c=.5*((2*a)+(-p+b)*t+(2*p-5*a+4*b-q)*t*t+(-p+3*a-3*b+q)*t*t*t)
            rows.append((c,ra*(1-t)+rb*t))
    rows.append(stations[-1]);N=32;vs=[];fs=[]
    for i,(co,r) in enumerate(rows):
        axis=(rows[min(i+1,len(rows)-1)][0]-rows[max(0,i-1)][0]).normalized()
        u=axis.cross(Vector((0,1,0))).normalized();v=axis.cross(u)
        for j in range(N):
            angle=2*math.pi*j/N;vs.append(co+r*(math.cos(angle)*u+math.sin(angle)*v))
        if i:
            for j in range(N):fs.append(((i-1)*N+j,(i-1)*N+(j+1)%N,i*N+(j+1)%N,i*N+j))
    for row,sign in [(0,-1),(len(rows)-1,1)]:
        co,r=rows[row];other=rows[row-sign][0];axis=(co-other).normalized()
        pole=len(vs);vs.append(co+axis*r)
        for j in range(N):
            f=(row*N+j,row*N+(j+1)%N,pole);fs.append(f if sign==1 else tuple(reversed(f)))
    mesh=bpy.data.meshes.new(name);mesh.from_pydata(vs,[],fs);mesh.update()
    ob=bpy.data.objects.new(name,mesh);scene.collection.objects.link(ob);return finish(ob,name,yellow)

for s,label in ((-1,'left'),(1,'right')):
    lift=1.3 if s<0 else 0
    def hand_point(x,y,z):return (s*x,y,z+lift)
    def sweep(name, coords):return sculpt_sweep(name,[(hand_point(x,y,z),r) for x,y,z,r in coords])
    def slim_hand_sweep(name, coords):
        return sweep(name,[(23+(x-23)*.88,-79+(y+79)*.8,105+(z-105)*.86,r*.78) for x,y,z,r in coords])
    arm=sweep('05_Fixed_hugging_arm_'+label,[(65,-37,136,10.8),(70,-49,121,11.8),(60,-65,106,11.3),(44,-74,104,9.5),(31,-78,105,7.4)])
    join(arm,sphere('Palm lying on belly',hand_point(23,-79,105),(10.9,5.4,11.8),yellow))
    # The fingers spread slightly, trace the belly, then curl in at the fingertips.
    for z,tip_x,tip_z,radius in [(114,8,114,3.25),(108,5,107,3.45),(102,6.5,100,3.2),(96,11,94,2.95)]:
        finger=slim_hand_sweep('Curving finger',[(22,-80,z,radius+.7),(14,-83,z+.5,radius),(tip_x,-82,tip_z,radius*.87)])
        join(arm,finger)
    thumb=slim_hand_sweep('Low inward thumb',[(25,-80,112,4.9),(21,-82,119,4.4),(15,-81,121,3.65)])
    join(arm,thumb)
    bpy.context.view_layer.update()
    if arm.dimensions.x < 60 or arm.dimensions.z < 40:
        raise RuntimeError(f'Incomplete arm after union: {arm.name}: {arm.dimensions[:]}')
    tool=lathe('Recessed arm seating surface');tool.scale=(.987,.987,1);bpy.context.view_layer.update()
    boolean(arm,tool);seal_smooth(arm,.55)
    # Voxel smoothing can leave tiny detached interior fragments at the wrist seam.
    import bmesh
    bm=bmesh.new();bm.from_mesh(arm.data)
    remaining=set(bm.verts);fragments=[]
    while remaining:
        stack=[remaining.pop()];component=[]
        while stack:
            vertex=stack.pop();component.append(vertex)
            for edge in vertex.link_edges:
                other=edge.other_vert(vertex)
                if other in remaining:remaining.remove(other);stack.append(other)
        fragments.append(component)
    fragments.sort(key=len,reverse=True)
    for fragment in fragments[1:]:
        if len(fragment)>32:raise RuntimeError('Detached hand geometry requires inspection')
        bmesh.ops.delete(bm,geom=fragment,context='VERTS')
    bm.to_mesh(arm.data);bm.free();arm.data.update()
    bpy.context.view_layer.update()
    if arm.dimensions.x < 60 or arm.dimensions.z < 40:
        raise RuntimeError(f'Incomplete arm after trimming: {arm.name}: {arm.dimensions[:]}')
    addpart(arm,note='One yellow fixed arm and hand, with four inward-curving fingers and a low thumb.')

# Continuous rotation SG90 body held side-on, with output axis pointing outward.
chassis=cyl('07_SG90_continuous_chassis',(0,0,44.5),57,3,material=dark,vertices=96)
for x in (-34,34):
    for y in (-24,24):hole(chassis,(x,y,44.5),1.7,15)
for s in (-1,1):
    bracket=box('Servo bracket',(s*58.5,0,36),(24,35,20),dark,1)
    cutbox(bracket,(s*59.8,0,34),(27,P['servo_body_length_assumed']+.8,25))
    join(chassis,bracket)
    for y in (-P['servo_mount_pitch_assumed']/2,P['servo_mount_pitch_assumed']/2):hole(chassis,(s*58,y,35),1.2,30)
for x in (-30,30):cutbox(chassis,(x,-39,44),(10,10,15))
hole(chassis,(0,45,44),1.7,12)
addpart(chassis,note='Side-on SG90 continuous servo cradle; assumed body 23x12.5x24, ear pitch 28; verify sample.')
for s,label in ((-1,'left'),(1,'right')):
    clamp=box('08_SG90_retainer_'+label,(s*58,0,24),(20,35,3),dark,1)
    for y in (-P['servo_mount_pitch_assumed']/2,P['servo_mount_pitch_assumed']/2):hole(clamp,(s*58,y,24),1.2,12)
    addpart(clamp,note='Removable servo retention strap; M2 screws, foam packing to fit actual unit.')
    wx=s*79;wz=28
    wheel=cyl('09_SG90_horn_wheel_'+label,(wx,0,wz),28,14,'X',dark,96)
    # Stock servo horn is seated on the inner face; no printed micro spline.
    recess=cyl('Horn seat',(wx-s*5,0,wz),10.5,5,'X');boolean(wheel,recess)
    hole(wheel,(wx,0,wz),2.1,30,'X')
    for z in (wz-7,wz+7):hole(wheel,(wx,0,z),1.1,30,'X')
    addpart(wheel,note='Printed wheel bolted to stock horn; horn pilot/screw dimensions provisional. No printed spline.')

skid=cyl('10_Rear_hidden_skid',(0,45,24),5,38,material=dark)
join(skid,sphere('Skid foot',(0,45,5),(9,10,5),dark));hole(skid,(0,45,25),1.7,60)
addpart(skid,note='Rear third contact, PTFE foot; measure stable loaded centre of gravity before driving.')
tray=box('11_Removable_electronics_tray',(0,0,92),(112,90,3),cream,2)
for x in (-52,52):
    for y in (-40,40):hole(tray,(x,y,92),1.7,15)
for x in (-35,0,35):
    for y in (-30,30):cutbox(tray,(x,y,92),(10,3,10))
addpart(tray,note='100x80 breadboard mounting with ties; bottom battery compartment.')
battery=box('12_Battery_cradle',(0,15,55),(74,29,4),dark,1)
for y in (2.5,27.5):join(battery,box('Rail',(0,y,60),(72,4,10),dark,1))
for x in (-35,35):join(battery,box('Stop',(x,15,60),(4,25,10),dark,1))
for x in (-23,23):
    for y in (5,25):cutbox(battery,(x,y,55),(4,7,12))
addpart(battery,note='Battery holder/strap envelope; confirm protected cell holder size.')
cam=box('13_Camera_clip',(0,-62,199),(22,3,18),dark,1);cutbox(cam,(0,-62,199),(10,10,10));addpart(cam,note='Glue/tape camera mount; actual module dimensions unknown.')

def preview(o):o['printable']=False;previews.append(o);return o
preview(box('PREVIEW_existing_screen',(0,-68.9,164),(screen_w,P['screen_module_depth_assumed'],screen_h),green,.4))
# The face is one planar texture on one physical display. Source features are traced from user's image.
face=bpy.data.materials.new('Original reference laugh on one display');face.use_nodes=True
nodes=face.node_tree.nodes;bs=nodes.get('Principled BSDF');tex=nodes.new('ShaderNodeTexImage')
tex.image=bpy.data.images.load(str(ROOT/'source/laugh_face.png'));tex.image.pack()
face.node_tree.links.new(tex.outputs['Color'],bs.inputs['Base Color']);bs.inputs['Roughness'].default_value=.65
face.node_tree.links.new(tex.outputs['Color'],bs.inputs['Emission Color']);bs.inputs['Emission Strength'].default_value=.25
mesh=bpy.data.meshes.new('Flat screen')
mesh.from_pydata([(x,-73.5,164+z) for x,z in [(-visible_w/2,-visible_h/2),(visible_w/2,-visible_h/2),(visible_w/2,visible_h/2),(-visible_w/2,visible_h/2)]],[],[(0,1,2,3)])
mesh.uv_layers.new()
for loop,uv in zip(mesh.uv_layers.active.data,[(0,0),(1,0),(1,1),(0,1)]):loop.uv=uv
ob=bpy.data.objects.new('PREVIEW_reference_laugh_SINGLE_SCREEN',mesh);scene.collection.objects.link(ob);ob.data.materials.append(face);preview(ob)
preview(cyl('PREVIEW_camera_lens',(0,-72,199),3.8,1,'Y',black))
preview(box('PREVIEW_100x80_breadboards',(0,0,98),(100,80,8),cream,1))
preview(box('PREVIEW_controller_ENVELOPE',(0,0,110),(65,40,10),green,1))
preview(cyl('PREVIEW_18650',(0,15,66),9.5,66,'X',green))
for s in (-1,1):preview(box('PREVIEW_360_SG90',(s*59,0,32),(P['servo_body_height_assumed'],P['servo_body_length_assumed'],P['servo_body_width_assumed']),metal,1))

# Reuse independent validation/export/render code, with new camera and color handling.
tail=Path(__file__).with_name('build_model.py').read_text(encoding='utf-8').split('def evaluated_mesh(o):')[1]
tail='def evaluated_mesh(o):'+tail
start=tail.index('for o in parts+previews:\n    # Boolean')
end=tail.index('# Export assembly',start)
tail=tail[:start]+'''for o in parts:
    base=yellow if o.name.startswith(('01','02','03','04','05')) else cream if o.name.startswith(('06','11')) else dark
    o.data.materials.clear();o.data.materials.append(base)
    if o.name.startswith('01'):o.data.materials.append(cream)
    for poly in o.data.polygons:
        poly.use_smooth=True;poly.material_index=0
        center=o.matrix_world@poly.center
        if o.name.startswith('01') and center.z>211 and (poly.normal.z>.5 or poly.normal.x*center.x+poly.normal.y*center.y<0):poly.material_index=1
        if o.name.startswith(('02','03','07','08','11','12','13')) and max(abs(poly.normal.x),abs(poly.normal.y),abs(poly.normal.z))>.999:poly.use_smooth=False

'''+tail[end:]
tail=tail.replace('(335,-520,335)','(215,-650,292)').replace('(15,0,107)','(13,0,115)').replace('data.ortho_scale=335','data.ortho_scale=290')
tail=tail.replace("scene.cycles.samples=P['render_samples']","scene.cycles.samples=40")
tail=tail.replace("scene.view_settings.view_transform='AgX'","scene.view_settings.view_transform='AgX';scene.view_settings.look='AgX - Medium High Contrast'")
tail=tail.replace("bpy.ops.wm.save_as_mainfile(filepath=str(ROOT/'MilkTeaRobot.blend'))","bpy.context.preferences.filepaths.save_version=0\nbpy.ops.wm.save_as_mainfile(filepath=str(ROOT/'MilkTeaRobot.blend'))")
tail=tail.replace("bpy.ops.export_scene.gltf(filepath=str(ROOT/'MilkTeaRobot.glb'),export_format='GLB',use_selection=True)","saved_transforms=[(o,o.location.copy(),o.scale.copy()) for o in parts+previews]\nfor o,loc,scale in saved_transforms:o.location=loc*.001;o.scale=scale*.001\nbpy.ops.export_scene.gltf(filepath=str(ROOT/'MilkTeaRobot.glb'),export_format='GLB',use_selection=True)\nfor o,loc,scale in saved_transforms:o.location=loc;o.scale=scale\nbpy.context.view_layer.update()")
exec(tail)
