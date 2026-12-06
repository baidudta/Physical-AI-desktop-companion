"""Package the board boot sound for the stock ESP0.1.1 release. Does not flash anything."""
import argparse
import hashlib
import json
import struct
import subprocess
import sys
import tempfile
import wave
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
STOCK = 'esp-agent-esp32s3-16mb-320x240'
BASE_SHA = '948c3f3538511e72006e3acb95aa39b39b5764ef47592610c9a46a0d7f74d1ba'
RULE_PATH = 'router_rules/router_rules.json'

def sha(blob):
    return hashlib.sha256(blob).hexdigest()

def extract(tools, raw, folder, wl):
    folder.mkdir()
    image = folder.with_suffix('.bin')
    image.write_bytes(raw)
    # IDF's extractor writes a volume folder in its working directory. Never use
    # the project or an existing directory for this; inputs here are hash-pinned.
    launch = 'import runpy,sys;sys.path.insert(0,sys.argv.pop(1));runpy.run_path(sys.argv.pop(1),run_name="__main__")'
    subprocess.run([sys.executable, '-I', '-c', launch, str(tools), str(tools/'fatfsparse.py'),
                    str(image), '--wl-layer', 'enabled' if wl else 'disabled', '--long-name-support'],
                   cwd=folder, check=True)
    volume, = folder.iterdir()
    return volume

def manifest(folder):
    return {p.relative_to(folder).as_posix().casefold(): sha(p.read_bytes()) if p.is_file() else None
            for p in folder.rglob('*')}

def merge_rule(original, rule):
    if not isinstance(original, list) or not all(isinstance(r, dict) and r.get('id') for r in original):
        raise ValueError('Unrecognized router rules; refusing to replace them')
    same = [r for r in original if r['id'] == rule['id']]
    if same:
        if same != [rule]:
            raise ValueError('Conflicting existing boot rule')
        return original
    if len(original) >= 32:
        raise ValueError('No free router rule slot')
    return [rule, *original]

def build(idf):
    tools = (idf / 'components/fatfs').resolve(strict=True)
    sys.path.insert(0, str(tools))
    from fatfs_utils.boot_sector import BootSector
    from wl_fatfsgen import WLFATFS, remove_wl

    dist = ROOT/'dist'
    image = (dist/(STOCK+'.bin')).read_bytes()
    if sha(image) != BASE_SHA:
        raise ValueError('Not the supported stock 16 MiB release')
    parts = {}
    for pos in range(0x9000, 0x9c00, 32):
        magic, _, _, offset, size, label, _ = struct.unpack_from('<HBBII16sI', image, pos)
        if magic != 0x50aa:
            break
        parts[label.rstrip(b'\0').decode('ascii')] = (offset, size)
    sys_at, sys_len = parts['system']
    at, length = parts['storage']
    stock_data = image[at:at+length]
    boot = BootSector()
    boot.parse_boot_sector(remove_wl(stock_data))
    state = boot.boot_sector_state
    wav = ROOT/'assets/finish.wav'
    with wave.open(str(wav), 'rb') as audio:
        if (audio.getnchannels(), audio.getsampwidth(), audio.getframerate(), audio.getcomptype()) != (1, 2, 16000, 'NONE') or audio.getnframes() <= 0:
            raise ValueError('Expected nonempty 16 kHz mono PCM16 WAV')
    rule = json.loads((ROOT/'board-audio/boot-rule.json').read_text(encoding='utf-8'))
    modified = {RULE_PATH, 'router_rules', 'bootfx', 'bootfx/start.lua', 'bootfx/finish.wav'}
    with tempfile.TemporaryDirectory(prefix='esp-boot-audio-') as tmp:
        work = Path(tmp)
        system = extract(tools, image[sys_at:sys_at+sys_len], work/'system', False)
        data = extract(tools, stock_data, work/'storage', True)
        originals = manifest(data)
        script = (ROOT/'board-audio/start.lua').read_bytes()
        defaults = json.loads((system/'.recovery'/RULE_PATH).read_text(encoding='utf-8'))
        live_rules = data/RULE_PATH
        original_rules = json.loads(live_rules.read_text(encoding='utf-8')) if live_rules.exists() else defaults
        rules = merge_rule(original_rules, rule)
        live_rules.parent.mkdir(exist_ok=True)
        live_rules.write_bytes((json.dumps(rules, ensure_ascii=False, indent=2)+'\n').encode('utf-8'))
        resources = data/'bootfx'
        resources.mkdir()  # The pinned release has no files here; don't silently overwrite any.
        (resources/'finish.wav').write_bytes(wav.read_bytes())
        (resources/'start.lua').write_bytes(script)
        wanted = manifest(data)
        for name in set(originals) | set(wanted):
            if name not in modified and originals.get(name) != wanted.get(name):
                raise ValueError('Unexpected change outside the boot sound files')
        wl = WLFATFS(size=length, sector_size=state.sector_size, sectors_per_cluster=state.sectors_per_cluster,
                     fat_tables_cnt=state.fat_tables_cnt, root_entry_count=state.root_dir_sectors_cnt*state.sector_size//32,
                     explicit_fat_type=state.fatfs_type, long_names_enabled=True, device_id=0x424f4f54)
        wl.plain_fatfs.generate(str(data))
        wl.init_wl()
        payload = bytes(wl.fatfs_binary_image)
        verify = extract(tools, payload, work/'verify', True)
        if len(payload) != length or manifest(verify) != wanted:
            raise ValueError('Repacked filesystem failed full file-by-file verification')
        if json.loads((verify/RULE_PATH).read_text(encoding='utf-8')) != rules or (verify/'bootfx/finish.wav').read_bytes() != wav.read_bytes():
            raise ValueError('Boot rule or WAV content mismatch')
        result = image[:at] + payload + image[at+length:]
    target = dist/(STOCK+'-boot10.bin')
    target.write_bytes(result)
    digest = sha(result)
    if sha(target.read_bytes()) != digest:
        raise OSError('Output file did not verify')
    target.with_suffix('.bin.sha256').write_text(f'{digest}  {target.name}\n', encoding='ascii')
    print(f'{target.name}: verified {len(result)} bytes; only stock storage ({at:#x}, {length:#x}) replaced.')
    print(f'{len(original_rules)} existing rules preserved; verified boot_completed rule, startup Lua and WAV. SHA256 {digest}')

if __name__ == '__main__':
    args = argparse.ArgumentParser(description=__doc__)
    args.add_argument('--idf', type=Path, required=True, help='ESP-IDF v5.5.x directory (use an IDF Python with construct)')
    build(args.parse_args().idf)
