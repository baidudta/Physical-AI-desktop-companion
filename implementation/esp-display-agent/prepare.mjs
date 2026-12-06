import { cp, readFile, readdir, writeFile } from 'node:fs/promises';
import { relative, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';

const root = fileURLToPath(new URL('.', import.meta.url));
const upstream = join(root, 'upstream');
const project = join(upstream, 'application', 'edge_agent');
const pinned = '50072775cfa20d7ce25a9b27591d9d7c8b9dbab5';
const choices = {
  '16MB': 'esp32_S3_DevKitC_1_breadboard',
  N32R16V: 'esp32_S3_DevKitC_1_N32R16V_breadboard',
  '8MB': 'esp32_S3_DevKitC_1_breadboard',
};
const choice = process.argv[2] || '16MB';
const reference = choices[choice];
if (!reference) throw new Error('选择 16MB、N32R16V 或 8MB');
const revision = execFileSync('git', ['-C', upstream, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
if (revision !== pinned) throw new Error(`需要已验证的 ESP-Claw 源码版本 ${pinned}`);
const installed = new Set(await readdir(project));
if (!installed.has('main')) throw new Error('ESP-Claw 源码尚未展开。请参考 README 的 Windows 路径处理说明。');

async function update(file, search, replacement) {
  const contents = (await readFile(file, 'utf8')).replace(/\r\n/g, '\n');
  if (contents.includes(replacement)) return;
  if (contents.split(search).length !== 2) throw new Error(`无法定位唯一的修改点 ${relative(root, file)}`);
  await writeFile(file, contents.replace(search, () => replacement), 'utf8');
}

const board = choice === '16MB' ? 'esp32_S3_DevKitC_1_16MB_pc_companion' : `${reference}_pc_companion`;
const vendor = join(project, 'boards', 'espressif');
const derived = join(vendor, board);
await cp(join(vendor, reference), derived, { recursive: true });
await update(join(derived, 'board_info.yaml'), `board: ${reference}\n`, `board: ${board}\n`);
const defaults = join(derived, 'sdkconfig.defaults.board');
if (choice === '16MB') {
  await update(defaults, 'CONFIG_ESPTOOLPY_FLASHSIZE_8MB=y', 'CONFIG_ESPTOOLPY_FLASHSIZE_16MB=y');
  await update(defaults, 'partitions_8MB.csv', 'partitions_16MB.csv');
}
await writeFile(defaults, (await readFile(defaults, 'utf8')).trimEnd() +
  '\n\n# PC companion reserves UART0 for USB data\n' +
  '# CONFIG_APP_CLAW_ENABLE_CLI is not set\n' +
  '# CONFIG_APP_CLAW_SYSTEM_UI_ENABLE is not set\n' +
  'CONFIG_ESP_CONSOLE_NONE=y\nCONFIG_ESP_CONSOLE_SECONDARY_NONE=y\nCONFIG_LV_USE_CANVAS=y\n' +
  (choice === '16MB' ? 'CONFIG_ESPDL_COMPILE_STRIP=y\n' : ''), 'utf8');
const main = join(project, 'main');
for (const name of ['pc_companion.c', 'pc_companion.h', 'dog_motion.c', 'dog_motion.h']) {
  await cp(join(root, 'firmware', name), join(main, name));
}
const originalManifest = execFileSync('git', ['-C', upstream, 'show',
  'HEAD:application/edge_agent/main/idf_component.yml'], { encoding: 'utf8' }).replace(/\r\n/g, '\n');
const manifest = choice === '16MB' ? originalManifest.replace(
  '    matches:\n    - if: $CONFIG{ESP_BOARD_DEV_CAMERA_SUPPORT} == True\n', '') : originalManifest;
await writeFile(join(main, 'idf_component.yml'), manifest.replace('dependencies:\n',
  'dependencies:\n  espressif/esp_hls_stream: "~1.0"\n  esp-idf-lib/dht: "^1.2.0"\n  espressif/bme690: "*"\n' +
  (choice === '16MB' ? '  person_detection:\n    path: ../../../../firmware/person_detection\n' : '') +
  '  cap_im_platform:\n    path: ../../../components/claw_capabilities/cap_im_platform\n' +
  '  display_service:\n    path: ../../../components/common/display_service\n\n'));
const originalMainCmake = execFileSync('git', ['-C', upstream, 'show',
  'HEAD:application/edge_agent/main/CMakeLists.txt'], { encoding: 'utf8' }).replace(/\r\n/g, '\n');
await writeFile(join(main, 'CMakeLists.txt'),
  originalMainCmake.replace('    INCLUDE_DIRS "."\n', '    INCLUDE_DIRS "."\n' +
    '    PRIV_REQUIRES cap_im_platform cmd_wifi esp_app_format esp_driver_gpio esp_driver_uart esp_driver_i2s esp_driver_ledc esp_hw_support\n') +
  (choice === '16MB' ? '\ntarget_compile_definitions(${COMPONENT_LIB} PRIVATE PC_PERSON_DETECTION)\n' : ''));
await update(join(main, 'main.c'), '#include "esp_board_manager_includes.h"',
  '#include "esp_board_manager_includes.h"\n#include "pc_companion.h"');
await update(join(main, 'main.c'), '    ESP_ERROR_CHECK(app_claw_ui_start());',
  '    ESP_ERROR_CHECK(pc_companion_start());');
if (choice === '16MB') {
  await update(join(main, 'main.c'), '#include "pc_companion.h"',
    '#include "pc_companion.h"\n#ifdef PC_PERSON_DETECTION\n#include "person_detection.h"\n#endif');
  await update(join(main, 'main.c'), '    ESP_ERROR_CHECK(pc_companion_start());',
    '#ifdef PC_PERSON_DETECTION\n' +
    '    if (!person_detection_start(s_hw_registry)) ESP_LOGW(TAG, "Board person detection disabled");\n' +
    '#endif\n    ESP_ERROR_CHECK(pc_companion_start());');
}
await update(join(main, 'main.c'), '    register_wifi_command();',
  '#if CONFIG_APP_CLAW_ENABLE_CLI\n    register_wifi_command();\n#endif');
// CMake's default file(STRINGS) decoding discards non-ASCII Windows path segments.
for (const [file, variable, output] of [
  [join(project, 'CMakeLists.txt'), 'EDGE_AGENT_BOARD_GENERATED_CMAKELISTS', 'EDGE_AGENT_BOARD_PATH_LINE'],
  [join(upstream, 'components/common/app_claw/CMakeLists.txt'), 'board_selection', 'board_path_line'],
  [join(upstream, 'components/claw_capabilities/cap_boards/CMakeLists.txt'), 'CAP_BOARDS_GENERATED_CMAKELISTS', 'CAP_BOARDS_BOARD_PATH_LINE'],
]) {
  const query = 'file(STRINGS "${' + variable + '}" ' + output;
  await update(file, query, query + ' ENCODING UTF-8');
}
console.log(project);
console.log(`idf.py bmgr -c ./boards -b ${board}`);
