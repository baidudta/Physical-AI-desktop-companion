"""Four target angles; only the hip servos can exert forces. Units are SI."""

from pathlib import Path
import json
import numpy as np
import mujoco as mj

ROOT = Path(__file__).resolve().parent
POLICY = ROOT / "results/gait.json"
DT, HOLD, MAX_RATE = 0.002, 10, 7.5  # 500 Hz physics, 50 Hz servo commands
LEGS = ("FL", "FR", "RL", "RR")
NAMES = (
    "Hz",
    "front_bias",
    "rear_bias",
    "front_amp",
    "rear_amp",
    "rear_phase",
    "left_right_phase",
    "front_skew",
    "rear_skew",
    "harmonic_phase",
)
LO = np.array([0.75, -0.60, -0.60, 0.12, 0.12, 1.65, 2.7, -0.45, -0.45, -np.pi])
HI = np.array([2.9, 0.60, 0.60, 0.92, 0.92, 4.6, 3.58, 0.45, 0.45, np.pi])


def model(mu=0.8, mass_scale=1.0):
    m = mj.MjModel.from_xml_path(str(ROOT / "dog.xml"))
    m.geom_friction[:, 0] = mu
    m.body_mass[1] *= mass_scale
    m.body_inertia[1] *= mass_scale
    mj.mj_setConst(m, mj.MjData(m))
    assert m.nu == 4 and np.isclose(m.opt.timestep, DT)
    return m


def commands(params, seconds):
    """Batch x 50Hz time x 4. Start at neutral, fade in, apply a target slew limit."""
    p = np.atleast_2d(params).T[:, :, None, None]
    hz, bf, br, af, ar, rear_phase, lr_phase, sf, sr, h = p
    phase = np.concatenate([0 * lr_phase, lr_phase, rear_phase, lr_phase + rear_phase], axis=2)
    front = np.array([1, 1, 0, 0])
    t = np.arange(int(round(seconds / (DT * HOLD))))[None, :, None] * DT * HOLD
    phi = 2 * np.pi * t * hz + phase
    amp = af * front + ar * (1 - front)
    skew = sf * front + sr * (1 - front)
    goal = (
        bf * front + br * (1 - front) + amp * (np.sin(phi) + skew * np.sin(2 * phi + h))
    ) * np.minimum(t / 0.45, 1.0)
    goal = np.clip(goal, -np.pi / 2, np.pi / 2)
    prev = np.zeros_like(goal[:, 0])
    slew = MAX_RATE * DT * HOLD
    for i in range(goal.shape[1]):
        prev = prev + np.clip(goal[:, i] - prev, -slew, slew)
        goal[:, i] = prev
    return goal


def initial(m):
    d = mj.MjData(m)
    mj.mj_step(m, d, nstep=200)
    d.time = 0.0
    d.qacc_warmstart[:] = 0
    size = mj.mj_stateSize(m, mj.mjtState.mjSTATE_FULLPHYSICS)
    state = np.empty(size)
    mj.mj_getState(m, d, state, mj.mjtState.mjSTATE_FULLPHYSICS)
    return state


def assess(states, sensors, start, seconds):
    # state layout = time, xyz, wxyz, four angles, velocities. Score full trajectory, not just the endpoint.
    x = states[:, :, 1] - start[1]
    y = states[:, :, 2] - start[2]
    w, i, j, k = states[:, :, 4:8].transpose(2, 0, 1)
    pitch_roll = np.arccos(np.clip(1 - 2 * (i * i + j * j), -1, 1))
    yaw = np.arctan2(2 * (w * k + i * j), 1 - 2 * (j * j + k * k))
    belly = np.mean(sensors[:, :, 0] > 0.04, axis=1)
    support = sensors[:, :, 1:] > 0.035
    swing = np.mean(~support[:, int(0.5 / DT) :], axis=1)
    no_feet = np.mean(~np.any(support, axis=2), axis=1)
    fallen = np.any((pitch_roll > 0.75) | (states[:, :, 3] < 0.019), axis=1) | (
        belly > 0.005
    )
    invalid = (~np.isfinite(states).all(axis=(1, 2))) | (
        np.abs(states[:, -1, 0] - seconds) > DT / 2
    )
    vx = x[:, -1] / seconds
    side = np.max(np.abs(y), axis=1)
    worst_yaw = np.max(np.abs(yaw), axis=1)
    min_swing = np.min(swing, axis=1)
    max_swing = np.max(swing, axis=1)
    # Discourage all-legs jumping, steering, dragging a foot continuously, or chassis propulsion.
    score = (
        vx
        - 1.4 * side / seconds
        - 0.075 * worst_yaw
        - 0.12 * np.mean(pitch_roll**2, axis=1)
        - 0.85 * no_feet
        - 0.25 * np.maximum(0.15 - min_swing, 0)
        - 0.2 * np.maximum(max_swing - 0.76, 0)
        - 0.65 * fallen
        - 1.5 * belly
    )
    score = np.where(invalid, -10, score)
    return dict(
        score=score,
        forward_m=x[:, -1],
        speed_m_s=vx,
        lateral_m=y[:, -1],
        peak_lateral_m=side,
        peak_tilt_deg=np.rad2deg(pitch_roll.max(axis=1)),
        peak_yaw_deg=np.rad2deg(worst_yaw),
        belly_contact_fraction=belly,
        airborne_fraction=no_feet,
        swing_fraction=swing,
        fallen=fallen | invalid,
    )


def load():
    return json.loads(POLICY.read_text(encoding="utf8"))["parameters"]
