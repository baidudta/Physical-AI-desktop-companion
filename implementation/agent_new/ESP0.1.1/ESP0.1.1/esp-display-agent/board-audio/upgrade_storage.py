"""Offline, non-destructive upgrade of an existing ESP0.1.1 storage backup.

The stock-image builder is for blank devices. For an installed device, retain its
existing FAT directory entries, files, and wear-levelling map. No serial access.
Only the exact 3 MiB, FAT12/4 KiB geometry used by this release is supported.
"""
import argparse
import json
import struct
from pathlib import Path
from zlib import crc32

PAGE = 4096
ROOT = Path(__file__).resolve().parents[1]


def need(cond, why):
    if not cond:
        raise ValueError(why)


def u16(b, i):
    return int.from_bytes(b[i:i + 2], 'little')


class Storage:
    def __init__(self, raw):
        need(len(raw) == 0x300000, 'Not a 3 MiB storage partition')
        self.raw = raw
        cfg = raw[-PAGE:]
        n = (64 + len(raw) // PAGE * 16 + PAGE - 1) // PAGE * PAGE
        state = raw[-PAGE-2*n:-PAGE-n]
        need(state == raw[-PAGE-n:-PAGE], 'Wear-levelling state copies disagree')
        for hdr, end in [(cfg, 32), (state, 60)]:
            need(crc32(hdr[:end], 0xffffffff) == struct.unpack_from('<I', hdr, end)[0], 'Bad WL checksum')
        need(struct.unpack_from('<8I', cfg) == (0, len(raw), PAGE, PAGE, 16, 16, 2, 32), 'Unknown WL layout')
        _, count, move, _, _, block_size, version, device = struct.unpack_from('<8I', state)
        need((count, block_size, version) == (759, PAGE, 2) and move < count - 1, 'Unknown WL state')
        dummy = 0
        while dummy < count:
            mark = state[64+16*dummy:80+16*dummy]
            if mark == b'\xff' * 16:
                break
            expect = b''.join(struct.pack('<I', crc32(struct.pack('<I', (device+4*dummy+j) & 0xffffffff), 0xffffffff)) for j in range(4))
            need(mark == expect, 'Invalid WL position record')
            dummy += 1
        need(dummy < count and all(b == 255 for b in state[64+16*dummy:]), 'Uncertain WL position')
        data_pages = count - 1
        self.map = []
        for i in range(data_pages):
            j = (i - move) % data_pages
            self.map.append((j + int(j >= dummy)) * PAGE)
        self.data = bytearray().join(raw[p:p+PAGE] for p in self.map)
        b = self.data
        need(struct.unpack_from('<HBHBHH', b, 11) == (PAGE, 1, 1, 2, 512, data_pages) and u16(b, 22) == 1,
             'Expected stock FAT12 geometry')
        need(b[PAGE:2*PAGE] == b[2*PAGE:3*PAGE], 'FAT mirrors disagree')
        self.limit = data_pages - 7 + 2  # first data sector is 7; first data cluster is 2

    def pack(self):
        raw = bytearray(self.raw)
        for i, p in enumerate(self.map):
            raw[p:p+PAGE] = self.data[i*PAGE:(i+1)*PAGE]
        return bytes(raw)

    def fat(self, c, value=None):
        off = c * 3 // 2
        shift = 4 if c % 2 else 0
        word = u16(self.data, PAGE+off)
        if value is None:
            return (word >> shift) & 0xfff
        for copy in (PAGE, 2*PAGE):
            struct.pack_into('<H', self.data, copy+off, (word & ~(0xfff << shift)) | (value << shift))

    def chain(self, first):
        out = []
        c = first
        while True:
            need(2 <= c < self.limit and c not in out, 'Invalid FAT chain')
            out.append(c)
            c = self.fat(c)
            if c >= 0xff8:
                return out

    def offsets(self, parent):
        if not parent:
            yield from range(3*PAGE, 7*PAGE, 32)
        else:
            for c in self.chain(parent):
                yield from range((c+5)*PAGE, (c+6)*PAGE, 32)

    def lookup(self, parent, name):
        parts, found = {}, []
        for off in self.offsets(parent):
            a = self.data[off:off+32]
            if a[0] == 0:
                break
            if a[0] == 229:
                parts.clear()
                continue
            if a[11] == 15:
                if a[0] & 64:
                    parts.clear()
                parts[a[0] & 31] = (a[13], bytes(a[1:11]+a[14:26]+a[28:32]))
                continue
            check = 0
            for ch in a[:11]:
                check = (((check & 1) << 7) + (check >> 1) + ch) & 255
            names = [bytes(a[:8]).rstrip().decode('ascii', 'replace') + ('.' + bytes(a[8:11]).rstrip().decode('ascii', 'replace') if a[8:11].strip() else '')]
            if parts and sorted(parts) == list(range(1, len(parts)+1)) and all(x[0] == check for x in parts.values()):
                names.append(b''.join(x[1] for _, x in sorted(parts.items())).decode('utf-16-le', 'replace').split('\0')[0].rstrip('￿'))
            parts.clear()
            if not a[11] & 8 and name.casefold() in [n.casefold() for n in names]:
                found.append(off)
        need(len(found) <= 1, 'Ambiguous directory entry')
        return found[0] if found else None

    def file(self, off):
        need(off is not None and not self.data[off+11] & 0x10, 'Expected a regular file')
        size = struct.unpack_from('<I', self.data, off+28)[0]
        if not size:
            return b''
        chain = self.chain(u16(self.data, off+26))
        need(size <= len(chain)*PAGE, 'Invalid FAT file size')
        return b''.join(self.data[(c+5)*PAGE:(c+6)*PAGE] for c in chain)[:size]

    def allocate(self, content):
        count = max(1, (len(content)+PAGE-1)//PAGE)
        chain = [c for c in range(2, self.limit) if not self.fat(c)][:count]
        need(len(chain) == count, 'Insufficient free storage')
        for i, c in enumerate(chain):
            self.fat(c, chain[i+1] if i+1 < count else 0xfff)
            self.data[(c+5)*PAGE:(c+6)*PAGE] = content[i*PAGE:(i+1)*PAGE].ljust(PAGE, b'\0')
        return chain[0]

    def add(self, parent, sfn, attr, first, size=0):
        # Only add to the unused tail; never reuse or compact a pre-existing entry.
        off = next((p for p in self.offsets(parent) if self.data[p] == 0), None)
        need(off is not None and len(sfn) == 11, 'No directory slot')
        a = bytearray(32)
        a[:11] = sfn
        a[11] = attr
        for k in (16, 18, 24):
            struct.pack_into('<H', a, k, 0x21)  # FAT date 1980-01-01
        struct.pack_into('<HI', a, 26, first, size)
        self.data[off:off+32] = a


def upgrade(raw, rule, script, wav):
    fs = Storage(raw)
    rd = fs.lookup(0, 'router_rules')
    need(rd is not None and fs.data[rd+11] & 16, 'Active router rules directory missing')
    rf = fs.lookup(u16(fs.data, rd+26), 'router_rules.json')
    old_rules = json.loads(fs.file(rf))
    need(isinstance(old_rules, list) and all(isinstance(r, dict) and r.get('id') for r in old_rules), 'Unrecognized router rules')
    need(len(old_rules) < 32 and all(r['id'] != rule['id'] for r in old_rules), 'Boot rule already installed or no free rule slot')
    need(fs.lookup(0, 'bootfx') is None, 'bootfx already exists; refusing to overwrite it')
    folder = fs.allocate(b'')
    fs.add(0, b'BOOTFX     ', 16, folder)
    fs.add(folder, b'.          ', 16, folder)
    fs.add(folder, b'..         ', 16, 0)
    for name, content in [(b'FINISH  WAV', wav), (b'START   LUA', script)]:
        fs.add(folder, name, 32, fs.allocate(content), len(content))
    rules = [rule, *old_rules]
    encoded = (json.dumps(rules, ensure_ascii=False, indent=2)+'\n').encode('utf-8')
    # Copy-on-write the rules. Everything else keeps its original clusters, metadata and WL map.
    old_chain = fs.chain(u16(fs.data, rf+26))
    struct.pack_into('<HI', fs.data, rf+26, fs.allocate(encoded), len(encoded))
    for c in old_chain:
        fs.fat(c, 0)
    result = fs.pack()
    check = Storage(result)
    need(check.file(rf) == encoded and json.loads(check.file(rf))[1:] == old_rules, 'Rules verification failed')
    bootfx = u16(check.data, check.lookup(0, 'bootfx')+26)
    need(check.file(check.lookup(bootfx, 'finish.wav')) == wav and check.file(check.lookup(bootfx, 'start.lua')) == script,
         'Board resources failed verification')
    return result


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('original', type=Path)
    parser.add_argument('output', type=Path)
    opts = parser.parse_args()
    target = upgrade(opts.original.read_bytes(), json.loads((ROOT/'board-audio/boot-rule.json').read_bytes()),
                     (ROOT/'board-audio/start.lua').read_bytes(), (ROOT/'assets/finish.wav').read_bytes())
    with opts.output.open('xb') as f:
        f.write(target)
    need(opts.output.read_bytes() == target, 'On-disk verification failed')
