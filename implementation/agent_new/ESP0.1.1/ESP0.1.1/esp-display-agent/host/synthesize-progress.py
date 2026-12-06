import asyncio
import sys
from pathlib import Path
sys.path.insert(0, str(Path(__file__).resolve().parents[5] / '.data' / 'tts-runtime'))
import edge_tts

async def main():
    text, output, voice, rate, pitch = sys.argv[1:]
    await edge_tts.Communicate(text, voice, rate=rate, pitch=pitch).save(output)

asyncio.run(main())
