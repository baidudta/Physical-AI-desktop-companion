import bpy,bmesh,pathlib,json,math,shutil,struct
from mathutils import Vector,Matrix
ROOT=pathlib.Path(__file__).resolve().parent
SRC=ROOT/'09_v13_7_挡壁与面包板固定'
OUT=ROOT/'机器狗_v13_7_打印交付包'
for d in ['01_打印STL','02_部件说明与预览','03_装配与源模型','04_检查记录']:(OUT/d).mkdir(parents=True,exist_ok=True)
bpy.ops.wm.open_mainfile(filepath=str(SRC/'机器狗_v13_7_面包板固定.blend'))
parts=[
('01_chassis_x1','底盘','底盘_v13_7_厚挡壁与压条座',1,'upright','保持底面向下；检查高立柱、螺母槽和横向孔，局部支撑需在切片预览中确认。','含四处1.6mm M3挡壁及四个面包板压条支座。先装侧向M2螺母，再装面包板。'),
('02_upper_shell_x1','上壳（含耳朵）','上壳_v13_6_维修开窗',1,'upright','保持开口下缘向下；检查耳部斜面、屏幕开窗和薄壁的支撑。','含前屏幕窗口、四肢维修开窗及耳部。勿与旧版上壳混装。'),
('03_top_lid_x1','顶盖','顶盖_v13_6_承压垫与轻量筋',1,'flip','外侧平顶面向下，内筋和下延裙边向上；接触面可用光滑板。','与上壳和四个高位M3螺母座配套，使用M3×14四颗。'),
('04_bottom_cover_x1','底盖','底盖_最终',1,'flat','已选择包围盒端面中三角面接触面积较大的一面朝下；切片确认底面贴合。','沿用原底盖，装配前检查配合。电池固定不能仅凭此底盖视为已验证。'),
('05_leg_1_x1','腿1','ref_腿1',1,'flat','已将较大端面朝下平放；检查凸台、孔和接触面，勿竖着沿腿长打印。','对应装配文件同名腿1；舵盘、花键和轴心需实物匹配。'),
('06_leg_2_x1','腿2','ref_腿2',1,'flat','已将较大端面朝下平放；检查凸台、孔和接触面，勿竖着沿腿长打印。','对应装配文件同名腿2；不要仅按外观随意互换。'),
('07_leg_3_x1','腿3','ref_腿3',1,'flat','已将较大端面朝下平放；检查凸台、孔和接触面，勿竖着沿腿长打印。','对应装配文件同名腿3；舵盘、花键和轴心需实物匹配。'),
('08_leg_4_x1','腿4','ref_腿4',1,'flat','已将较大端面朝下平放；检查凸台、孔和接触面，勿竖着沿腿长打印。','对应装配文件同名腿4；不要仅按外观随意互换。'),
('09_tail_x1','闪电尾巴','尾巴_闪电',1,'flat','尾巴大平面朝下，沿约6mm厚度打印。','尾部舵机另购，舵盘和输出轴连接需实物确认。'),
('10_board_rail_x2','面包板压条','面包板压条_1',2,'flip','平整顶面朝下，四个接触脚方向朝上；同一STL打印两件。','两件共用4颗M2×8与4颗M2螺母；按100×82×10mm面包板设计，轻紧，不强压板面。')]
scene=bpy.context.scene
scene.render.resolution_x=900;scene.render.resolution_y=750;scene.render.resolution_percentage=100
original=[o for o in bpy.data.objects if o.type=='MESH']
for o in original:o.hide_render=True
manifest=[]
for ident,label,name,qty,orient,direction,note in parts:
 src=bpy.data.objects[name]
 verts=[src.matrix_world@v.co for v in src.data.vertices]
 lo=Vector([min(v[i] for v in verts) for i in range(3)]);hi=Vector([max(v[i] for v in verts) for i in range(3)])
 assemblydim=list(hi-lo)
 rot=Matrix.Identity(4)
 if orient=='flip':rot=Matrix.Rotation(math.pi,4,'X')
 elif orient=='flat':
  axis=min(range(3),key=lambda i:assemblydim[i]);src.data.calc_loop_triangles();areas=[]
  for side in [0,1]:
   coord=lo[axis] if side==0 else hi[axis]
   area=0
   for tri in src.data.loop_triangles:
    p=[verts[k] for k in tri.vertices]
    if all(abs(v[axis]-coord)<.02 for v in p):area+=(p[1]-p[0]).cross(p[2]-p[0]).length/2
   areas.append(area)
  normal=Vector([int(i==axis) for i in range(3)])*(1 if areas[0]>=areas[1] else -1)
  rot=normal.rotation_difference(Vector((0,0,1))).to_matrix().to_4x4()
 posed=[rot@v for v in verts]
 lo2=Vector([min(v[i] for v in posed) for i in range(3)]);hi2=Vector([max(v[i] for v in posed) for i in range(3)])
 shift=Vector((-(lo2.x+hi2.x)/2,-(lo2.y+hi2.y)/2,-lo2.z))
 mesh=src.data.copy();o=bpy.data.objects.new(ident,mesh);scene.collection.objects.link(o)
 for v,p in zip(mesh.vertices,posed):v.co=p+shift
 o.color=src.color;o.hide_render=False
 for q in bpy.context.selected_objects:q.select_set(False)
 o.select_set(True);bpy.context.view_layer.objects.active=o
 bpy.ops.wm.stl_export(filepath=str(OUT/'01_打印STL'/f'{ident}.stl'),export_selected_objects=True,global_scale=1.0,apply_modifiers=True)
 bm=bmesh.new();bm.from_mesh(mesh);bmesh.ops.remove_doubles(bm,verts=list(bm.verts),dist=1e-5)
 bad=sum(not e.is_manifold for e in bm.edges);vol=bm.calc_volume(signed=True);bm.free()
 assert bad==0 and vol>0,(ident,bad,vol)
 size=list(hi2-lo2)
 scene.camera.data.type='ORTHO';scene.camera.data.ortho_scale=max(size[0],size[1],size[2])*1.85
 target=Vector((0,0,size[2]/2));scene.camera.location=target+Vector((-2,-2.6,2.2))*max(size)
 scene.camera.rotation_euler=(target-scene.camera.location).to_track_quat('-Z','Y').to_euler()
 scene.render.filepath=str(OUT/'02_部件说明与预览'/f'{ident}.png');bpy.ops.render.render(write_still=True)
 info=dict(id=ident,name=label,source_object=name,quantity=qty,assembly_dimensions_mm=assemblydim,print_dimensions_mm=size,volume_mm3=vol,nonmanifold_edges=bad,orientation=direction,assembly_note=note)
 manifest.append(info)
 text=f'{ident} {label}\n打印数量：{qty}\n文件单位：mm，切片按100%导入\n装配坐标包围尺寸：'+ ' × '.join(f'{x:.3f}' for x in assemblydim)+' mm\n建议摆放后包围尺寸：'+' × '.join(f'{x:.3f}' for x in size)+f' mm\n打印摆放：{direction}\n用途及装配：{note}\n网格检查：封闭、无非流形边、有向体积为正\n材料与支撑：参见根目录打印说明；需切片预览确认。\n'
 (OUT/'02_部件说明与预览'/f'{ident}.txt').write_text(text,encoding='utf-8-sig')
 bpy.data.objects.remove(o,do_unlink=True)
(OUT/'04_检查记录'/'print_manifest.json').write_text(json.dumps(manifest,ensure_ascii=False,indent=2),encoding='utf8')
print('PRINT_EXPORT_SUCCESS',len(manifest),sum(p['quantity'] for p in manifest),flush=True)

