# ESP 横屏小助手

## 机器狗手部跟随

新增单摄像头跟随模式。摄像头固定在机器狗身上，通过 USB 接电脑，由电脑本地 MediaPipe 模型识别手掌。开发板的 UART USB 也连接电脑。实体按键和 ICS43434 提供语音启停，全部操作通过按键与语音完成。

照片中的摄像头正面标有 `CAM1-720P-V2`，背面有四芯接口 J1，以及标有 `OUT+ / OUT−` 的音频输出 J2，布局符合套件的 USB 摄像头模块特征。用户现有线束只有黑、红、白、黄四根散线。照片没有清晰的 J1 电源及数据针脚标记，因此目前不能给这四根线逐一指定 USB 信号。请向原卖家索取该型号的 J1 针脚表及匹配的四芯转 USB 数据线；不要按通用 USB 线颜色套用，也不要把 J2 当供电口。

当前程序通过 Windows UVC 采图。确认 J1 的 `5V / GND / D+ / D−` 对应关系后，使用匹配的 USB 数据转接线将摄像头接电脑，不是 USB 转 TTL 串口模块。开发板的 UART USB 另接电脑。本版本尚未实现从开发板 USB Host 摄像头回传图像到电脑，不能仅按上游接线图将摄像头接 GPIO19/20 就运行此跟随模式。

完成 USB 转接后，先在 Windows「相机」中确认画面来自这只 CAM1，再关闭相机应用，运行 `check-camera.cmd`。该入口只采集一张本地图片到 `camera-check.png`，不打开串口或驱动舵机。若电脑还有内置摄像头，可运行 `check-camera.cmd --camera 1`（编号 0–9），确认画面后将该编号填入 `dog.json`。实际 USB 枚举及手部识别仍需实机验证。

机器狗也可通过 ESP32-S3 本机做单帧行人检测。16 MB 固件构建内置乐鑫的 ESP-DL Pico 行人模型。摄像头接 ESP32 的 USB Host 数据脚 GPIO19（D−）和 GPIO20（D+），电脑接主板的 UART USB。安装应用固件后，在本目录运行 `node host/check-person.mjs COM7`，获取画面尺寸、推理耗时和最多 8 个检测框及置信度。`people: []` 表示这一帧处理成功、未检出人。支持照片回传的固件可用 `node host/check-person.mjs COM7 --photo snapshot.jpg` 将同一帧保存到电脑。每次开流后会先跳过至少三帧，并给自动曝光至少 1.5 秒的稳定时间。这两个命令都不触发舵机。

1. 在本目录运行 `powershell -ExecutionPolicy Bypass -File setup-dog.ps1`。需要已安装 Python 3.10–3.12，脚本创建本地识别环境并检验模型。
2. 在 `dog.json` 填实际 COM 号与摄像头编号。五个舵机依次为前左、前右、后左、后右和尾巴，信号接 GPIO17、18、21、47、48。
3. 把机器狗架起，腿部悬空，运行 `node host/dog.mjs --calibrate`。舵机保持配置的中位，最长 30 秒，实体按键可随时停车。断电调整舵盘和连杆，按实际安装调整 `centerUs` 与 `direction`。
4. 完成中位、方向和机械行程核对后，在 `dog.json` 将 `calibrated` 改为 `true`。先以低速度、小步幅测试。四条腿各一个舵机的摆动步态需要结合 v13.7 实物调试。
5. 双击 `start-dog.cmd`。短按录音，说“开始跟随”，再次短按结束录音，看到文字后短按确认执行。跟随过程中短按先停车，再次短按可语音输入。说“停止”并确认也可结束跟随。

四条腿以 `centerUs` 设定的中位为摆动基准，默认 1500 微秒（名义 90°）。`node host/walk-test.mjs` 可执行短走，开始时回中，正常结束时先回中再关闭舵机输出。跟随开始也先回中，失去手掌时回中停车。实体急停和通信故障会立即停止输出。

分段前进测试使用 `node host/walk-test.mjs 2 --staged --swing-percent 90`。参考[桌面宠物的前进例程](https://blog.csdn.net/2402_83438920/article/details/145213286)，两组对角腿依次摆动并回中。摆幅以实机已校准的脉宽为限，测试期间尾巴保持中位。

独立对角直走使用新的六阶段控制器：A组为前左＋后右，B组为前右＋后左。恢复前摆500 µs/s、后推250 µs/s、回中落脚200 µs/s；到位后分别停顿100/100/150 ms。四腿沿用已确认的中位，尾巴保持中位。该入口不修改默认手势跟随程序。

```powershell
# 架空四腿、开启舵机电源后：按前左、前右、后左、后右依次前摆100微秒并回中
node host/walk-test.mjs --check-directions
# 确认四腿实际前摆方向和抬脚正确后，在平整防滑垫上先试1周期
node host/walk-test.mjs 1 --staged --lift-us 100 --push-us 50
# 单周期支撑交换正常后，试2周期
node host/walk-test.mjs 2 --staged --lift-us 100 --push-us 50
# 仅查看参数和阶段，不打开串口
node host/walk-test.mjs 2 --staged --lift-us 100 --push-us 50 --dry-run
# 分步观察：1周期6个步态动作＋2个收尾动作，每步到位后保持3秒，准备归中也保持3秒
node host/walk-test.mjs 1 --staged --lift-us 100 --push-us 70 --step-pause-ms 3000
# 扩大行程诊断：更新支持能力位64的固件后，单独测前左腿，中位两侧各名义90度
# 每15度递增，逐级停留观察；该模式不改变dog.json中的默认走路步幅
node host/walk-test.mjs --check-directions --check-angle-deg 90 --check-leg front-left --check-both-sides
```

姿态每50 ms更新，PWM目标误差须在±3 µs内且两次匹配回读间隔至少100 ms，之后才计算停顿时间。首个匹配回读须在预计运动时间加500 ms内收到，此后另留最多500 ms完成第二次稳定确认；未到位或未完成确认则停车。正常结束先恢复最后后推的一组，再平滑回中，核对中位并保持2秒后关闭输出；实体急停或通信故障直接停车，不强行回中。

测试自动保存到 `.data/walk-tests/`，包括参数、各阶段到位脉宽和停车状态；`physicalObservation` 初始为 `null`，需要现场补充实际抬脚、滑动、侧倒、净位移和偏航，不能把PWM回读当作实物验收。先测100/50微秒；若恢复腿拖地，保持后推50，前摆依次试120、140；确认抬脚正常但前进量小，再试后推70。每次只改一个参数，新出现拖地或晃动就退回上一档。最终连续三轮、每轮5周期，要求每轮向前净位移大于测量误差、无侧倒或持续卡阻，并准确回中。测试命令中的微秒不代表已经测得的舵轴角度。

`--step-pause-ms`接受2000–3000毫秒，仅用于带前摆/后推参数的独立分段试走。保持期间持续发送姿态指令和读取PWM，不关闭输出；到位核验后的完整停顿结束才进入下一步。这是观察模式，其停顿会改变连续步态的平衡表现。一个周期共有8个编号动作（6个步态阶段、B组恢复前摆、全部回中）；多周期为`6×周期数＋2`。日志包含每步序号、相对上一姿态的实际指令变化量`changeUs`、相对中位目标`targetPose`、停顿时长，以及待现场填写的`stepObservations`。旁置同名`.json.stop`文件可请求停车，实体按键和Ctrl+C仍直接停车。

角度诊断按SG90参考映射500/1500/2500微秒对应名义0/90/180度，中位两侧各90度即偏移±1000微秒。该映射见[Renesas SG90控制示例](https://www.renesas.com/ja/document/apn/1057-servo-motor-control)，不是本机实测标定结果；不同舵机的实际角度需现场核对。扩大行程固件保留500微秒/秒限速、350ms通信租约和实体急停，配置及输出均限制在500–2500微秒，中心偏置导致端点越界的配置会被拒绝。默认走路配置仍为原中位与100微秒摆幅，独立走路的前摆/后推参数上限仍为180微秒。`--check-leg`还可选`front-right`、`rear-left`、`rear-right`，省略则逐只测四腿；`--check-amplitude-us`可直接指定30–1000微秒的诊断偏移，不能与`--check-angle-deg`同时使用。

专用L键控制：双击 `start-l-replay.cmd`，或在终端运行 `node host/replay-hotkey.mjs`。聚焦该窗口、切到英文输入法，按L触发一次四腿仿真派生连续步态。主动作1.6秒，前后有归中核验，正常结束回中保持2秒并关闭输出。运行中重复按键不排队，长按L的自动重复会被忽略；Esc或Ctrl+C退出并请求立即停车。按键只在该窗口生效，空闲时不占用COM7；不能与跟随程序同时控制串口。首次演示可用 `node host/replay-hotkey.mjs --play-once`，完成后窗口继续等待L。运行状态保存在 `.data/replay-hotkey/state.json`，每次动作的实物反馈仍需现场记录。

连续步态参数在 `harmonic-gait.json`，复用交接包 `dog_usb.ino` 中标注seed 37的角度公式：原频率2.0400077Hz取65%，角度取20%，前450ms渐入、后350ms渐出；偏移限制中位±100微秒、变化率400微秒/秒，尾巴保持中位。`usPerDegree`暂用1000/90的名义映射，配置与日志明确标记未做每腿脉宽/角度实测；不能当成实测标定或原仿真行走成绩。原包的GPIO空配置、115200文本协议和Arduino固件均不用于现机，继续通过现有921600二进制协议发送CRC及启动nonce绑定的姿态指令，无需重新烧录。

连续动作按实时时钟计算目标，不逐帧等待到位；目标发送请求间隔20ms，实际间隔受Windows串口桥影响并逐帧记录。最大允许间隔200ms，PWM回读仍受500ms超时和幅度检查约束，底层350ms租约及实体急停继续生效。动作结束后恢复逐姿态到位核验，再回中停车。日志记录期望轨迹、限速后的发送目标、PWM采样和实际发送间隔；旧的第6–8步播放器保留在 `host/replay-last-three.mjs`，不再是L键默认动作。

持续模式：`node host/continuous-walk.mjs`读取当前步态选择；没有 `gait-controller.json` 时使用原档，渐入后一直按同一频率运行，不设轮数、不在1.6秒时渐出或停车。持续模式独占串口，启动前退出L键播放器。运行状态、PID、正常停止文件路径和立即停车文件路径写入 `.data/continuous-walk/state.json`；每秒将轨迹摘要、回读和发送间隔追加到同目录JSONL，避免内存无限积累。双击 `stop-continuous.cmd`或写入状态中的`stopFile`可请求正常回中并关闭输出；实体急停、通信/回读异常或写入`emergencyFile`直接停车，不强行回中。控制器不自动重启故障动作。该模式表示持续执行候选步态，是否实际向前移动仍由现场观察确定。

当前部署的采样轨迹：`gait-controller.json`选择 `sampled-cycle`，源数据快照为 `one-cycle-angles.json`，保存原始文件SHA-256。持续控制和L键短播优先使用该选择，`--larger`不会额外放大这份轨迹。四腿按FL/FR/RL/RR映射GPIO17/18/21/47；`target_deg`是相对MJCF关节零位的绝对角度偏移，每行独立转换为 `centerUs + direction × target_deg × usPerDegree`。`actual_deg`是仿真响应记录，未用于控制。沿用1500微秒中位和名义1000/90微秒每度，因此真实关节零位和角度仍需实测核对。

采样档先上传25帧并回读帧数、周期和CRC，启动时移动到片段起始姿态，再由主板按本地20ms控制时钟执行。周期以490194微秒取模，不把25帧硬循环为500ms；周期边界处末帧持续到下一次原控制时钟更新。新指令6上传、7启动（可选单次时长）、8保活、9暂停保持；类型8/23请求和回读轨迹状态，旧固件会在配置/解锁前被拒绝。持续模式无次数或时长限制；L键执行一个490.194ms片段，随后回中并关闭PWM。行程完整转换，无额外缩幅、速度限制或逐行累加；配置行程不足时拒绝执行。保留350ms通信租约、CRC/启动nonce、每腿PWM范围、回读超时和实体急停。部署使用未解锁模式上传，上传和校验本身不会启动运动。

较大摆幅持续档：`node host/continuous-walk.mjs --larger`读取 `harmonic-gait-large.json`。当前角度系数60%，先按±300微秒截断，再对前腿乘1.2、后腿乘0.5，因此前腿偏移限幅±360微秒、后腿±150微秒。频率仍为2.0400077Hz的65%，后腿偏置参数仍为0.6。倍率会同时缩放平均偏置和振幅，不能视为完整原仿真复现。L键短试仍使用原档。

当前较大摆幅档设有 `slewLimited: false`：主机直接发送限幅后的目标，使用指令5绕过固件500微秒/秒步态限速。启动前必须收到固件能力位128；旧固件会在配置和解锁前被拒绝。配置中的 `slewUsPerSecond` 和 `frontSlewUsPerSecond` 在此模式不参与步态限速。指令4仍保留原有限速，用于原档、校准及回中停车。两种模式都保留500–2500微秒输出边界、配置行程检查、350ms租约、CRC/启动nonce和实体急停；步态还检查每腿幅度和通信时序。取消软件限速改变指令跟踪方式，舵机实际速度和负载能力仍需实测。

单只手掌在画面左、右侧时控制转向。手掌居中且画面中变小时向前跟随，变大时后退，处于目标大小附近时站立。该大小是图像比例，需在实际镜头、手掌和距离下调整 `targetPalmWidth`。两只手、丢手、低置信度、超时或摄像头退出时停车。下位机控制命令停止超过 350 ms 后关闭舵机 PWM，实体按键按下也直接关闭 PWM。

舵机使用与主板共地的独立稳压电源，按 SG90 实物规格配置。3.7 V 电芯及充电模块需另配适用的稳压供电方案。先在平整地面、腿部行程确认后测试。正常小助手模式继续使用 `start.cmd`，两个模式交替运行并各自独占串口。

手部识别模型已打包，识别在电脑本地运行。按键语音转写沿用 `.env` 的 API 配置。当前实现和固件已通过软件检查，真实摄像头识别、五舵机转向及行走效果需要实机校准验证。

[MediaPipe Hand Landmarker](https://developers.google.com/edge/mediapipe/solutions/vision/hand_landmarker?tab=Python) · [SG90 原厂参数](https://towerpro.com.tw/product/sg90-7/)

基于 ESP-Claw 面包板参考板和现有 Codex 伴伴。小屏外形约 45 × 39 mm，**横屏 320 × 240**。Windows 负责识别当前 Agent、生成中文画面、转写语音和播放完成音。开发板通过标有 **UART** 的 USB 接口收发状态和麦克风录音。

新版作为当前项目的子目录运行，复用父目录的 Codex 记录解析、公开计划和转写模块。

已生成合并烧录镜像 `dist/esp-agent-esp32s3-16mb-320x240.bin`，大小 16 MiB。烧录起始地址为 `0x0`，参数为 ESP32-S3、16 MB Flash、DIO、80 MHz。应用镜像校验与分区容量检查已通过。SHA-256 和简要烧录说明同在 `dist/`。设备端功能与五类 PC 客户端的端到端联调仍待验证，语音转写需要电脑端配置密钥，完成音由电脑播放。

## 先看横屏预览

Windows 端需要 Node.js 22+。在新版目录运行以下命令，生成使用固定样例的 `preview.png`。

```powershell
node host/main.mjs --demo
node --test host/companion.test.mjs
```

实机前可运行 `node host/main.mjs --preview`，切换到目标 Agent 窗口，查看每次更新的 `preview.png`。正常模式会跟随前台窗口或前台标签页，关闭后停止。旧网页的聊天选择与绑定仍由网页单独管理。

## 面包板接线

先核对主板模组丝印及屏幕背面的型号和端子文字。以下使用 ESP32-S3-DevKitC-1 和官方面包板图中的 **ST7789 SPI**。主板从电脑 USB 供电。前屏、麦克风与按键共地。

| 外设 | 模块标记 | 开发板端子 |
|---|---|---|
| ST7789 | VCC / GND | 3V3 / GND |
| ST7789 | SCL 或 SCK / SDA 或 MOSI | GPIO4 / GPIO5 |
| ST7789 | RST 或 RES / DC / CS / BLK | GPIO6 / GPIO7 / GPIO15 / GPIO16 |
| ICS43434 | VDD / GND / L/R 或 SEL | 3V3 / GND / GND |
| ICS43434 | SCK 或 BCLK / WS 或 LRCLK / SD 或 DOUT | GPIO10 / GPIO11 / GPIO12 |
| 小按键 | 常开触点的两端 | GPIO13 / GND |

ICS43434 接左声道，固件以双时隙 32 位 I²S 读取左侧样本，再转换为 16 kHz 单声道 PCM。GPIO13 已开启内部上拉。机器狗 v13.7 上壳已有前屏开窗，装壳前请用实物核对视区、PCB 固定孔、排针与线束空间，留出麦克风底部声孔。首次联调只接主板、屏、麦克风和按钮，SG90、18650 和充电模块留给机器狗的供电与运动子系统。

[ESP-Claw 面包板组装](https://esp-claw.com/zh-cn/tutorial/assemble/) · [ICS43434 数据手册](https://invensense.tdk.com/wp-content/uploads/2016/02/DS-000069-ICS-43434-v1.2.pdf)

## 编译与烧录

固件补丁在 `firmware/`，官方源码在 `upstream/`。参考 ESP-Claw 的构建文档，在 ESP-IDF **v5.5.4** 环境安装 `esp-bmgr-assist` 后，从新版目录运行以下命令。

```powershell
node prepare.mjs 16MB
Set-Location upstream/application/edge_agent
idf.py bmgr -c ./boards -b esp32_S3_DevKitC_1_16MB_pc_companion
idf.py -B build-pc-companion -D CMAKE_NINJA_FORCE_RESPONSE_FILE=ON build
idf.py -B build-pc-companion -p COM7 flash
```

- COM7 实测为 **ESP32-S3、16 MB Flash、8 MB PSRAM（3.3 V）**，上面的命令用于这块开发板。准备脚本也提供 `N32R16V` 和 `8MB` 选项，其他开发板需按实物另建构建目录和 sdkconfig。
- `COM7` 是示例。插拔标有 **UART** 的接口，在设备管理器「端口」中找新出现的串口。烧录结束后退出串口监视器，再启动 PC 桥接。
- UART0 用于输出画面和接受录音，板级配置关闭串口 REPL 和常规控制台。保持上游板的 ST7789 横屏方向。
- 若 Windows 工具链在含中文的路径报 `cannot find crt*.o`，可从新版目录用 `subst Q: (Get-Location).Path` 临时映射到未占用的盘符，让 ESP-IDF 和编译器使用纯英文路径。构建前设置 `$env:PYTHONUTF8='1'`。退出该盘符后可以执行 `subst Q: /d` 撤销映射。
- Windows 的保留文件名导致官方源码直接检出时遇到 `aux.electra.md`。本目录已展开固定提交 `50072775cfa20d7ce25a9b27591d9d7c8b9dbab5`，跳过这份红外协议说明及别名 `CLAUDE.md` 符号链接。固件源码和派生板配置均已保留。

[ESP-Claw 源码构建](https://esp-claw.com/zh-cn/reference-project/build-from-source/) · [ESP-Claw 固定提交](https://github.com/espressif/esp-claw/tree/50072775cfa20d7ce25a9b27591d9d7c8b9dbab5)

## 启动和使用

```powershell
Copy-Item config.example.json config.json
Copy-Item .env.example .env
```

在 `config.json` 填好实际 COM 号。在 `.env` 配置 `OPENAI_TRANSCRIPTION_API_KEY` 后运行 `start.cmd`。录音只在短按后开始，音频通过 USB 到 Windows，由 Windows 调用 OpenAI 转写。只查看任务时无需转写密钥。PC 麦克风是备选，在 `config.json` 将 `microphone` 改为 `pc` 后填 `pcMicrophoneName`，可用 `ffmpeg -list_devices true -f dshow -i dummy` 查看设备名。

短按小按键依次开始录音、结束录音、确认转写。最长录音约 10 秒。显示「取消」时，按住约 0.8 秒再松开。切换会话会清理草稿。风险词命中、权限待处理或客户端没有可确认的发送控件时，短按只复制文字，需要回电脑核对和粘贴。授权和审批在原 Agent 窗口处理。

观察到当前会话新一轮任务成功结束时，Windows 播放由 `捧腹提示音.mp4` 转换的 `assets/finish.wav`。

## Agent 接入范围

| PC Agent | 当前接入方式 |
|---|---|
| Codex | 识别到前台已选会话后，用唯一匹配的会话读取官方本地记录和原伴伴的公开计划，按真实回合状态提示。Windows Terminal 可用标题 `Codex <会话 UUID>` 精确匹配。 |
| Claude Code | 原生 CLI 可用 `node <新版目录>/host/claude-session.mjs <会话 UUID>` 附加会话级 hooks。已有会话加 `--resume`。把对应 Windows Terminal 标签名固定为脚本打印的 `Claude Code <会话 UUID>`。可显示项目、工具步骤状态、审批和最终回复摘要。 |
| DeepSeek Harness、Antigravity、WorkBuddy | 提供 Windows UI Automation 的进程识别与匹配规则。当前会话、摘要和发送能力取决于客户端暴露的控件。规则初值需要按安装版本联调。 |

桌面版通过 Windows UI Automation 识别公开控件。请在 `config.json` 为目标客户端配置会话、项目、公开消息、忙碌、审批与输入控件的可访问名称或 AutomationId 正则。会话、输入框和发送按钮必须可唯一匹配。终端类的保守回退是复制文字。通用 UIA 情况下，只在观察到忙碌转空闲且出现新的公开消息后尝试响铃。无法确定会话的窗口显示「此客户端未公开选中的会话」。当前尚未完成这五个客户端的实机联调。
