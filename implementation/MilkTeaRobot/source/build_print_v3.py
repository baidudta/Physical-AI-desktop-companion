"""Build assembly-checked FDM parts, using v13.7 hardware references. Units mm."""
from pathlib import Path
import json, math, sys, struct, shutil

SOURCE = Path(__file__).resolve().parent
exec((SOURCE/'build_reference_v2.py').read_text(encoding='utf-8').split('# Reuse independent validation')[0])
from mathutils import Vector, Matrix
import bmesh

PACKAGE=ROOT/'PrintPackage_v3'
for d in ['01_STL','02_Previews','03_Assembly','04_Checks','05_FitChecks']:(PACKAGE/d).mkdir(parents=True,exist_ok=True)
for ob in list(parts):
    if ob.name.startswith(('03','07','08','09','10','11','12','13')):
        parts.remove(ob);bpy.data.objects.remove(ob,do_unlink=True)
for ob in list(previews):
    if ob.name!='PREVIEW_reference_laugh_SINGLE_SCREEN':
        previews.remove(ob);bpy.data.objects.remove(ob,do_unlink=True)

def hexhole(ob,loc,af,depth,axis='Z'):
    return boolean(ob,cyl('Hex nut pocket',loc,af/math.sqrt(3),depth,axis,vertices=6))
def slot(ob,loc,length,width,depth,axis='Z',along='X'):
    size=[width,width,depth] if axis=='Z' else [depth,width,width] if axis=='X' else [width,depth,width]
    index={'X':0,'Y':1,'Z':2}[along];size[index]=length
    return cutbox(ob,loc,size)
def copy_tool(ob,name='Clearance tool'):
    clone=ob.copy();clone.data=ob.data.copy();scene.collection.objects.link(clone);clone.name=name;return clone
def bounds(ob):
    bpy.context.view_layer.update();v=[ob.matrix_world@Vector(c) for c in ob.bound_box]
    return [[min(p[i] for p in v) for i in range(3)],[max(p[i] for p in v) for i in range(3)]]

# Through screws and captive nuts, with access from the open cup.
for x in (-34,34):
    for y in (-24,24):
        hole(shell,(x,y,52),1.7,30)
        hexhole(shell,(x,y,57.1),5.8,4.2)
for x in (-52,52):
    for y in (-40,40):
        hole(shell,(x,y,84),1.7,24)
        # Side insertion at Z=84.6, M3 x 12 enters from tray top at Z=93.5.
        cutbox(shell,(x,y,84.6),(5.9,12,2.8))
# Battery platform rests directly on the cup floor.
for x in (-22,22):hole(shell,(x,0,48),1.7,12)
# Servo cables pass from the underside to the open electronics compartment.
for x in (-27,27):cutbox(shell,(x,-12,48),(12,7,18))
cutbox(shell,(0,67,123),(24,30,14))

# Screen carrier has a roomy back pocket and slotted retention straps.
carrier=box('16_Internal_screen_frame',(0,-58,164),(72,3,48),yellow,1)
cutbox(carrier,(0,-58,164),(65,12,41))
for x in (-31,31):
    for z in (142,186):
        foot=box('Internal bonded foot',(x,-64,z),(8,15,4),yellow,.5)
        boolean(foot,lathe('Inner seating trim',True),'INTERSECT');join(carrier,foot)
# Two possible PCB envelopes fit the same rear pocket. Foam pads set small-module edges.
for x in (-34,34):
    for z in (150,178):
        hole(carrier,(x,-58,z),1.15,12,'Y')
        hexhole(carrier,(x,-59,z),4.3,1.8,'Y')
addpart(carrier,note='Internal PCB frame 65x41, four bonded feet follow inner cup. External bezel remains unchanged.')
for z,label in [(150,'lower'),(178,'upper')]:
    bar=box('03_Screen_strap_'+label,(0,-54.9,z),(72,3,6),yellow,.6)
    for x in (-34,34):slot(bar,(x,-54.9,z),3.5,2.3,10,'Y','Z')
    addpart(bar,note='M2x10 to captive nuts; foam padding between strap and PCB edge.')

# Orient the actual dog SG90 reference so the output faces outward.
DOG=ROOT.parent/'机器狗_v13_7_完整打印包_20261204/机器狗_v13_7_打印交付包/03_装配与源模型/机器狗_v13_7_面包板固定.blend'
with bpy.data.libraries.load(str(DOG),link=False) as (src,dst):
    dst.objects=['ref_SG90_tail_flange','ref_ESP32','ref_面包板']
loaded={o.name:o for o in dst.objects}
for ob in loaded.values():scene.collection.objects.link(ob)
servo_template=loaded['ref_SG90_tail_flange']
servo_refs=[]
for sign,label in [(-1,'left'),(1,'right')]:
    ob=servo_template.copy();ob.data=servo_template.data.copy();scene.collection.objects.link(ob)
    ob.name='REF_SG90_'+label
    for v in ob.data.vertices:v.co=Vector((sign*(v.co.x+5),v.co.y+5.5,v.co.z+8))
    if sign<0:
        bm=bmesh.new();bm.from_mesh(ob.data);bmesh.ops.reverse_faces(bm,faces=list(bm.faces));bm.to_mesh(ob.data);bm.free()
    ob.data.materials.clear();ob.data.materials.append(metal);previews.append(ob);servo_refs.append(ob)
bpy.data.objects.remove(servo_template,do_unlink=True)

# Bottom mounting deck and two X-axis flange walls. Shaft axis Z=28, Y=0.
chassis=cyl('07_Servo_chassis',(0,0,44),57,4,material=dark,vertices=96)
for sign in (-1,1):
    join(chassis,box('Deck extension',(sign*58,7,44),(28,47,4),dark,1))
    wall=box('Servo flange wall',(sign*71.7,5.5,32),(4,40,24),dark,1)
    cutbox(wall,(sign*71.7,5.5,29),(12,24,20))
    join(chassis,wall)
    for y in (-8.8,19.8):
        slot(chassis,(sign*71.7,y,28),3.6,2.4,12,'X','Y')
    # Clearance for enlarged top gear case and cable.
    cutbox(chassis,(sign*58,5.5,37),(24,24,10))
for x in (-34,34):
    for y in (-24,24):hole(chassis,(x,y,44),1.7,12)
for x in (-27,27):cutbox(chassis,(x,-12,44),(12,7,12))
for x in (-22,22):hole(chassis,(x,0,44),3.5,14)
hole(chassis,(0,45,44),1.7,12)
addpart(chassis,note='Flange holes 28.6mm apart, X-axis M2x10 bolts; body/chassis uses four M3x16.')

for sign,label in [(-1,'left'),(1,'right')]:
    # Wheel inboard face X=80 leaves clearance above the widest lower cup sweep.
    wheel=cyl('09_Wheel_'+label,(sign*82,0,28),28,14,'X',dark,96)
    # A standard horn sits in a recessed inner plate, with radial slots instead of guessed holes.
    hole(wheel,(sign*76.5,0,28),11.8,2.9,'X')
    hole(wheel,(sign*82,0,28),3.2,30,'X')
    for z in (20.5,35.5):slot(wheel,(sign*83,0,z),7,2.3,20,'X','Z')
    for y in (-7.5,7.5):slot(wheel,(sign*83,y,28),7,2.3,20,'X','Y')
    addpart(wheel,note='Use stock horn. Slotted M2 attachments radius 4-11mm, central screwdriver access Ø6.4mm.')

skid=cyl('10_Rear_skid',(0,45,24),6,36,material=dark)
join(skid,sphere('Rounded foot',(0,45,5),(10,10,5),dark))
hole(skid,(0,45,24),1.7,60);hexhole(skid,(0,45,6),5.8,6)
addpart(skid,note='M3x40 through chassis and skid, nut from foot underside. PTFE pad may be fitted.')

# MilkTea-specific plate and rails sized around the shared breadboard hardware.
tray=box('11_Electronics_tray',(0,0,92),(113,88,3),cream,2)
trim=cyl('Tray edge clearance',(0,0,92),1,10,vertices=128);trim.scale.x=72;trim.scale.y=65
bpy.context.view_layer.objects.active=trim;bpy.ops.object.transform_apply(location=False,rotation=False,scale=True)
boolean(tray,trim,'INTERSECT')
for x in (-52,52):
    for y in (-40,40):
        cutbox(tray,(x,y,92),(15,15,9))
        join(tray,box('Narrow mounting tab',(x,y,92),(8,8,3),cream,.5))
for x in (-52,52):
    for y in (-40,40):
        hole(tray,(x,y,92),1.7,15)
for x in (-55.5,55.5):
    for y in (-34,34):
        join(tray,box('Breadboard rail support',(x,y,98.5),(8,10,10),cream,.7))
        hole(tray,(x,y,100),1.15,20)
        hexhole(tray,(x,y,97.2),4.3,2.1)
# Board retention compatible with reference 100x82x10.
for y in (-42.5,42.5):join(tray,box('Board locator',(0,y,95.5),(92,2,4),cream,.4))
addpart(tray,note='100x82x10 breadboard, reference hold-down rails; four M3x12 tray screws.')
for sign,label in [(-1,'front'),(1,'rear')]:
    rail=box('14_Breadboard_rail_'+label,(0,sign*34,105.6),(119,6,2.8),cream,.5)
    for x in (-55.5,55.5):slot(rail,(x,sign*34,105.6),4,2.3,12,'Z','X')
    for x in (-43,43):join(rail,box('Board edge contact',(x,sign*34,104.0),(9,6,.8),cream,.2))
    addpart(rail,note='MilkTea-specific bridge rail, four small contact pads. M2x8 and M2 nuts, do not compress board.')

# Battery shelf with side load path for tie straps and two through screws.
battery=box('12_Battery_shelf',(0,0,64),(84,34,4),dark,1)
for x in (-40.5,40.5):join(battery,box('Holder end fence',(x,0,69),(3,32,8),dark,.5))
for x in (-22,22):
    join(battery,cyl('Battery leg',(x,0,57),4.3,14,material=dark))
    hole(battery,(x,0,58),1.7,30)
for x in (-28,28):
    for y in (-13,13):cutbox(battery,(x,y,64),(4,7,12))
addpart(battery,note='For a holder up to 76x25x24; two M3x25 bolts/nuts; tie straps through four slots.')

camera=box('13_Camera_mount',(0,-62,202),(34,3,22),dark,1)
hole(camera,(0,-62,199),7,12,'Y')
for x in (-12,12):slot(camera,(x,-62,199),18,2.8,12,'Y','Z')
addpart(camera,note='Camera board tie mount with 18mm slots. Glue feet to inner cup after lens alignment.')

# Other small boards use a generic, removable slotted carrier on top of the breadboard.
aux=box('15_Auxiliary_mount',(0,31,127),(70,25,2.4),cream,.6)
for x in (-28,-14,0,14,28):slot(aux,(x,31,127),17,3,10,'Z','Y')
addpart(aux,note='Optional separate bracket for microphone/charging module, secure via ties; install at chosen free location.')

# Hardware envelopes sourced from the dog package, moved into the actual tray.
esp=loaded['ref_ESP32'];esp.name='REF_ESP32_63p5x28';esp.location.z=53.5;previews.append(esp)
bb=loaded['ref_面包板'];bb.name='REF_Breadboard_100x82x10';bb.location.z=53.5;previews.append(bb)
preview(box('REF_Screen_45x39x6',(0,-68.4,164),(45,6,39),green))
preview(box('REF_Screen_wiring_envelope',(0,-44,164),(65,12,41),green))
preview(box('REF_Battery_holder_max',(0,0,78),(76,25,24),green))
preview(box('REF_ESP_USB_plug_space',(43,0,114),(22,16,12),green))

# Resolve accessory seating against the actual finished cup and belly.
for ob in parts:
    if ob.name.startswith(('04','05')):
        tool=lathe('Accessory clearance surface');tool.scale=(1.005,1.005,1)
        bpy.context.view_layer.update();boolean(ob,tool)
        if ob.name.startswith('05'):
            tool=copy_tool(belly);tool.location.y-=.4;boolean(ob,tool)
        seal_smooth(ob,.35)
        bm=bmesh.new();bm.from_mesh(ob.data);unseen=set(bm.verts);groups=[]
        while unseen:
            stack=[unseen.pop()];group=[]
            while stack:
                v=stack.pop();group.append(v)
                for e in v.link_edges:
                    w=e.other_vert(v)
                    if w in unseen:unseen.remove(w);stack.append(w)
            groups.append(group)
        groups.sort(key=len,reverse=True)
        for group in groups[1:]:
            if len(group)>400:raise RuntimeError('Accessory split requires inspection')
            bmesh.ops.delete(bm,geom=group,context='VERTS')
        bm.to_mesh(ob.data);bm.free()

# Keep the authored colors while closing accidental material slots introduced by cutters.
for ob in parts:
    if ob.name.startswith(('01','04','05','06')):continue
    ob.data.materials.clear();ob.data.materials.append(yellow if ob.name.startswith(('02','03')) else cream if ob.name.startswith(('11','14','15')) else dark)
    for poly in ob.data.polygons:poly.material_index=0

helpers=(SOURCE/'build_model.py').read_text(encoding='utf-8')
exec('def evaluated_mesh(o):'+helpers.split('def evaluated_mesh(o):')[1].split('report=[]')[0])

def orient_print(ob,vertices):
    name=ob.name
    if name.startswith(('02','03','04','05','06','13','16')):transform=lambda p:Vector((p.x,-p.z,p.y))
    elif name.startswith('09'):transform=lambda p:Vector((p.y,p.z,p.x))
    elif name.startswith(('07','14')):transform=lambda p:Vector((p.x,-p.y,-p.z))
    else:transform=lambda p:Vector(p)
    vs=[transform(p) for p in vertices];lo=Vector(tuple(min(p[i] for p in vs) for i in range(3)));hi=Vector(tuple(max(p[i] for p in vs) for i in range(3)))
    return [p-Vector(((lo.x+hi.x)/2,(lo.y+hi.y)/2,lo.z)) for p in vs]

report=[]
for ob in parts:
    vs,fs=evaluated_mesh(ob);pv=orient_print(ob,vs)
    bm=bmesh.new();bm.from_mesh(ob.data);bmesh.ops.remove_doubles(bm,verts=list(bm.verts),dist=.00001)
    bad=sum(not e.is_manifold for e in bm.edges);volume=bm.calc_volume(signed=True)
    remaining=set(bm.verts);components=0
    while remaining:
        components+=1;stack=[remaining.pop()]
        while stack:
            for e in stack.pop().link_edges:
                for v in e.verts:
                    if v in remaining:remaining.remove(v);stack.append(v)
    bm.free()
    size=[round(max(p[i] for p in pv)-min(p[i] for p in pv),3) for i in range(3)]
    oriented_volume=sum(pv[a].dot((pv[b]-pv[a]).cross(pv[c]-pv[a])) for a,b,c in fs)/6
    write_stl(PACKAGE/'01_STL'/(ob.name+'.stl'),pv,fs)
    report.append(dict(part=ob.name,nonmanifold=bad,components=components,volume_mm3=round(volume,3),stl_volume_mm3=round(oriented_volume,3),print_size_mm=size,triangles=len(fs),note=ob['note']))
(PACKAGE/'04_Checks/mesh_checks.json').write_text(json.dumps(report,indent=2),encoding='utf-8')
fail=[r for r in report if r['nonmanifold'] or r['components']!=1 or r['volume_mm3']<=0 or r['stl_volume_mm3']<=0 or any(d>210 for d in r['print_size_mm'])]
print('MESH_FAILURES',json.dumps(fail),flush=True)

# Save before inspection and render, even when a geometry check requires a repair.
bpy.context.preferences.filepaths.save_version=0
bpy.ops.wm.save_as_mainfile(filepath=str(PACKAGE/'03_Assembly/MilkTeaRobot_v3.blend'))
if fail:raise RuntimeError('Repair mesh failures before packaging')
print('BUILD_V3_OK',len(report),flush=True)
