"""Play trained gait in the native viewer or render an annotated MP4."""

import argparse
import time
from pathlib import Path
import mujoco as mj
from dog import DT, HOLD, LEGS, initial, model, commands, load


def reset(m, state):
    d = mj.MjData(m)
    mj.mj_setState(m, d, state, mj.mjtState.mjSTATE_FULLPHYSICS)
    return d


def camera(cam, d):
    cam.lookat[:] = [d.qpos[0] + 0.012, d.qpos[1], 0.048]
    cam.distance = 0.38
    cam.elevation = -16
    cam.azimuth = 111


def play(seconds, once):
    from mujoco import viewer

    m = model()
    start = initial(m)
    d = reset(m, start)
    u = commands(load(), seconds)[0]
    with viewer.launch_passive(m, d, show_left_ui=False, show_right_ui=False) as v:
        with v.lock():
            camera(v.cam, d)
            v.opt.geomgroup[3] = 0
        i = 0
        origin = time.monotonic()
        while v.is_running():
            if i == len(u):
                if once:
                    break
                mj.mj_resetData(m, d)
                mj.mj_setState(m, d, start, mj.mjtState.mjSTATE_FULLPHYSICS)
                i = 0
                origin = time.monotonic()
            d.ctrl[:] = u[i]
            mj.mj_step(m, d, nstep=HOLD)
            i += 1
            with v.lock():
                v.cam.lookat[:2] = [d.qpos[0] + 0.012, d.qpos[1]]
            v.sync()
            delay = origin + i * DT * HOLD - time.monotonic()
            if delay > 0:
                time.sleep(delay)


def record(seconds, out):
    import os
    import imageio_ffmpeg as ff
    from PIL import Image, ImageDraw, ImageFont

    w, h = 960, 540
    fps = 25
    total = int(round(seconds * fps))
    m = model()
    start = initial(m)
    d = reset(m, start)
    u = commands(load(), total / fps)[0]
    cam = mj.MjvCamera()
    camera(cam, d)
    opt = mj.MjvOption()
    opt.geomgroup[3] = 0

    def font(size, bold=False):
        try:
            return ImageFont.truetype(
                str(
                    Path(os.getenv("WINDIR", r"C:\Windows"))
                    / "Fonts"
                    / ("segoeuib.ttf" if bold else "segoeui.ttf")
                ),
                size,
            )
        except OSError:
            return ImageFont.load_default(size=size)

    title, sub, numeric = font(26, True), font(16), font(21, True)
    tiny = font(13, True)
    writer = ff.write_frames(
        str(out),
        (w, h),
        fps=fps,
        codec="libx264",
        quality=8,
        macro_block_size=2,
        output_params=["-movflags", "+faststart"],
    )
    writer.send(None)
    try:
        with mj.Renderer(m, height=h, width=w) as renderer:
            for frame in range(total):
                for j in range(2):
                    d.ctrl[:] = u[2 * frame + j]
                    mj.mj_step(m, d, nstep=HOLD)
                cam.lookat[:2] = [d.qpos[0] + 0.012, d.qpos[1]]
                renderer.update_scene(d, camera=cam, scene_option=opt)
                img = Image.fromarray(renderer.render())
                draw = ImageDraw.Draw(img, "RGBA")
                draw.rectangle((0, 0, w, 66), fill=(20, 34, 40, 238))
                draw.text((23, 7), "Four-servo walker", font=title, fill="white")
                draw.text(
                    (24, 40), "V13.7   /   OPEN CHASSIS", font=tiny, fill="#98c8c0"
                )
                draw.text(
                    (w - 22, 22),
                    "MUJOCO   /   TRAINED GAIT",
                    font=sub,
                    anchor="ra",
                    fill="#def0eb",
                )
                draw.rectangle((0, h - 61, w, h), fill=(20, 34, 40, 236))
                t = d.time
                dx = d.qpos[0] - start[1]
                draw.text(
                    (24, h - 45),
                    f"{t:04.1f} s     /     {dx:+.2f} m forward",
                    font=numeric,
                    fill="white",
                )
                draw.text((w - 352, h - 39), "CONTACT", font=tiny, fill="#a8bfb9")
                for k, name in enumerate(LEGS):
                    x = w - 271 + k * 64
                    active = d.sensordata[k + 1] > 0.035
                    draw.ellipse(
                        (x, h - 36, x + 10, h - 26),
                        fill="#79e1b9" if active else "#667579",
                    )
                    draw.text((x + 16, h - 41), name, font=sub, fill="white")
                writer.send(img.tobytes())
                if frame == min(total - 1, 32):
                    img.save(out.with_suffix(".jpg"), quality=94)
    finally:
        writer.close()
    print(f"{out} | {total} frames, {total / fps:g} s, dx={dx:+.3f} m")


if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    ap.add_argument("--seconds", type=float, default=20.0)
    ap.add_argument("--once", action="store_true")
    ap.add_argument("--record", type=Path)
    a = ap.parse_args()
    if a.seconds < 0.5:
        ap.error("duration must be at least 0.5 s")
    if a.record:
        record(a.seconds, a.record)
    else:
        play(a.seconds, a.once)
