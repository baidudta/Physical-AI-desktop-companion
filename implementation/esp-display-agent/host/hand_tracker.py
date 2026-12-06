import argparse
import json
import sys
import time
from pathlib import Path

import cv2
import mediapipe as mp
from mediapipe.tasks import python
from mediapipe.tasks.python import vision


def emit(value):
    print(json.dumps(value), flush=True)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--model", required=True)
    parser.add_argument("--camera", type=int, default=0)
    parser.add_argument("--self-test", action="store_true")
    args = parser.parse_args()
    options = vision.HandLandmarkerOptions(
        # Python handles Unicode paths; passing bytes avoids native Windows path decoding.
        base_options=python.BaseOptions(model_asset_buffer=Path(args.model).read_bytes()),
        running_mode=vision.RunningMode.IMAGE,
        num_hands=2,
        min_hand_detection_confidence=0.75,
        min_hand_presence_confidence=0.75,
    )
    with vision.HandLandmarker.create_from_options(options) as detector:
        if args.self_test:
            import numpy as np
            image = mp.Image(image_format=mp.ImageFormat.SRGB, data=np.zeros((240, 320, 3), dtype=np.uint8))
            result = detector.detect(image)
            emit({"type": "self_test", "hands": len(result.hand_landmarks)})
            return
        camera = cv2.VideoCapture(args.camera, cv2.CAP_DSHOW)
        try:
            if not camera.isOpened():
                raise RuntimeError("Cannot open USB camera")
            camera.set(cv2.CAP_PROP_FRAME_WIDTH, 320)
            camera.set(cv2.CAP_PROP_FRAME_HEIGHT, 240)
            while True:
                ok, frame = camera.read()
                captured = time.monotonic()
                if not ok:
                    raise RuntimeError("Camera disconnected")
                rgb = cv2.cvtColor(frame, cv2.COLOR_BGR2RGB)
                result = detector.detect(mp.Image(image_format=mp.ImageFormat.SRGB, data=rgb))
                packet = {"type": "hand", "count": len(result.hand_landmarks),
                          "age_ms": round(1000 * (time.monotonic() - captured))}
                if len(result.hand_landmarks) == 1:
                    points = result.hand_landmarks[0]
                    palm = [points[index] for index in (0, 5, 9, 13, 17)]
                    packet.update(x=sum(point.x for point in palm) / len(palm),
                                  width=((points[5].x - points[17].x) ** 2 +
                                         (points[5].y - points[17].y) ** 2) ** 0.5,
                                  confidence=result.handedness[0][0].score)
                emit(packet)
                time.sleep(0.04)
        finally:
            camera.release()


if __name__ == "__main__":
    try:
        main()
    except (Exception, KeyboardInterrupt) as error:
        print(f"Hand tracker stopped: {type(error).__name__}: {error}", file=sys.stderr)
        emit({"type": "unavailable"})
        sys.exit(1)
