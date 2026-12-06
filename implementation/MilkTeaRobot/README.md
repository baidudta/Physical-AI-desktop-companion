# MilkTeaRobot · 奶茶桌宠

新版按参考图做成黄色圆杯、奶油色肚皮、固定捧腹手臂和右侧杯把。双手与手臂同为黄色，掌心贴腹，四指向内弯曲。杯口敞开。现有 45 × 39 mm 横屏同时显示弯眼和露齿大笑，表情素材来自参考图。面包板需要 100 × 80 mm 的位置，因此笑脸在杯身上比原图小。

| 文件 | 用途 |
| --- | --- |
| [MilkTeaRobot.blend](MilkTeaRobot.blend) | Blender 装配工程，零件可以单独选择、调整或查看 |
| [MilkTeaRobot.glb](MilkTeaRobot.glb) | 带颜色和屏幕贴图的装配预览 |
| [print](print/) | 分件 STL，尺寸单位为 mm，已摆正至打印平面 |
| [双手正面特写](preview/hands.png)、[装配效果](preview/assembled.png)、[俯视](preview/open_top.png)、[拆解图](preview/exploded.png) | 查看手势、敞口和装配层次 |
| [参考笑脸](source/laugh_face.png) | 屏幕横向表情图，用于固件 UI 缩放和配色 |
| [安装与功能接入](docs/integration.md) | 硬件尺寸、装配和软件接入方案 |
| [网格检查](docs/mesh_validation.json) | 每件 STL 的边界、网格闭合和连通结果 |

## 修改尺寸和重新生成

主体最大约 162 × 148 × 172 mm，杯身标称壁厚 3.2 mm。装配高度 218 mm，两轮为 Ø56 × 14 mm。打印前核对屏幕可视区与排线、360° SG90 舵机外壳和舵盘。三维工程中的开发板和电池是安装空间示意。

屏幕与舵机的参考尺寸位于 [parameters.json](source/parameters.json)。几何形状由 Blender 脚本生成。在 `MilkTeaRobot` 目录执行以下命令可重建工程、网格和渲染。

```powershell
blender --background --factory-startup --python source/build_reference_v2.py
```
