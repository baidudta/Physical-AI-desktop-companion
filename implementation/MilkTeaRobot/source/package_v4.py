from pathlib import Path
import csv
import hashlib
import json
import struct
import zipfile

ROOT=Path(__file__).resolve().parents[1]
PACKAGE=ROOT/'PrintPackage_v4_TwoScrews'
report=json.loads((PACKAGE/'04_Checks/mesh_checks.json').read_text())
fasteners=json.loads((PACKAGE/'04_Checks/fasteners.json').read_text())
assert fasteners['servo_center_screws']==2
assert fasteners['other_screws']==0 and fasteners['nuts']==0
assert len(report)==14

(PACKAGE/'00_先读我.txt').write_text('''奶茶机器人 v4 · 两颗螺丝版

全机仅使用两颗舵机随附的舵盘中心螺丝，每只舵机一颗。其他位置用定位槽、定位销、尼龙扎带和胶固定，螺母数量为零。

01_STL 共有 14 个独立打印件，每个文件打印 1 件。全部以毫米为单位，导入切片软件后保持 100% 比例。最大杯身单件约 162×148×172 mm，适合 220×220×250 mm 打印机。
建议 0.4 mm 喷嘴、0.2 mm 层高、3至4道墙、15至20%填充。内部底盘、托盘建议 PETG，外观件可用 PLA。杯身弧底、手臂、杯把、底盘一体滑靴和电池架脚部需要检查悬垂支撑。具体温度和支撑参数使用耗材及打印机配置。

底盘和杯身通过定位销加胶固定。电子托盘放在四个定位座上，用可移除胶点防止震动跳出。屏幕只在 PCB 边缘用可移除泡棉胶固定。电池用独立绝缘电池座，再用扎带压紧。所有固定方式详见 03_Assembly/装配说明.txt。

数字检查已通过闭合网格、单体连通、正向体积、打印尺寸和静态实体干涉检查。模型验证未包含打印收缩、实际舵盘偏置、胶的拉脱强度及实物载荷测试。轮子先打印一只，装配原配舵盘，确认中心螺丝可达、径向定位和转动间隙后，再打印另一只及大件。
''',encoding='utf-8-sig')

(PACKAGE/'03_Assembly/装配说明.txt').write_text('''装配顺序和固定材料

需准备
1. 两颗原配舵盘中心螺丝，规格以各自舵机为准。
2. 2.5 mm 宽尼龙扎带，建议准备 16 根。舵机机身每只两根，面包板两根，电池座两根。轮子舵盘和辅助板按实际配件安排。
3. 适用于所选打印材料和舵盘塑料的胶、可移除泡棉双面胶。先在余料上确认粘接效果。舵盘粘接时避免胶进入输出轴。
4. 两只 360° SG90 舵机及各自原配舵盘、现有 ESP32、屏幕、面包板、绝缘电池座和其他电子器件。

A. 舵机及轮子
将舵机机身贴入 07 底盘的三面定位槽，输出轴朝外。槽壁承受机身转动，扎带从底盘两对长孔穿过，绕舵机机身压紧，每只两根。线从内侧引出并穿杯底线孔。
把配套舵盘放入 09 轮子的内侧凹槽。轮上四个小孔为扎带穿孔，按舵盘实际叶片位置穿带锁住，并配合胶固定舵盘与轮子。不要将扎带压在输出轴上。所提供的轮子采用通用舵盘凹槽，尚未取得实物舵盘叶片尺寸，如叶片无法覆盖穿带位置，应在首次轮子试配后调整孔位。
从轮外侧中央孔伸入螺丝刀，将原配中心螺丝拧入舵机输出轴。每只轮子只使用这一颗螺丝。先确认轮子同心、无晃动且中心螺丝可正常啮合，再点动。胶固化并验证转动后再装杯身。

B. 杯底与电池
12 电池架的两只脚粘在杯内底面。独立绝缘电池座放入电池架，以两根扎带固定，接线端保持可接触。不要把胶直接涂在电芯上。
07 底盘的四个圆销对准杯底孔，先空配并修整毛边，再在平面接触处涂胶贴合。07 的后滑靴已经和底盘连成一个打印件。

C. 电子托盘
把 100×82×10 mm 面包板放在 11 托盘的定位边内，用两根扎带从板子空闲边缘绕过。避开插针和元件。ESP 板安装在面包板上。
托盘从杯口放下，四个销插入杯内支撑座，按需要加少量可移除胶点，便于以后从杯口取出。预留 USB 插头及线材空间。

D. 屏幕与其他配件
16 内框贴合杯身内部平区。屏幕前面按 45×39 mm 外形安排，正面视窗假定 39×31 mm。先试放屏幕，再在 PCB 无元件边缘使用可移除泡棉胶定位。02 前框固定在杯外。调整屏幕厚度时用泡棉填隙，避免挤压玻璃。
13 摄像头板架、15 辅助小板架采用胶或扎带固定。镜头对正正面孔。麦克风声孔朝向杯身声孔。
06 奶油色肚皮、04 杯把和左右 05 黄色手臂沿配合面试贴、粘接。此版本为固定捧腹姿势。

已核对的硬件参考
ESP32 63.5×28×5 mm、面包板100×82×10 mm、SG90机身法兰外形来自用户提供的机器狗硬件参考。屏幕45×39 mm来自用户确认。舵盘叶片、屏幕总厚度、摄像头板和电池座的实物尺寸仍需试装。硬件参考只用于空间核对，奶茶外形和部件按奶茶结构设计。
''',encoding='utf-8-sig')

(PACKAGE/'05_FitChecks/试配顺序.txt').write_text('''低耗材试配顺序
1. 打印一只 09 轮子，核对原配舵盘、穿带位置和中心螺丝。
2. 打印 16 屏幕内框与 02 外框，核对实际窗口及 PCB 边缘。
3. 打印 11 电子托盘，放入面包板并检查接线和扎带位置。
4. 打印 07 底盘，验证舵机定位和扎带路径。
5. 试配通过后打印杯身及外观件。

模型中轮子与底盘名义最小轴向间隙为3 mm，实际需包括扎带头、舵盘和轴的偏置一起核对。扎带头向内/向上避开转动轮子。完整机体重心和舵机承载需装入电池与开发板后验证。
''',encoding='utf-8-sig')

with (PACKAGE/'04_Checks/parts_manifest.csv').open('w',newline='',encoding='utf-8-sig') as f:
    writer=csv.writer(f);writer.writerow(['STL','数量','打印外包mm','固定说明'])
    for row in report:
        writer.writerow([row['part']+'.stl',1,' × '.join(map(str,row['print_size_mm'])),row['note']])

expected={row['part']+'.stl' for row in report}
assert {p.name for p in (PACKAGE/'01_STL').glob('*.stl')}==expected
for row in report:
    data=(PACKAGE/'01_STL'/(row['part']+'.stl')).read_bytes()
    assert len(data)==84+50*struct.unpack_from('<I',data,80)[0]
    assert row['nonmanifold']==0 and row['components']==1 and row['stl_volume_mm3']>0
    assert max(row['print_size_mm'])<220

files=[p for p in PACKAGE.rglob('*') if p.is_file() and p.name!='SHA256.txt']
(PACKAGE/'04_Checks/SHA256.txt').write_text('\n'.join(f'{hashlib.sha256(p.read_bytes()).hexdigest()}  {p.relative_to(PACKAGE).as_posix()}' for p in sorted(files)),encoding='utf-8')
archive=ROOT/'MilkTeaRobot_v4_TwoScrews_PrintPackage.zip'
with zipfile.ZipFile(archive,'w',zipfile.ZIP_DEFLATED,compresslevel=6) as z:
    for file in sorted(PACKAGE.rglob('*')):
        if file.is_file():z.write(file,file.relative_to(PACKAGE))
with zipfile.ZipFile(archive) as z:
    assert len([n for n in z.namelist() if n.startswith('01_STL/') and n.endswith('.stl')])==14
    assert json.loads(z.read('04_Checks/fasteners.json'))['other_screws']==0
print('VERIFIED',archive,archive.stat().st_size,'14 STLs, 2 screws, 0 nuts')
