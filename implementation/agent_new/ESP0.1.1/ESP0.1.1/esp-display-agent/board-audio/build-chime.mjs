import { execFileSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const source = fileURLToPath(new URL('.', import.meta.url));
const app = resolve(source, '..');
const base = resolve(process.argv[2] || '');
const build = 'Q:/upstream/application/edge_agent/build-pc-companion';
const tool = 'Q:/.toolchain/tools/xtensa-esp-elf/esp-14.2.0_20260121/xtensa-esp-elf/bin/xtensa-esp32s3-elf-';
const python = 'Q:/.toolchain/python_env/idf5.5_py3.12_env/Scripts/python.exe';
const outputName = 'esp-agent-esp0.1.1-uac-camera.app.bin';
const stage = `Q:/.data/esp011-chime-${randomUUID()}`;
const run = (command, args, cwd = build) => execFileSync(command, args, { cwd, stdio: 'inherit', windowsHide: true });

if (!process.argv[2] || !existsSync(join(base, 'upstream/application/edge_agent/build-pc-companion/build.ninja'))) {
  throw new Error('请传入已构建过 ESP32-S3 16 MB 固件的 esp-display-agent 工作目录');
}
if (existsSync('Q:/')) throw new Error('请先释放 Q:，ESP-IDF 编译工具使用此路径映射');
run('subst', ['Q:', base], source);
try {
  mkdirSync(stage, { recursive: true });
  for (const name of ['pc_companion.c', 'pc_companion.h', 'pc_chime.c', 'pc_chime.h', 'pc_camera_probe.c', 'pc_camera_probe.h']) {
    copyFileSync(join(source, name), join(stage, name));
  }
  const mainDir = 'Q:/upstream/application/edge_agent/main';
  const entryPoint = readFileSync(join(mainDir, 'main.c'), 'utf8');
  if (entryPoint.split('pc_companion_start()').length !== 2) throw new Error('无法唯一定位小屏助手启动入口');
  writeFileSync(join(stage, 'main.c'), entryPoint.replace('pc_companion_start()', 'pc_companion_start(s_hw_registry)'));
  run('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-nostdin', '-i', join(app, 'assets/1.mp3'),
    '-ac', '1', '-ar', '16000', '-f', 's16le', 'chime.pcm'], stage);
  const pcm = readFileSync(join(stage, 'chime.pcm'));
  if (!pcm.length || pcm.length % 2 !== 0 || pcm.length > 640000) throw new Error('板端提示音 PCM 长度不正确');
  writeFileSync(join(stage, 'chime.S'), [
    '.section .rodata.pc_chime, "a"', '.balign 2', '.global pc_chime_pcm_start, pc_chime_pcm_end',
    'pc_chime_pcm_start:', '.incbin "chime.pcm"', 'pc_chime_pcm_end:', '',
  ].join('\n'));

  const database = JSON.parse(readFileSync(join(build, 'compile_commands.json'), 'utf8'));
  function compilerFlags(file) {
    const entry = database.find(item => basename(item.file) === file);
    if (!entry || !entry.command.includes(' -o ')) throw new Error('缺少 ESP 组件编译命令：' + file);
    return entry.command.slice(entry.command.indexOf(' ') + 1, entry.command.lastIndexOf(' -o '))
      .replaceAll(base, 'Q:').replaceAll(base.replaceAll('\\', '/'), 'Q:');
  }
  const includes = [
    mainDir,
    'Q:/upstream/components/common/audio_hub/include',
    'Q:/upstream/components/common/claw_hw_registry/include',
    'Q:/upstream/application/edge_agent/managed_components/tda-2030__claw_video/include',
  ];
  writeFileSync(join(stage, 'compile.rsp'), compilerFlags('pc_companion.c') + includes.map(path => ' -I' + path).join(''));
  for (const name of ['main', 'pc_companion', 'pc_chime', 'pc_camera_probe']) {
    run(tool + 'gcc.exe', ['@' + stage + '/compile.rsp', '-o', stage + '/' + name + '.c.obj',
      '-c', stage + '/' + name + '.c']);
  }
  run(tool + 'gcc.exe', ['-c', 'chime.S', '-o', 'chime.S.obj'], stage);
  copyFileSync(join(build, 'esp-idf/main/libmain.a'), join(stage, 'libmain.a'));
  run(tool + 'ar.exe', ['d', 'libmain.a', 'dog_motion.c.obj'], stage);
  run(tool + 'ar.exe', ['r', 'libmain.a', 'main.c.obj', 'pc_companion.c.obj', 'pc_chime.c.obj', 'pc_camera_probe.c.obj', 'chime.S.obj'], stage);

  const uacDir = 'Q:/upstream/application/edge_agent/managed_components/espressif__usb_host_uac';
  const uacEntry = readFileSync(join(uacDir, 'uac_host.c'), 'utf8').replaceAll('\r\n', '\n');
  const eventTask = 'static void event_handler_task(void *arg)\n{';
  if (uacEntry.split(eventTask).length !== 2) throw new Error('无法唯一定位 USB 音频事件任务');
  // The host service does not replay discovery events to clients that register late.
  const eventTaskWithScan = [
    'static esp_err_t _uac_host_device_connected(uint8_t addr);',
    eventTask,
    '    uint8_t addresses[CONFIG_UAC_DEV_ADDR_LIST_MAX];',
    '    int count = 0;',
    '    if (usb_host_device_addr_list_fill(sizeof(addresses), addresses, &count) == ESP_OK) {',
    '        for (int i = 0; i < count; i++) _uac_host_device_connected(addresses[i]);',
    '    }',
  ].join('\n');
  writeFileSync(join(stage, 'uac_host.c'), uacEntry.replace(eventTask, eventTaskWithScan));
  writeFileSync(join(stage, 'uac-compile.rsp'), compilerFlags('uac_host.c') + ' -I' + uacDir);
  run(tool + 'gcc.exe', ['@' + stage + '/uac-compile.rsp', '-c', stage + '/uac_host.c', '-o', stage + '/uac_host.c.obj']);
  const uacLibrary = 'esp-idf/espressif__usb_host_uac/libespressif__usb_host_uac.a';
  copyFileSync(join(build, uacLibrary), join(stage, 'libespressif__usb_host_uac.a'));
  run(tool + 'ar.exe', ['r', 'libespressif__usb_host_uac.a', 'uac_host.c.obj'], stage);

  const ninja = readFileSync(join(build, 'build.ninja'), 'utf8');
  const match = ninja.match(/^build edge_agent\.elf: [^ ]+ (\S+) \|[^\n]*\r?\n((?:  [^\n]*\r?\n)+)/m);
  if (!match) throw new Error('缺少 ESP 应用的链接参数');
  const [, object, link] = match;
  const field = name => link.match(new RegExp(`^  ${name} = ([^\\r\\n]+)`, 'm'))?.[1] || '';
  const linkFlags = field('LINK_FLAGS').replace(/-Wl,--Map=\S+/, '-Wl,--Map=' + stage + '/edge_agent.map');
  const libraries = field('LINK_LIBRARIES').replaceAll('esp-idf/main/libmain.a', stage + '/libmain.a')
    .replaceAll(uacLibrary, stage + '/libespressif__usb_host_uac.a');
  if (!libraries.includes(stage + '/libmain.a') || !libraries.includes(stage + '/libespressif__usb_host_uac.a')) {
    throw new Error('ESP 应用主库或 USB 音频库无法替换');
  }
  const rsp = join(stage, 'link.rsp');
  writeFileSync(rsp, [object, field('LINK_PATH'), libraries].join('\n'));
  const flagsFile = build + '/toolchain/cxxflags';
  const elf = stage + '/edge_agent.elf';
  const ldFile = build + '/toolchain/ldflags';
  writeFileSync(join(stage, 'link-flags.rsp'), linkFlags.replace(`@"${ldFile}"`, ''));
  run(tool + 'g++.exe', ['@' + flagsFile, '@' + ldFile, '@' + stage + '/link-flags.rsp',
    '@' + stage + '/link.rsp', '-o', elf]);
  const output = stage + '/' + outputName;
  run(python, ['-m', 'esptool', '--chip', 'esp32s3', 'elf2image', '--flash_mode', 'dio', '--flash_freq', '80m',
    '--flash_size', '16MB', '--elf-sha256-offset', '0xb0', '--min-rev-full', '0', '--max-rev-full', '99',
    '-o', output, elf]);
  run(python, ['Q:/.toolchain/esp-idf/components/partition_table/check_sizes.py', '--offset', '0x9000',
    'partition', '--type', 'app', 'partition_table/partition-table.bin', output]);
  run(python, ['-m', 'esptool', '--chip', 'esp32s3', 'image_info', output]);

  const dist = join(app, 'dist');
  const stock = readFileSync(join(dist, 'esp-agent-esp32s3-16mb-320x240.bin'));
  const partition = readFileSync(join(build, 'partition_table/partition-table.bin'));
  if (!stock.subarray(0x9000, 0x9000 + partition.length).equals(partition)) {
    throw new Error('编译分区表与 ESP0.1.1 不一致');
  }
  const binary = readFileSync(output);
  if (!binary.includes(pcm)) throw new Error('链接后的应用缺少提示音 PCM');
  const digest = createHash('sha256').update(binary).digest('hex');
  copyFileSync(output, join(dist, outputName));
  writeFileSync(join(dist, outputName + '.sha256'), `${digest}  ${outputName}\n`);
  console.log(`已验证 ESP0.1.1 应用镜像 ${outputName}，写入偏移 0x20000，SHA-256 ${digest}`);
} finally {
  run('subst', ['Q:', '/d'], source);
}
