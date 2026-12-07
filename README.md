# Physical AI Desktop Companion

**AI 桌宠** —— 打通软件与硬件，让 AI 能感知物理环境并以真实的动作做出回应。

<img src="images/01-assembled-companion.jpg" alt="组装完成的 AI 桌宠" width="100%">

## 项目定位测试

**Agent 提效 + 娱乐化**。在用户与 Agent 交互的空档期，提供有价值的陪伴与反馈，而不是让用户对着屏幕发呆。

## 核心需求

用户在与 Agent 对话时，往往存在大量等待时间（思考、执行、生成中），不知道该做什么。桌宠填补这段空白。

## 产品功能

### 与 Agent 协同

| 能力 | 说明 |
| --- | --- |
| 状态可视化 | 显示 Agent 的工作进度与工作状态 |
| 任务提醒 | 提示需要输入、或任务/结果已完成 |
| 语音交互 | 语音输入与语音输出 |
| 口头指令 | 通过语音直接下达指示 |
| 快捷控制 | 简单按键操作 |

### 娱乐互动

- **智能语音交流**：自然对话，随时闲聊
- **动态机器人**：会动的小机器人，带来生命感
- **触摸交互**：通过触摸获得真实反馈
- **角色化形象**：可接入网络流行动画角色（哈基米、奶龙等），或猫、狗等小动物

## 项目实拍

| | |
| :---: | :---: |
| <img src="images/01-assembled-companion.jpg" alt="组装完成的桌宠" width="100%"> | <img src="images/02-companion-with-dog-figure.jpg" alt="搭配小狗摆件" width="100%"> |
| **组装完成**：3D 打印六边形机身，正面 ESP 小屏实时显示 Codex 任务进度 | **角色化形象**：机身顶部可摆放奶娃等摆件，屏幕同步显示任务计划 |
| <img src="images/03-assembly-team.jpg" alt="团队组装" width="100%"> | <img src="images/04-servo-frame.jpg" alt="舵机骨架" width="100%"> |
| **团队协作**：现场组装机器狗结构与电路 | **舵机骨架**：3D 打印框架、四足舵机与走线 |

> 中途状态：组装调试期间用胶带临时固定摄像头与线材，最终成品见上方。

## 已实现内容

项目已完成从软件 Agent 链路到实体桌宠原型的完整闭环：

| 模块 | 内容 | 位置 |
| --- | --- | --- |
| 软件助手 | 「Codex 伴伴」本地网页，把长程任务显示为步骤队列/树状图，支持文字与语音指令、聊天进度同步、完成提示音 | [`implementation/`](implementation/README.md) |
| ESP 小屏 | 实体小屏实时显示 Codex 任务状态，由独立入口启动并与主机通信 | [`implementation/agent_new/`](implementation/agent_new) |
| 机器狗控制 | 四足舵机步态控制、Windows 真机操控与键盘控制 | [`implementation/esp-display-agent/`](implementation/esp-display-agent)、[`真机操控交接/`](真机操控交接) |
| 仿真训练 | MuJoCo 机器狗模型、强化学习训练与步态评估 | [`mujoco_dog/`](mujoco_dog) |
| 结构与外壳 | 完整 3D 打印包、螺丝规格与装配说明 | [`机器狗_v13_7_完整打印包_20261204/`](机器狗_v13_7_完整打印包_20261204) |
| 奶茶形象 | 奶茶桌宠建模脚本、参数与 Blender 工程 | [`implementation/MilkTeaRobot/`](implementation/MilkTeaRobot) |
| 物料与展示 | 项目海报、路演 PPT、演示视频 | [`海报/`](海报)、`实体AI桌宠_济客松路演_v2.pptx`、`行走.mp4` |

## 仓库结构

```text
implementation/      Codex 伴伴网页与本地服务、ESP 小屏助手、机器狗控制、奶茶建模
mujoco_dog/          MuJoCo 机器狗模型、训练与评估
真机操控交接/        Windows 真机操控程序、板端代码与测试
images/              README 项目实拍
海报/                各版本项目海报
机器狗_v13_7_完整打印包_20261204/   3D 打印结构件与装配文件
```

## 为什么是硬件

**Q：硬件桌宠相比软件桌宠优势在哪里？**

A：提供真实的互动体验，无需长时间盯着屏幕，既娱乐又放松。

## 项目资产

### Espressif Edge AI 开发套件

| 物品 | 数量 | 备注 |
| --- | --- | --- |
| 面包板 | 2 | |
| 主板 | 1 | |
| 小显示屏 | 1 | |
| 灯带 | 1 | |
| 小摄像头 | 1 | |
| 小电机 | 1 | |
| 小按键 | 1 | |
| 温湿度传感器 | 1 | |
| 导线 | 若干 | |

### 自费购买

| 物品 | 数量 | 状态 | 备注 |
| --- | --- | --- | --- |
| 螺丝刀套件 | 1 | 已采购 | |
| 镊子 | 1 | 已采购 | |
| 麦克风 | 1 | 已采购 | ICS43434 |
| 舵机 | 若干 | 已采购 | 四足驱动 |
| 电池 | 1 | 已采购 | 3.7V 18650 动力电池，1000mAh |

## 参考与同类项目

| 项目 | 亮点 | 可借鉴方向 |
| --- | --- | --- |
| [哈基米机](https://oshwhub.com/eda_gqvzlprk/project_cnbmkbjc) | 桌宠形象呈现 Codex / CC / 龙虾等 Agent 的后台工作状态，支持语音下指令、自定义形象与小组件 | 与本项目定位最接近，可直接参考 Agent 状态呈现方式 |
| [智能陪伴机器狗](https://oshwhub.com/twowinter/robotdog) | 面向儿童，融合声纹识别、自然语言理解与情感交互，可识别家庭成员声音并执行握手、行走等动作 | 多模态交互与情感化表达；真实运动能力 |
| [ESP-VoCat 喵伴](https://oshwhub.com/esp-college/echoear) | 乐鑫 × 火山引擎扣子大模型打造的 AI 开发套件，面向玩具、智能音箱等语音交互产品 | 大模型语音链路与软硬件一体化参考方案 |

## 学习资料

- [乐鑫科技官网](https://www.espressif.com) —— 芯片、开发板、SDK 与文档的官方入口
- [乐鑫科技 Espressif 教学视频（Bilibili 合集）](https://space.bilibili.com/538078399/lists/1383004?type=season) —— ESP 系列芯片与开发套件的入门/进阶教程
- [ESP32-S3-DevKitC-1 开发板文档](https://docs.espressif.com/projects/esp-dev-kits/zh_CN/latest/esp32s3/esp32-s3-devkitc-1/user_guide_v1.1.html#id1) —— 乐鑫官方开发板说明，硬件选型与开发环境搭建

## 项目状态

**已完成原型交付（2026-12）**。软件 Agent 链路、ESP 小屏状态显示、四足机器狗行走与真机操控均已跑通，实体桌宠完成组装并现场演示。
