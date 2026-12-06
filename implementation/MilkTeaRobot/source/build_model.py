"""Run with Blender 5.x: blender -b --factory-startup --python build_model.py.
Geometry coordinates and STL coordinates are millimetres. No third-party modules.
All unknown hardware dimensions are explicitly marked assumed in parameters.json.
"""
import bpy, math, json, struct, sys
from pathlib import Path
from mathutils import Vector
from collections import Counter

ROOT = Path(__file__).resolve().parents[1]
P = json.loads((ROOT/'source/parameters.json').read_text(encoding='utf-8'))
for name in ('print','preview','docs'): (ROOT/name).mkdir(exist_ok=True)
bpy.ops.object.select_all(action='SELECT'); bpy.ops.object.delete(use_global=False)
scene=bpy.context.scene
scene.unit_settings.system='METRIC'; scene.unit_settings.scale_length=0.001
scene.unit_settings.length_unit='MILLIMETERS'

def mat(name, color, rough=.4, metallic=0):
    m=bpy.data.materials.new(name); m.diffuse_color=(*color,1); m.use_nodes=True
    bs=m.node_tree.nodes.get('Principled BSDF'); bs.inputs['Base Color'].default_value=(*color,1)
    bs.inputs['Roughness'].default_value=rough; bs.inputs['Metallic'].default_value=metallic
    return m
yellow=mat('Warm custard / yellow PLA',(0.93,.64,.12),.3)
cream=mat('Milk cream / ivory PLA',(.96,.87,.64),.42)
dark=mat('Cocoa / wheel & gloves',(.105,.077,.055),.48)
black=mat('Display glass',(.009,.016,.022),.22)
metal=mat('Hardware preview only',(.32,.36,.40),.3,.65)
green=mat('Board envelope preview only',(.05,.32,.18))
blue=mat('Screen emission',(.15,.85,.92))
bs=blue.node_tree.nodes.get('Principled BSDF');bs.inputs['Emission Color'].default_value=(.1,.8,.9,1);bs.inputs['Emission Strength'].default_value=2
parts=[]; previews=[]

def finish(o,name,material=yellow):
    o.name=name
    if material:o.data.materials.append(material)
    return o
def box(name,loc,size,material=None,bevel=0):
    bpy.ops.mesh.primitive_cube_add(size=1,location=loc);o=bpy.context.object;o.dimensions=size
    bpy.ops.object.transform_apply(location=False,rotation=False,scale=True)
    if bevel:
        m=o.modifiers.new('Soft printable edges','BEVEL');m.width=bevel;m.segments=3
        bpy.context.view_layer.objects.active=o;bpy.ops.object.modifier_apply(modifier=m.name)
    return finish(o,name,material)
def cyl(name,loc,r,depth,axis='Z',material=None,vertices=64):
    bpy.ops.mesh.primitive_cylinder_add(vertices=vertices,radius=r,depth=depth,location=loc)
    o=bpy.context.object
    if axis=='X':o.rotation_euler[1]=math.pi/2
    if axis=='Y':o.rotation_euler[0]=math.pi/2
    bpy.ops.object.transform_apply(location=False,rotation=True,scale=True)
    return finish(o,name,material)
def sphere(name,loc,scale,material=None):
    bpy.ops.mesh.primitive_uv_sphere_add(segments=48,ring_count=24,location=loc)
    o=bpy.context.object;o.scale=scale;bpy.ops.object.transform_apply(location=False,rotation=False,scale=True)
    return finish(o,name,material)
def boolean(a,b,op='DIFFERENCE'):
    bpy.context.view_layer.objects.active=a
    m=a.modifiers.new(op,'BOOLEAN');m.operation=op;m.solver='EXACT';m.object=b
    bpy.ops.object.modifier_apply(modifier=m.name);bpy.data.objects.remove(b,do_unlink=True)
    return a
def cutbox(a,loc,size):return boolean(a,box('tool',loc,size))
def hole(a,loc,r,depth,axis='Z'):return boolean(a,cyl('tool',loc,r,depth,axis))
def join(a,b):return boolean(a,b,'UNION')
def tube(name,points,r,material):
    bpy.ops.object.select_all(action='DESELECT')
    curve=bpy.data.curves.new(name,'CURVE');curve.dimensions='3D';curve.resolution_u=16
    curve.bevel_depth=r;curve.bevel_resolution=5;curve.use_fill_caps=True
    sp=curve.splines.new('BEZIER');sp.bezier_points.add(len(points)-1)
    for p,co in zip(sp.bezier_points,points):p.co=co;p.handle_left_type='AUTO';p.handle_right_type='AUTO'
    ob=bpy.data.objects.new(name,curve);scene.collection.objects.link(ob)
    bpy.context.view_layer.objects.active=ob;ob.select_set(True)
    bpy.ops.object.convert(target='MESH');ob.select_set(False)
    return finish(ob,name,material)
def addpart(o,qty=1,note=''):
    o['printable']=True;o['quantity']=qty;o['note']=note;parts.append(o);return o

def envelope(name,rx=None,ry=None,z0=None,z1=None,front=None):
    rx=rx if rx is not None else P['body_radius_x']; ry=ry if ry is not None else P['body_radius_y']
    z0=z0 if z0 is not None else P['body_bottom'];z1=z1 if z1 is not None else P['body_top']
    front=front if front is not None else P['front_plane_y']
    o=cyl(name,(0,0,(z0+z1)/2),1,z1-z0,vertices=160);o.scale.x=rx;o.scale.y=ry
    bpy.context.view_layer.objects.active=o;bpy.ops.object.transform_apply(location=False,rotation=False,scale=True)
    return cutbox(o,(0,front-150,(z0+z1)/2),(400,300,400))

z0=P['body_bottom'];zt=P['body_top'];wall=P['wall'];sz=P['screen_center_z'];fy=P['front_plane_y']
shell=envelope('01_Cup_shell_open_top');shell.data.materials.append(yellow)
boolean(shell,envelope('interior',P['body_radius_x']-wall,P['body_radius_y']-wall,z0+P['floor'],zt+2,fy+wall))
# Flat external face; screen, camera, microphone and service access.
cutbox(shell,(0,fy,sz),(P['screen_outer_w']+.8,20,P['screen_outer_h']+.8))
for x in (-27,27):
    for z in (sz-25,sz+25):hole(shell,(x,fy,z),1.4,18,'Y')
hole(shell,(0,fy,189),P['camera_lens_diameter_assumed']/2,18,'Y')
for x in (-4,0,4):hole(shell,(x,fy,120),1.2,18,'Y')
cutbox(shell,(0,74,69),(20,20,11));hole(shell,(22,73,70),4,20,'Y')
for x in (-26,-13,0,13,26):cutbox(shell,(x,72,181),(5,18,18))
for x in (-50,50):
    for y in (-38,38):hole(shell,(x,y,z0+2),1.7,14)
for x in (-53,53):
    for y in (-43,43):
        post=cyl('Tray support',(x,y,58),4,16,material=yellow);hole(post,(x,y,58),1.4,25);join(shell,post)
for x in (-57,57):hole(shell,(x,-54,112),2.8,28,'Y')
for z in (99,177):hole(shell,(77,10,z),2.8,22,'X')
for x in (-35,35):cutbox(shell,(x,-52,z0),(10,13,20))
addpart(shell,note='Open top; 3.2 mm wall; fixed accessory pin sockets; shell floor M3 holes.')

# Detachable front bezel and internal sliding clamping bars.
bezel=box('02_Flat_display_bezel',(0,fy-1.6,sz),(62,3.2,58),cream,3)
cutbox(bezel,(0,fy-2,sz),(P['screen_visible_w_assumed'],12,P['screen_visible_h_assumed']))
for x in (-27,27):
    for z in (sz-25,sz+25):hole(bezel,(x,fy-2,z),1.4,15,'Y')
addpart(bezel,note='Visible window assumed 39x31; measure active area before final print.')
for s in (-1,1):
    bar=box('03_Display_retainer_'+('lower' if s<0 else 'upper'),(0,fy+8,sz+s*25),(61,3,14),dark,1)
    for x in (-27,27):
        cutbox(bar,(x,fy+8,sz+s*25),(3,12,4.6))
    addpart(bar,note='M2.5 through rods with nuts; 6 mm module thickness is provisional; shim foam edges.')

# Fixed handle: tubular D outline, two 5 mm glue pins.
points=[(81+44*math.sin(i*math.pi/16),10,138+39*math.cos(i*math.pi/16)) for i in range(17)]
handle=tube('04_Fixed_mug_handle',points,7.5,yellow)
cutbox(handle,(-20,10,138),(200,100,200)) # terminate at x=80
for z in (99,177):join(handle,cyl('Handle pin',(78,10,z),2.5,12,'X',yellow))
addpart(handle,note='Fixed glued 5 mm pins. Not a lifting handle for the assembled robot.')

# Fixed hugging arms; fingers and palms are part of each printable arm.
for s,label in ((-1,'left'),(1,'right')):
    arm=sphere('05_Fixed_arm_'+label,(s*58,-60,108),(15,16,21),yellow)
    join(arm,sphere('Forearm',(s*45,-74,98),(24,13,12),yellow))
    join(arm,sphere('Palm',(s*24,-82,101),(13,9,15),dark))
    for j in range(3):
        join(arm,tube('Finger',[(s*23,-87,109-j*7),(s*12,-88,107-j*7),(s*11,-85,104-j*7)],3.2,dark))
    join(arm,sphere('Thumb',(s*32,-84,113),(5,5,8),dark))
    boolean(arm,envelope('arm seating tool',80.1,75.1,0,250,fy-.1))
    join(arm,cyl('Arm fixed pin',(s*57,-53,112),2.5,14,'Y',yellow))
    addpart(arm,note='No joint; seated cup contour plus 5 mm glue pin. Paint gloves cocoa.')

belly=sphere('06_Cream_belly_badge',(0,fy-1.2,95),(42,2.6,32),cream)
cutbox(belly,(0,fy+50,95),(200,100,100))
addpart(belly,note='Flat rear glue surface; ivory accent under fixed arms.')

# Removable load-bearing chassis, provisional 25 mm cylindrical motor saddle.
chassis=cyl('07_Chassis_motor_saddles',(0,0,44.5),73,3,material=dark,vertices=128)
for x in (-50,50):
    saddle=box('Upper motor saddle',(x,0,37),(18,42,14),dark,2)
    hole(saddle,(x,0,P['motor_axis_z']),P['motor_diameter_assumed']/2+.3,26,'X')
    join(chassis,saddle)
    for y in (-17,17):hole(chassis,(x,y,38),1.7,30)
for x in (-50,50):
    for y in (-38,38):hole(chassis,(x,y,45),1.7,14)
for x in (-35,35):cutbox(chassis,(x,-52,45),(10,13,12))
hole(chassis,(0,P['rear_skid_y'],44),1.7,12)
addpart(chassis,note='25 mm motor mount is provisional. 4 M3 body screws; cliff sensor openings.')
for s,label in ((-1,'left'),(1,'right')):
    x=s*P['motor_center_x']
    clamp=box('08_Motor_clamp_'+label,(x,0,24),(18,42,14),dark,2)
    hole(clamp,(x,0,P['motor_axis_z']),P['motor_diameter_assumed']/2+.3,26,'X')
    for y in (-17,17):hole(clamp,(x,y,24),1.7,30)
    addpart(clamp,note='Provisional split clamp; use through bolts + nuts, do not overtighten.')

# Wheels: solid printable hubs, broad cylindrical tread, axial bore and set screw.
for s,label in ((-1,'left'),(1,'right')):
    wx=s*P['wheel_center_x'];wz=P['wheel_center_z']
    w=cyl('09_Drive_wheel_'+label,(wx,0,wz),P['wheel_radius'],P['wheel_width'],'X',dark,96)
    hole(w,(wx,0,wz),P['shaft_diameter_assumed']/2+.15,30,'X')
    # Lateral recesses retain 4 mm web and a 10 mm hub.
    for side in (-1,1):
        recess=cyl('Wheel recess',(wx+side*7,0,wz),24,5,'X')
        boolean(recess,cyl('Hub mask',(wx+side*7,0,wz),10,9,'X'))
        boolean(w,recess)
    hole(w,(wx,-8,wz),1.35,18,'Y')
    # Set-screw nut pocket: 5.7 mm AF hex, accessible from wheel outer rim.
    nut=cyl('M3 nut',(wx,-13,wz),3.3,3,'Y',vertices=6);boolean(w,nut)
    addpart(w,note='Provisional 6.3 mm bore, M3 captive nut/set screw; printed rigid tread, add rubber/TPU sleeve.')

skid=cyl('10_Rear_support_skid',(0,P['rear_skid_y'],25),6,36,material=dark)
join(skid,sphere('Rounded skid foot',(0,P['rear_skid_y'],5),(11,14,5),dark))
hole(skid,(0,P['rear_skid_y'],30),1.7,80)
addpart(skid,note='Third contact is a sliding skid, not a third wheel; fit felt/PTFE pad and adjust height.')

tray=box('11_Electronics_tray',(0,0,67.5),(114,94,3),cream,3)
for x in (-55.5,55.5):join(tray,box('Side guide',(x,0,72),(3,86,9),cream,1))
for y in (-45.5,45.5):join(tray,box('End guide',(0,y,72),(108,3,9),cream,1))
for x in (-53,53):
    for y in (-43,43):hole(tray,(x,y,67.5),1.7,20)
for x in (-40,0,40):
    for y in (-32,32):cutbox(tray,(x,y,67.5),(14,3.5,12))
addpart(tray,note='Usable 108x88; two breadboards 100x80; tie slots avoid guessing PCB hole pattern.')

battery=box('12_Battery_cradle',(0,35,52),(74,29,4),dark,2)
for y in (22.5,47.5):join(battery,box('Cell side rail',(0,y,57),(72,4,10),dark,1))
for x in (-35,35):join(battery,box('Cell end stop',(x,35,57),(4,25,10),dark,1))
for x in (-23,23):
    for y in (25,45):cutbox(battery,(x,y,52),(4,7,12))
addpart(battery,note='Glue cradle to floor; strap a protected holder, do not clamp/short bare 18650.')

cam=box('13_Camera_retaining_frame',(0,fy+6,189),(26,3,22),dark,1)
cutbox(cam,(0,fy+6,189),(12,10,12))
for x in (-10,10):cutbox(cam,(x,fy+6,189),(3,10,12))
addpart(cam,note='Universal slotted frame, foam/tape retention; camera PCB dimensions not supplied.')

# Hardware envelopes and animated expression are preview objects, never exported as print parts.
def preview(o):o['printable']=False;previews.append(o);return o
screen=preview(box('PREVIEW_existing_45x39_display',(0,fy+3.5,sz),(45,6,39),green,.6))
glass=preview(box('PREVIEW_single_screen',(0,fy-3.27,sz),(38.8,.2,30.8),black,1))
for s in (-1,1):
    preview(tube('PREVIEW_eye',[(s*9-3,fy-3.5,sz+3),(s*9,fy-3.5,sz+5),(s*9+3,fy-3.5,sz+3)],.8,blue))
preview(tube('PREVIEW_smile',[(-7,fy-3.5,sz-5),(0,fy-3.5,sz-8),(7,fy-3.5,sz-5)],.8,blue))
preview(cyl('PREVIEW_camera_lens',(0,fy+.2,189),3.7,1,'Y',black))
preview(box('PREVIEW_100x80_breadboards',(0,0,74),(100,80,8),cream,1))
preview(box('PREVIEW_development_board_ENVELOPE',(0,0,86),(66,40,10),green,1))
preview(cyl('PREVIEW_18650',(0,35,62),9.5,66,'X',green))
for s in (-1,1):
    preview(cyl('PREVIEW_motor_NOT_IN_INVENTORY',(s*50,0,P['motor_axis_z']),12.5,38,'X',metal))
    preview(cyl('PREVIEW_motor_shaft',(s*75,0,P['motor_axis_z']),3,20,'X',metal))

# Mesh validation, binary STL, print-oriented variants.
def evaluated_mesh(o):
    deps=bpy.context.evaluated_depsgraph_get();ev=o.evaluated_get(deps);mesh=ev.to_mesh()
    mesh.calc_loop_triangles()
    vertices=[o.matrix_world@v.co for v in mesh.vertices]
    faces=[tuple(t.vertices) for t in mesh.loop_triangles]
    ev.to_mesh_clear();return vertices,faces
def write_stl(path,vertices,faces):
    with path.open('wb') as f:
        f.write(b'MilkTeaRobot millimetres'.ljust(80,b'\0'));f.write(struct.pack('<I',len(faces)))
        for face in faces:
            a,b,c=[Vector(vertices[i]) for i in face];n=(b-a).cross(c-a)
            if n.length:n.normalize()
            f.write(struct.pack('<12fH',*n,*a,*b,*c,0))
def oriented(vertices,o):
    # Largest part upright, flat parts on backs, wheels axle vertical, handle plane horizontal.
    name=o.name
    if name.startswith(('02','03','05','06','13')): transform=lambda v:Vector((v.x,v.z,-v.y))
    elif name.startswith('04'):transform=lambda v:Vector((v.x,v.z,-v.y))
    elif name.startswith('09'):transform=lambda v:Vector((v.y,v.z,v.x))
    elif name.startswith('07'):transform=lambda v:Vector((v.x,-v.y,-v.z))
    else:transform=lambda v:Vector(v)
    vs=[transform(v) for v in vertices];lo=Vector(tuple(min(v[i] for v in vs) for i in range(3)));hi=Vector(tuple(max(v[i] for v in vs) for i in range(3)))
    return [v-Vector(((lo.x+hi.x)/2,(lo.y+hi.y)/2,lo.z)) for v in vs]
report=[]
for o in parts:
    v,f=evaluated_mesh(o)
    edges=Counter(tuple(sorted((face[i],face[(i+1)%3]))) for face in f for i in range(3))
    bad=sum(c!=2 for c in edges.values())
    # Connected components are measured by shared triangle edges.
    adj=[set() for _ in v]
    for a,b in edges:adj[a].add(b);adj[b].add(a)
    remaining=set(i for face in f for i in face);components=0
    while remaining:
        components+=1;stack=[remaining.pop()]
        while stack:
            for j in adj[stack.pop()]:
                if j in remaining:remaining.remove(j);stack.append(j)
    volume=sum(v[a].dot(v[b].cross(v[c])) for a,b,c in f)/6
    bounds=[round(max(p[i] for p in v)-min(p[i] for p in v),2) for i in range(3)]
    pv=oriented(v,o);print_bounds=[round(max(p[i] for p in pv)-min(p[i] for p in pv),2) for i in range(3)]
    write_stl(ROOT/'print'/(o.name+'.stl'),pv,f)
    report.append(dict(part=o.name,triangles=len(f),non_manifold_edges=bad,connected_components=components,volume_mm3=round(volume,2),assembly_bounds_mm=bounds,print_bounds_mm=print_bounds,note=o['note']))
(ROOT/'docs/mesh_validation.json').write_text(json.dumps(report,indent=2),encoding='utf-8')
bad=[r for r in report if r['non_manifold_edges'] or r['connected_components']!=1 or r['volume_mm3']<=0]
print('VALIDATION',json.dumps(bad))
print('PARTS',len(parts),'TOTAL_VOLUME_CM3',round(sum(r['volume_mm3'] for r in report)/1000,1))

for o in parts+previews:
    # Boolean tool faces can introduce empty slots. Set final presentation materials explicitly.
    if o in parts:
        base=yellow if o.name.startswith(('01','04','05')) else cream if o.name.startswith(('02','06','11')) else dark
        o.data.materials.clear();o.data.materials.append(base)
        if o.name.startswith('05'):o.data.materials.append(dark)
        for poly in o.data.polygons:
            poly.material_index=0
            if o.name.startswith('05'):
                center=o.matrix_world@poly.center
                if abs(center.x)<36 and center.y < -76:poly.material_index=1
    for poly in o.data.polygons:poly.use_smooth=True
    # Keep planar mechanical surfaces flat, preserve crisp screen & hardware edges.
    if o.type=='MESH':
        for poly in o.data.polygons:
            n=poly.normal
            if max(abs(n.x),abs(n.y),abs(n.z))>.999:poly.use_smooth=False

# Export assembly to standard glTF; print STLs remain in their own orientation.
bpy.ops.object.select_all(action='DESELECT')
for o in parts+previews:o.select_set(True)
bpy.ops.export_scene.gltf(filepath=str(ROOT/'MilkTeaRobot.glb'),export_format='GLB',use_selection=True)

world=scene.world;world.use_nodes=True;world.node_tree.nodes['Background'].inputs[0].default_value=(.65,.69,.75,1);world.node_tree.nodes['Background'].inputs[1].default_value=.5
ground=box('Studio ground',(0,0,-2),(20000,20000,3),mat('Studio backdrop',(.84,.81,.73)),0)
def aim(o,point):o.rotation_euler=(Vector(point)-o.location).to_track_quat('-Z','Y').to_euler()
for name,pos,power,size in [('Key',(-210,-260,380),1500000,240),('Fill',(250,-100,260),700000,180),('Rim',(90,240,340),1700000,160)]:
    data=bpy.data.lights.new(name,'AREA');data.energy=power;data.shape='DISK';data.size=size
    ob=bpy.data.objects.new(name,data);scene.collection.objects.link(ob);ob.location=pos;aim(ob,(0,0,100))
data=bpy.data.cameras.new('Camera');camera=bpy.data.objects.new('Camera',data);scene.collection.objects.link(camera);scene.camera=camera
camera.location=(335,-520,335);aim(camera,(15,0,107));data.type='ORTHO';data.ortho_scale=335;data.lens=52;data.clip_end=20000
scene.render.engine='CYCLES';scene.cycles.samples=P['render_samples'];scene.cycles.use_denoising=True
scene.render.resolution_x=1200;scene.render.resolution_y=1200;scene.render.resolution_percentage=100
scene.view_settings.view_transform='AgX'
scene.render.image_settings.file_format='PNG';scene.render.filepath=str(ROOT/'preview/assembled.png')
bpy.ops.wm.save_as_mainfile(filepath=str(ROOT/'MilkTeaRobot.blend'))
bpy.ops.render.render(write_still=True)

camera.location=(260,-390,435);aim(camera,(0,0,105));data.ortho_scale=325
scene.render.filepath=str(ROOT/'preview/open_top.png');bpy.ops.render.render(write_still=True)

# Exploded view: preserve each object's design transform after rendering.
saved={o.name:o.location.copy() for o in parts+previews}
for o in parts+previews:
    n=o.name
    if n.startswith(('01','02','03','04','05','06','13')) or n.startswith(('PREVIEW_existing','PREVIEW_single','PREVIEW_eye','PREVIEW_smile','PREVIEW_camera')):o.location.z+=130
    elif n.startswith('11') or n.startswith(('PREVIEW_100','PREVIEW_development')):o.location.z+=70
    elif n.startswith('09'):o.location.x+=30 if o.location.x>0 else -30
camera.location=(370,-570,410);aim(camera,(10,0,180));data.ortho_scale=445
scene.render.filepath=str(ROOT/'preview/exploded.png');bpy.ops.render.render(write_still=True)
for o in parts+previews:o.location=saved[o.name]
print('BUILD_COMPLETE',ROOT)
if bad:sys.exit(2)
