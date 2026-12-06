import bpy, json
from mathutils import Vector
from pathlib import Path
report=[]
for o in bpy.data.objects:
    if o.type!='MESH':continue
    vs=[o.matrix_world@Vector(v) for v in o.bound_box]
    report.append(dict(name=o.name,location=list(o.location),rotation=list(o.rotation_euler),bounds=[[min(v[i] for v in vs) for i in range(3)],[max(v[i] for v in vs) for i in range(3)]],properties={k:str(v) for k,v in o.items()}))
path=Path(__file__).resolve().parents[1]/'docs/reference/dog_objects.json'
path.write_text(json.dumps(report,ensure_ascii=False,indent=2),encoding='utf-8')
print(json.dumps(report,ensure_ascii=False))
