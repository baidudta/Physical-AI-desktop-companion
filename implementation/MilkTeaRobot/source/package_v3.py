from pathlib import Path
import json,struct,hashlib,csv,zipfile
root=Path('MilkTeaRobot/PrintPackage_v3')
report=json.loads((root/'04_Checks/mesh_checks.json').read_text())
checks=json.loads((root/'04_Checks/path_checks.json').read_text())
inter=json.loads((root/'04_Checks/interference.json').read_text())
known={('01_Rounded_cup_open_top','02_Flush_yellow_screen_bezel'),('05_Fixed_hugging_arm_left','06_Curved_cream_belly'),('05_Fixed_hugging_arm_right','06_Curved_cream_belly')}
assert all((r['a'],r['b']) in known for r in inter),inter
assert len(report)==19
assert checks['11_Electronics_tray']['top_entry_by_mesh_footprint']
assert checks['REF_Breadboard_100x82x10']['top_entry_by_mesh_footprint']
assert checks['REF_ESP32_63p5x28']['top_entry_by_mesh_footprint']
assert min(checks['wheel_left']['chassis_gap_mm'],checks['wheel_right']['chassis_gap_mm'])>=1
for item in report:
 path=root/'01_STL'/(item['part']+'.stl')
 data=path.read_bytes()
 assert len(data)==84+50*struct.unpack_from('<I',data,80)[0]
 assert item['nonmanifold']==0 and item['components']==1 and item['stl_volume_mm3']>0
 assert max(item['print_size_mm'])<=220
with (root/'04_Checks/parts_manifest.csv').open('w',newline='',encoding='utf-8-sig') as f:
 w=csv.writer(f);w.writerow(['STL','数量','打印尺寸mm','备注'])
 for item in report:w.writerow([item['part']+'.stl',1,' × '.join(map(str,item['print_size_mm'])),item['note']])
readme='''奶茶机器人 v3 直接切片打印包

19 个 STL，单位均为毫米。保持 100% 比例。单件最大外包尺寸为 162×148×172 mm，适合已确认的 220×220×250 mm 打印空间。参考 0.4 mm 喷嘴，建议 0.2 mm 层高、3 道墙、15–20% 填充。需要按切片预览给杯身底部弧面、手部指缝、杯把悬空段和电机支架局部生成可拆支撑。颜色按分件分别选择，杯身、手臂、杯把和屏框为黄色，肚皮为奶油色，底盘和轮子为深灰色。

先打开 01_STL 中的单个 STL，按文件名分别切片。不要将旧版 MilkTeaRobot-360SG90-STL.zip 混入。02_Previews 是外观核对图。03_Assembly 的 Blender 工程包含装配坐标和硬件体积参考。04_Checks 是数字验证。05_FitChecks 有脸部图和试配说明。

先打印屏框、面包板压条及单只轮子，与实物试配，再打印杯身和其余件。没有确认的屏幕后 PCB 厚度、摄像头板尺寸、实际电池座及舵盘孔型采用了可调孔和扎带位。请先看 05_FitChecks/先试配.txt。只有 STL 网格检查并不能代替实物试装。
'''
(root/'00_先读我.txt').write_text(readme,encoding='utf-8-sig')
fit='''与现有硬件对照

ESP32-S3 开发板：机器狗参考装配模型的矩形包络为 63.5×28×5 mm。奶茶托盘留出 100×82 mm 面包板和主板的上方空间。ESP 板以面包板插针固定，USB 插头方向需要在实物上确认；装配模型预留了额外 22×16×12 mm 的插头空间。
面包板：机器狗包中实物参考 100×82×10 mm。奶茶专用托盘、两根奶茶压条和 M2 安装点以此尺寸重建。先让托盘空件从上方杯口放入，再装面包板。数字入口检查通过。
屏幕：本聊天确认外形 45×39 mm。正面窗口 39×31 mm 及深度 6 mm 为临时假定。屏幕模块在正面开孔后方试放，两条内压条用 M2 固定，厚度不足用薄泡棉，不挤压玻璃。背部还有 65×41 mm 预留空间。参考机器狗模型内的屏幕对象外形是另一套 62×37.1×6 mm，仅作为后方空间参考。
SG90 连续旋转舵机：使用同一套机器狗模型里的 SG90 法兰包络，沿横向安排两只轮子。两个法兰孔中心距采用 28.6 mm，M2 螺钉与螺母固定。实物若无可用法兰孔，需先按实际产品改装配位。轮子使用随舵机附带的舵盘，长孔范围允许不同舵盘孔位。花键和中心螺钉不由打印件直接成形。
电池：18650 电芯及充电模块见资产表。此托盘支持最大 76×25×24 mm 的独立电池座，通过扎带与 M3 孔固定。原文没有电池座与充电模块实测尺寸，先打印托盘试放。
摄像头及麦克风：摄像头背板尺寸没有提供，镜头孔和长孔支架需按实物调校。ICS43434 固定于正面小声孔内侧；线束从内部走线。摄像头接线参照 esp-display-agent 既有接线说明。

先试配：1) 打印 02 屏框及 16 内框，测窗口/厚度/排针，2) 打印 09 单只轮子，试装舵盘和中心螺钉，3) 打印 11 托盘和 14 单根压条，试放 100×82 面包板、ESP 插头与 18650 电池座，4) 打印 07 底盘后验证两只舵机法兰孔和轮距，再继续整壳。
'''
(root/'05_FitChecks/先试配.txt').write_text(fit,encoding='utf-8-sig')
assembly='''装配关系

01 黄色杯身保持顶部敞口。02 黄色屏框粘在前面平区，16 内框从杯内就位，03 上下屏幕压条从内部以 M2 固定。45×39 mm 屏幕嵌在两者之间，正面 39×31 mm 视窗需实物校验。
04 杯把及左右 05 黄色固定手臂沿杯身曲面贴合固定，06 奶油色肚皮粘在前表面。三处检查出的少量接触重叠仅位于这些粘接面，详见 interference.json。
07 双轮底盘从杯底固定。两只 360° SG90 用法兰 M2 紧固，09 轮子由舵盘连接。轮子与底盘静态最近处检查间隙 1.3 mm，检查点未覆盖实际舵盘轴向偏置。10 后滑靴负责第三接地点。
11 电子托盘从敞开的杯顶放入，四个 M3 安装点固定到杯内支撑。100×82×10 mm 面包板放在 11 上，两根 14 压条以 4 套 M2 轻压边缘。ESP 板插在面包板上。12 电池托盘位于面包板下方。13 摄像头支架和 15 辅助板支架按实物位置调整并固定。

螺钉建议：M3×16 四颗底盘、M3×12 四颗电子托盘、M3×25 两颗电池座、M3×40 一颗后滑靴、M2×8 四颗面包板压条、M2×10 四颗舵机法兰、M2×10 四颗屏幕压条。螺钉长度与孔位还需按选定头型和打印收缩量试配。舵盘中心螺钉使用随舵机配套件。
'''
(root/'03_Assembly/装配与五金.txt').write_text(assembly,encoding='utf-8-sig')
sha=[]
for file in sorted(root.rglob('*')):
 if file.is_file() and 'obsolete' not in file.parts and file.name!='SHA256.txt':sha.append(f'{hashlib.sha256(file.read_bytes()).hexdigest()}  {file.relative_to(root).as_posix()}')
(root/'04_Checks/SHA256.txt').write_text('\n'.join(sha)+'\n',encoding='utf-8')
archive=root.parent/'MilkTeaRobot_PrintPackage_v3.zip'
with zipfile.ZipFile(archive,'w',compression=zipfile.ZIP_DEFLATED,compresslevel=6) as z:
 for file in sorted(root.rglob('*')):
  if file.is_file() and 'obsolete' not in file.parts:z.write(file,arcname=str(file.relative_to(root)))
print('ZIP',archive,'PARTS',len(report),'SIZE',archive.stat().st_size)
