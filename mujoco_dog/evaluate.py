"""Independent 20-second tests, including a neutral control and held-out conditions."""

import csv
import json
from hashlib import sha256
import numpy as np
import mujoco as mj
from mujoco.rollout import rollout
from dog import ROOT, POLICY, LEGS, HOLD, commands, model, initial, assess, load

DURATION = 20
CASES = [
    ("neutral", 0.8, 1),
    ("nominal", 0.8, 1),
    ("holdout_1", 0.72, 1.03),
    ("holdout_2", 0.9, 1.05),
    ("holdout_3", 0.61, 1.10),
    ("holdout_4", 0.98, 0.90),
]


def main():
    runs = {}
    good = True
    for tag, mu, ms in CASES:
        m = model(mu, ms)
        start = initial(m)
        u = commands(load(), DURATION).repeat(HOLD, axis=1)
        if tag == "neutral":
            u.fill(0.0)
        s, z = rollout(m, mj.MjData(m), start, u)
        r = assess(s, z, start, DURATION)
        row = {k: v[0].tolist() for k, v in r.items()}
        row.update(
            friction=mu,
            chassis_mass_scale=ms,
            angle_range_deg=np.rad2deg(
                [s[:, :, 8:12].min(), s[:, :, 8:12].max()]
            ).tolist(),
            end_yaw_deg=float(
                np.rad2deg(
                    np.arctan2(
                        2 * (s[0, -1, 4] * s[0, -1, 7] + s[0, -1, 5] * s[0, -1, 6]),
                        1 - 2 * (s[0, -1, 6] ** 2 + s[0, -1, 7] ** 2),
                    )
                )
            ),
        )
        if tag == "neutral":
            check = abs(row["forward_m"]) < 0.005 and not row["fallen"]
        else:
            check = (
                not row["fallen"]
                and row["speed_m_s"] >= 0.08
                and row["peak_lateral_m"] < 0.25
                and row["belly_contact_fraction"] == 0
                and min(row["swing_fraction"]) > 0.15
                and row["airborne_fraction"] < 0.08
                and max(abs(a) for a in row["angle_range_deg"]) < 90
            )
        row["pass"] = bool(check)
        good &= check
        runs[tag] = row
        print(
            f"{tag:10} dx={row['forward_m']:+.3f} m | mean vx={row['speed_m_s']:.3f} m/s | peak |y|={row['peak_lateral_m']:.3f} m | pass={check}"
        )
        if tag == "nominal":
            with (ROOT / "results/trajectory.csv").open("w", newline="") as f:
                w = csv.writer(f)
                w.writerow(
                    [
                        "time_s",
                        "dx_m",
                        "dy_m",
                        "hip_height_m",
                        *[f"{leg}_deg" for leg in LEGS],
                        *[f"{leg}_load_N" for leg in LEGS],
                        "belly_load_N",
                    ]
                )
                for i in range(HOLD - 1, s.shape[1], HOLD):
                    w.writerow(
                        np.round(
                            [
                                s[0, i, 0],
                                s[0, i, 1] - start[1],
                                s[0, i, 2] - start[2],
                                s[0, i, 3],
                                *np.rad2deg(s[0, i, 8:12]),
                                *z[0, i, 1:],
                                z[0, i, 0],
                            ],
                            7,
                        )
                    )
    (ROOT / "results/evaluation.json").write_text(
        json.dumps(
            dict(
                duration_s=DURATION,
                mujoco=mj.__version__,
                policy_sha256=sha256(POLICY.read_bytes()).hexdigest(),
                model_sha256=sha256((ROOT / "dog.xml").read_bytes()).hexdigest(),
                runs=runs,
                all_passed=bool(good),
            ),
            indent=2,
        )
        + "\n",
        encoding="utf8",
    )
    return good


if __name__ == "__main__":
    raise SystemExit(0 if main() else 1)
