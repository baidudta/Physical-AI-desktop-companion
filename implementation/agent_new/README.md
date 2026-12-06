# ESP 小屏助手

双击 `start.cmd` 启动目录内的最新版 `ESP0.1.1/ESP0.1.1/esp-display-agent`。实际配置位于该目录的 `config.json`，使用 `COM7` 和电脑内置 Realtek 麦克风阵列。ESP32 的 UART USB 和实体按键用于连接小屏及触发录音。

当前已关闭完成笑声：`completionSoundEnabled: false`。进度语音通过板子外接喇叭播放，`progressSpeech.intervalSeconds: 60` 表示每60秒检查一次，有新的公开步骤进展才播报一句；相同进度不重复，录音时暂停，切换聊天后取消尚未播放的旧语音。

每次启动并连接到扬声器后先自我介绍一次，内容可用 `progressSpeech.introductionText` 修改，设置 `startupIntroduction: false` 可关闭。介绍结束后按一分钟间隔播报进度。语音先做响度归一化，再应用 `volumeGain: 1.6` 并限幅；可在0.1–3之间调整增益。

当前音色为 `zh-CN-YunxiaNeural`，语速 `-8%`、音高 `+16Hz`，属于可爱卡通风格的近似奶声。语音合成需要联网，只向在线服务发送待播报的公开步骤文字，不发送聊天正文。运行依赖已安装在项目 `.data/tts-runtime`；断网或合成失败时保留小屏显示，并等待下一次播报时机重试。

带机器狗控制的兼容固件使用独立音效和动态语音指令，保留电机和摄像头协议；构建入口为最新版目录中的 `board-audio/build-integrated-chime.mjs`。录音需要 `ffmpeg`。完成笑声开关和进度语音开关互相独立，关闭进度语音可设 `progressSpeech.enabled: false`。

小屏显示可录音时，短按开始录音，对着电脑说话。再次短按结束，核对小屏上的转写文字后再确认。电脑录音使用最新版 `config.json` 中的 `pcMicrophoneName`，转写读取最新版目录中的 `.env`。

录音测试约两秒，期间可以说一句话，采样仅在内存处理，不调用转写。手动运行 `--test-sound` 会测试原完成音效，需要连接开发板；当前开发期间请保持笑声关闭，不运行此测试。

```powershell
.\start.cmd --test-sound
.\start.cmd --test-mic
```

音频输出可在 Windows「设置 → 系统 → 声音」中选定。麦克风可在同一页面测试，应用访问权限位于「设置 → 隐私和安全性 → 麦克风」。换用其他电脑麦克风时，可用 `ffmpeg -list_devices true -f dshow -i dummy` 查看设备名称。

本目录复用上一级 `src` 中的会话读取和转写模块。
