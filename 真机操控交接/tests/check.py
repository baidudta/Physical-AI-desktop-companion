"""Host-only parser/timer/control tests. Requires Python 3 and g++; never opens a port."""
from pathlib import Path
import tempfile, shutil, subprocess
here=Path(__file__).resolve().parent
src=here.parent/'board'/'dog_usb'
with tempfile.TemporaryDirectory() as tmp:
    d=Path(tmp)
    for name in ['dog_usb.ino','config.h']:shutil.copyfile(src/name,d/name)
    for fixture in (False,True):
        if fixture:
            text=(d/'config.h').read_text(encoding='ascii')
            for i in range(4):text=text.replace('{-1, 0, 0, 0, 0, 0}',f'{{{10+i}, 1, 1500, 1400, 1600, 10}}',1)
            (d/'config.h').write_text(text.replace('ALLOW_WALK = false','ALLOW_WALK = true'),encoding='ascii')
        out=d/'check.exe'; subprocess.run(['g++','-std=c++17','-I'+str(here/'host'),'-I'+str(d),str(here/'host/check.cpp'),*(['-DLAB_FIXTURE'] if fixture else []),'-o',str(out)],check=True);subprocess.run([str(out)],check=True)
