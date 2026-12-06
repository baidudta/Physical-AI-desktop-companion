import { readFileSync, writeFileSync, copyFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';

// Reuse the verified ESP-Claw compilation flags and libraries for the companion modules.
const actualRoot = fileURLToPath(new URL('.', import.meta.url)).replace(/[\\/]$/, '');
const root = 'Q:/';
const build = root + 'upstream/application/edge_agent/build-pc-companion';
const tool = root + '.toolchain/tools/xtensa-esp-elf/esp-14.2.0_20260121/xtensa-esp-elf/bin/';
const database = JSON.parse(readFileSync(join(build, 'compile_commands.json'), 'utf8'));
const entry = database.find(item => item.file.replaceAll('\\', '/').endsWith('/pc_companion.c'));
if (!entry) throw new Error('需要已有的 ESP-Claw 16 MB 构建目录');
let flags = entry.command.slice(entry.command.indexOf(' ') + 1, entry.command.lastIndexOf(' -o '));
flags = flags.replaceAll(actualRoot, 'Q:').replaceAll(actualRoot.replaceAll('\\', '/'), 'Q:');
flags += ' -IQ:/firmware -IQ:/.toolchain/esp-idf/components/esp_driver_ledc/include';
const response = join(build, 'companion-update.rsp');
writeFileSync(response, flags);
for (const name of ['pc_companion.c', 'pc_companion.h', 'dog_motion.c', 'dog_motion.h']) {
  copyFileSync(root + 'firmware/' + name, root + 'upstream/application/edge_agent/main/' + name);
}
const objects = [];
for (const name of ['pc_companion', 'dog_motion']) {
  const object = 'esp-idf/main/CMakeFiles/__idf_main.dir/' + name + '.c.obj';
  execFileSync(tool + 'xtensa-esp32s3-elf-gcc.exe',
    ['@' + response, '-o', object, '-c', root + 'upstream/application/edge_agent/main/' + name + '.c'],
    { cwd: build, stdio: 'inherit' });
  objects.push(object);
}
execFileSync(tool + 'xtensa-esp32s3-elf-ar.exe', ['r', 'esp-idf/main/libmain.a', ...objects],
  { cwd: build, stdio: 'inherit' });
console.log('Compiled companion and five-servo control with the verified ESP-IDF build flags.');
