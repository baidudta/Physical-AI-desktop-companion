"""Check actual mesh volumes and hardware/part interference in saved assembly."""
import bpy, bmesh, json
from pathlib import Path
from mathutils import Vector

OUT=Path(__file__).resolve().parents[1]/'PrintPackage_v4_TwoScrews/04_Checks'
objects=[o for o in bpy.data.objects if o.type=='MESH' and (o.get('printable') or o.name.startswith('REF_'))]
def bounds(o):
    v=[o.matrix_world@Vector(p) for p in o.bound_box]
    return [Vector(tuple(min(p[i] for p in v) for i in range(3))),Vector(tuple(max(p[i] for p in v) for i in range(3)))]
def volume(o):
    bm=bmesh.new();bm.from_mesh(o.data);v=abs(bm.calc_volume(signed=True));bm.free();return v
report=[]
for i,a in enumerate(objects):
    alo,ahi=bounds(a)
    for b in objects[i+1:]:
        if a.name.startswith('REF_') and b.name.startswith('REF_'):continue
        blo,bhi=bounds(b)
        if any(min(ahi[k],bhi[k])-max(alo[k],blo[k])<.01 for k in range(3)):continue
        dup=a.copy();dup.data=a.data.copy();bpy.context.scene.collection.objects.link(dup)
        bpy.context.view_layer.objects.active=dup
        mod=dup.modifiers.new('Intersection check','BOOLEAN');mod.operation='INTERSECT';mod.solver='EXACT';mod.object=b
        bpy.ops.object.modifier_apply(modifier=mod.name)
        overlap=volume(dup);bpy.data.objects.remove(dup,do_unlink=True)
        if overlap>.01:
            row={'a':a.name,'b':b.name,'overlap_mm3':round(overlap,4)};report.append(row);print(row,flush=True)
(OUT/'interference.json').write_text(json.dumps(report,indent=2),encoding='utf-8')
print('AUDIT_DONE',len(report),flush=True)
