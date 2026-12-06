# 代码目录

本次上传的核心实现放在 [`implementation/`](implementation/README.md)。保留仓库原有 README、驱动包和机器狗打印归档。

| 路径 | 内容 |
| --- | --- |
| `implementation/src/`, `public/`, `server.mjs` | Codex 伴伴网页与本地服务 |
| `implementation/test/`, `scripts/` | 测试与公开进度脚本 |
| `implementation/agent_new/` | ESP 小屏助手的现用启动入口及主机/板端源码 |
| `implementation/esp-display-agent/` | 机器狗与 ESP 小屏控制、固件改动、模型和测试 |
| `implementation/MilkTeaRobot/` | 奶茶桌宠的建模脚本、参数与 Blender 工程 |
| `implementation/机器狗_Windows真机操控交接/` | 真机操控示例、板端程序和测试 |

## 复现

在 `implementation/` 中使用 Node.js 22+ 与 Codex CLI，运行 `npm run check`、`npm test`、`npm start`。配置从 `.env.example` 与各子目录的 `config.example.json`、`dog.example.json` 创建，填入本机设备与密钥。设备功能需要相应硬件及 ESP-IDF、Python 环境，详情见各子目录 README。

ESP 固件的完整第三方上游源码没有复制进仓库。按 `implementation/esp-display-agent/README.md` 准备 [Espressif esp-claw](https://github.com/espressif/esp-claw) 于 `implementation/esp-display-agent/upstream/`，固定提交 `50072775cfa20d7ce25a9b27591d9d7c8b9dbab5`，再运行 `prepare.mjs` 应用本项目改动。上游许可证见其仓库。

本次仅加入核心源码与必要模型。旧版本、编译输出、虚拟环境、预览与打印成品、运行数据和本机配置均未加入；机器狗打印成品已有仓库根目录归档。
