import { readFile, mkdir, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('.', import.meta.url));
const build = join(root, 'upstream/application/edge_agent/build-pc-companion');
const status = JSON.parse((await readFile(join(root, '.data/build-status.json'), 'utf8')).replace(/^\uFEFF/, ''));
if (status.status !== 'completed' || status.exitCode !== 0) throw new Error('需要先完成固件构建');
const config = JSON.parse(await readFile(join(build, 'flasher_args.json'), 'utf8'));
if (config.extra_esptool_args.chip !== 'esp32s3' || config.flash_settings.flash_size !== '16MB') {
  throw new Error('烧录参数必须对应 ESP32-S3 和 16 MB Flash');
}
const files = Object.entries(config.flash_files).map(([offset, file]) => ({ offset: Number(offset), file }));
files.sort((a, b) => a.offset - b.offset);
let end = 0;
for (const part of files) {
  const contents = await readFile(join(build, part.file));
  if (!contents.length || part.offset < end) throw new Error('烧录分区为空或重叠');
  end = part.offset + contents.length;
  if (end > 16 * 1024 * 1024) throw new Error('烧录分区超出 16 MB Flash');
}
const outputDir = join(root, 'dist');
await mkdir(outputDir, { recursive: true });
const filename = 'esp-agent-esp32s3-16mb-320x240.bin';
const output = join(outputDir, filename);
const python = join(root, '.toolchain/python_env/idf5.5_py3.12_env/Scripts/python.exe');
execFileSync(python, ['-m', 'esptool', '--chip', 'esp32s3', 'merge_bin',
  '-o', output, ...config.write_flash_args, '--fill-flash-size', '16MB',
  ...files.flatMap(part => ['0x' + part.offset.toString(16), part.file])], {
  cwd: build, stdio: 'inherit', env: { ...process.env, PYTHONUTF8: '1' },
});
const merged = await readFile(output);
if (merged.length !== 16 * 1024 * 1024 || merged[0] !== 0xe9) throw new Error('合并镜像大小或启动头错误');
for (const part of files) {
  const contents = await readFile(join(build, part.file));
  const skip = part.offset === 0 ? 4 : 0; // esptool may update the bootloader's flash-mode header.
  if (!contents.subarray(skip).equals(merged.subarray(part.offset + skip, part.offset + contents.length))) {
    throw new Error('合并镜像与源分区内容不一致');
  }
}
const hash = createHash('sha256').update(merged).digest('hex');
await writeFile(join(outputDir, filename + '.sha256'), hash + '  ' + filename + '\n');
await writeFile(join(outputDir, '烧录说明.txt'),
  'ESP 横屏小助手\n\n文件 ' + filename +
  '\n芯片 ESP32-S3\nFlash 16 MB\nPSRAM 8 MB Octal 3.3 V\n屏幕 ST7789 SPI 320 × 240 横屏\n' +
  '烧录起始地址 0x0\nFlash mode DIO\nFlash frequency 80 MHz\n\n' +
  '这是合并镜像，包含启动程序、分区表、应用和文件系统。\n' +
  '烧录后配合上级目录 start.cmd 启动的 Windows 桥接程序使用。\n' +
  '机器狗单摄像头手部跟随：先运行 setup-dog.ps1，完成舵机校准后用 start-dog.cmd。\n' +
  '当前摄像头通过 USB 接 Windows；手部识别在电脑运行，五舵机信号由固件输出。\n' +
  'GPIO17/18/21/47/48 对应前左/前右/后左/后右/尾巴；实体按键 GPIO13 按下停车。\n' +
  '无触摸交互，保留按键语音；默认禁止跟随，需校准后明确语音启用。\n' +
  '接线与转写密钥配置见上级目录 README.md。\n' +
  '构建与镜像校验已通过，设备端功能及五类 PC 客户端的端到端联调仍待验证。\n\nSHA-256\n' + hash + '\n');
console.log(output);
console.log(hash);
