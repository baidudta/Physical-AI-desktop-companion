"""Approximate top insertion and wheel sweep checks, from the finished Blender assembly."""
import bpy, json, math
from pathlib import Path
from mathutils import Vector

out=Path(__file__).resolve().parents[1]/'PrintPackage_v4_TwoScrews/04_Checks'
shell=bpy.data.objects['01_Rounded_cup_open_top']
tray=bpy.data.objects['11_Electronics_tie_tray']
bb=bpy.data.objects['REF_Breadboard_100x82x10']
board=bpy.data.objects['REF_ESP32_63p5x28']
parts=[tray,bb,board]
def extents(ob):
    p=[ob.matrix_world@Vector(v) for v in ob.bound_box]
    return [[min(v[i] for v in p) for i in range(3)],[max(v[i] for v in p) for i in range(3)]]
def approximate_radius(x,y):return math.sqrt((x/74.3)**2+(y/68.3)**2)
checks={}
for ob in parts:
    lo,hi=extents(ob)
    corners=[(x,y) for x in (lo[0],hi[0]) for y in (lo[1],hi[1])]
    # Top entrance is the rounded cup profile at Z=218 minus 3.2 mm wall.
    if ob==tray:
        footprint=[Vector(v.co) for v in ob.data.vertices if v.co.z<100]
        corners=[(v.x,v.y) for v in footprint]
    checks[ob.name]={'top_opening_footprint_fraction':round(max(approximate_radius(x,y) for x,y in corners),4),'top_entry_by_mesh_footprint':all(approximate_radius(x,y)<1 for x,y in corners)}
for side in ('left','right'):
    wheel=bpy.data.objects['09_Wheel_bonded_horn_'+side]; chassis=bpy.data.objects['07_Chassis_tie_mounts']
    wlo,whi=extents(wheel);clo,chi=extents(chassis)
    radial_gap=(clo[0]-whi[0]) if side=='left' else (wlo[0]-chi[0])
    checks['wheel_'+side]={'chassis_gap_mm':round(radial_gap,3),'tire_ground_z_mm':round(wlo[2],3)}
checks['cup_max_print_mm']=[round(v,2) for v in [extents(shell)[1][i]-extents(shell)[0][i] for i in range(3)]]
(out/'path_checks.json').write_text(json.dumps(checks,indent=2),encoding='utf-8')
print(json.dumps(checks,indent=2))
