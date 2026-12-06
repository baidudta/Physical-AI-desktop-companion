"""Two supplied servo centre screws only. Ties, locating pins and adhesive elsewhere."""
from pathlib import Path

SOURCE=Path(__file__).resolve().parent
code=(SOURCE/'build_print_v3.py').read_text(encoding='utf-8').split('# Keep the authored colors')[0]
code=code.replace("exec((SOURCE/'build_reference_v2.py').read_text(encoding='utf-8').split('# Reuse independent validation')[0])", """
base=(SOURCE/'build_reference_v2.py').read_text(encoding='utf-8').split('# Reuse independent validation')[0]
base=base.replace('hole(shell,(x,y,52),1.6,26)','pass')
base=base.replace('hole(shell,(x,y,85),1.45,20)','pass')
exec(base)
""")
code=code.replace("PACKAGE=ROOT/'PrintPackage_v3'","PACKAGE=ROOT/'PrintPackage_v4_TwoScrews'")
start=code.index('# Through screws and captive nuts')
end=code.index('# Servo cables pass',start)
code=code[:start]+code[end:]
exec(code)

for ob in list(parts):
    if ob.name.startswith(('03','07','09','10','11','12','14','16')):
        parts.remove(ob);bpy.data.objects.remove(ob,do_unlink=True)

# The floor accepts four unthreaded locating pegs on the bonded chassis.
for x in (-34,34):
    for y in (-24,24):hole(shell,(x,y,48.5),2.4,5.4)

chassis=cyl('07_Chassis_tie_mounts',(0,0,44),57,4,material=dark,vertices=96)
for sign in (-1,1):
    join(chassis,box('Servo deck',(sign*58,7,44),(28,47,4),dark,1))
    # Open-bottom saddle. The flange and output tower remain accessible on the outer side.
    for y in (-7.2,18.2):
        guide=box('Anti-rotation guide',(sign*55.3,y,32.5),(15,2.4,23),dark,.5)
        join(chassis,guide)
    stop=box('Servo inboard stop',(sign*46.5,5.5,32.5),(2.4,27.8,23),dark,.5)
    join(chassis,stop)
    for x in (51,60):
        for y in (-11,22):cutbox(chassis,(sign*x,y,44),(3.5,4,12))
for x in (-27,27):cutbox(chassis,(x,-12,44),(12,7,12))
for x in (-34,34):
    for y in (-24,24):join(chassis,cyl('Locating peg',(x,y,47.5),2.0,4,material=dark))
skid=cyl('Integral rear skid',(0,45,24),6,37,material=dark)
join(skid,sphere('Skid foot',(0,45,5),(10,10,5),dark));join(chassis,skid)
addpart(chassis,note='Bond chassis to cup floor using four 4mm locating pegs. Two 2.5mm cable ties per SG90. Integral rear skid.')

# Wheels use a stock plastic horn bonded to the recessed face. Its centre screw is the sole screw.
# Added 1.2mm strap slots permit positive retention of horn arms using two small ties.
for sign,label in [(-1,'left'),(1,'right')]:
    wheel=cyl('09_Wheel_bonded_horn_'+label,(sign*82,0,28),28,14,'X',dark,96)
    hole(wheel,(sign*76.5,0,28),11.8,2.9,'X')
    hole(wheel,(sign*82,0,28),3.2,30,'X')
    for y in (-5.8,5.8):
        for z in (20,36):cutbox(wheel,(sign*82,y,z),(30,3.2,2))
    addpart(wheel,note='Bond the supplied horn into the inner pocket and retain horn arms with ties. One supplied centre screw into the servo shaft per wheel.')

# Breadboard tray rests on the existing shelf tops. Four round pegs locate it without threads.
tray=box('11_Electronics_tie_tray',(0,0,92),(113,88,3),cream,2)
trim=cyl('Tray outer clearance',(0,0,92),1,10,vertices=128);trim.scale.x=72;trim.scale.y=65
bpy.context.view_layer.objects.active=trim;bpy.ops.object.transform_apply(location=False,rotation=False,scale=True)
boolean(tray,trim,'INTERSECT')
for x in (-52,52):
    for y in (-40,40):
        cutbox(tray,(x,y,92),(15,15,9))
        join(tray,box('Tray tab',(x,y,92),(8,8,3),cream,.5))
        join(tray,box('Tab bridge',(x*.89,y,92),(14,6,3),cream,.4))
        join(tray,cyl('Tray peg',(x,y,89.2),1.8,3.6,material=cream))
        hole(shell,(x,y,89),2.15,4.6)
for x in (-51.8,51.8):
    for y in (-28,28):cutbox(tray,(x,y,92),(3.2,6,12))
for y in (-42.5,42.5):join(tray,box('Board locator',(0,y,95.5),(88,2,4),cream,.4))
for x in (-51.7,51.7):join(tray,box('Board side stop',(x,0,95.5),(2,40,4),cream,.4))
addpart(tray,note='100x82x10 breadboard, two 2.5mm ties across free edge rows. Tray rests on four peg seats; secure with removable adhesive dots.')

battery=box('12_Battery_tie_shelf',(0,0,64),(84,34,4),dark,1)
for x in (-40.5,40.5):join(battery,box('Holder fence',(x,0,69),(3,32,8),dark,.5))
for x in (-22,22):join(battery,cyl('Bonded battery foot',(x,0,57),5,14,material=dark))
for x in (-28,28):
    for y in (-13,13):cutbox(battery,(x,y,64),(4,7,12))
addpart(battery,note='Bond two feet to the cup floor. Secure insulated battery holder with two cable ties. No screws or nuts.')

# Reusable adhesive holds the screen by its PCB edges, so module thickness need not match a snap clip.
frame=box('16_Screen_adhesive_frame',(0,-58,164),(72,3,48),yellow,1)
cutbox(frame,(0,-58,164),(65,12,41))
for x in (-31,31):
    for z in (142,186):
        foot=box('Bonded screen foot',(x,-64,z),(8,15,4),yellow,.5)
        boolean(foot,lathe('Frame seating',True),'INTERSECT');join(frame,foot)
for x in (-29,29):
    pad=box('PCB edge bonding shelf',(x,-64,164),(12.6,11,32),yellow,.6)
    join(frame,pad)
boolean(frame,lathe('Screen internal clearance',True),'INTERSECT')
addpart(frame,note='Internal frame bonded to cup. Screen PCB edges held by removable foam tape; avoid glass and components.')

for ob in parts:
    if ob.name.startswith(('01','02','04','05','06')):continue
    ob.data.materials.clear();ob.data.materials.append(yellow if ob.name.startswith('16') else cream if ob.name.startswith(('11','15')) else dark)
    for poly in ob.data.polygons:poly.material_index=0

# Hardware count is explicit in the source and delivery manifest.
fasteners={
    'servo_center_screws':2,
    'other_screws':0,
    'nuts':0,
    'servo_body_retention':'Two 2.5mm nylon cable ties per servo plus printed anti-rotation guides',
    'wheel_horn_retention':'Stock horn bonded into pocket plus ties, centre screw secures horn to servo shaft',
    'chassis':'Locating pegs and adhesive',
    'electronics':'Locating seats, cable ties and removable adhesive',
    'battery':'Bonded shelf with ties around insulated holder',
    'screen':'Removable foam tape on PCB edges',
    'note':'No printed or metal threaded connections except two stock servo shaft screws'
}
(PACKAGE/'04_Checks/fasteners.json').write_text(json.dumps(fasteners,indent=2),encoding='utf-8')

tail=(SOURCE/'build_print_v3.py').read_text(encoding='utf-8').split('helpers=')[1]
tail='helpers='+tail
tail=tail.replace('MilkTeaRobot_v3.blend','MilkTeaRobot_v4_TwoScrews.blend').replace('BUILD_V3_OK','BUILD_V4_OK')
exec(tail)
