"""Check a Windows camera locally. Never opens a serial port or controls servos."""
import argparse
import json
from pathlib import Path
import cv2


def main():
    root = Path(__file__).resolve().parent.parent
    parser = argparse.ArgumentParser(description="Capture one local test image; no servo control.")
    parser.add_argument("--camera", type=int)
    parser.add_argument("--self-test", action="store_true", help="Test image writing without opening a camera")
    args = parser.parse_args()
    if args.self_test:
        import numpy as np
        frame = np.zeros((240, 320, 3), dtype=np.uint8)
    else:
        index = args.camera
        if index is None:
            config = root / "dog.json"
            index = json.loads(config.read_text(encoding="utf-8-sig"))["camera"] if config.exists() else 0
        if not isinstance(index, int) or not 0 <= index <= 9:
            raise RuntimeError("Camera index must be 0 to 9")
        camera = cv2.VideoCapture(index, cv2.CAP_DSHOW)
        try:
            if not camera.isOpened():
                raise RuntimeError("No camera opened. Check USB wiring, Windows Camera permissions and device index.")
            camera.set(cv2.CAP_PROP_FOURCC, cv2.VideoWriter_fourcc(*"MJPG"))
            camera.set(cv2.CAP_PROP_FRAME_WIDTH, 320)
            camera.set(cv2.CAP_PROP_FRAME_HEIGHT, 240)
            frame = None
            for _ in range(5):
                ok, candidate = camera.read()
                if ok:
                    frame = candidate
            if frame is None:
                raise RuntimeError("Camera opened, but no frame received")
        finally:
            camera.release()
    ok, encoded = cv2.imencode(".png", frame)
    if not ok:
        raise RuntimeError("Cannot encode preview")
    filename = "camera-check-self-test.png" if args.self_test else "camera-check.png"
    output = root / filename
    output.write_bytes(encoded.tobytes())  # Works in Chinese Windows paths.
    print(json.dumps({"ok": True, "self_test": args.self_test,
                      "width": frame.shape[1], "height": frame.shape[0],
                      "preview": str(output)}, ensure_ascii=False))


if __name__ == "__main__":
    try:
        main()
    except Exception as error:
        print(f"Camera check failed: {error}")
        raise SystemExit(1)
