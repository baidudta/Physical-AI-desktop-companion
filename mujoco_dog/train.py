"""Seeded cross-entropy policy search in native parallel MuJoCo rollouts."""

import argparse
import csv
import json
import os
import time
import numpy as np
import mujoco as mj
from mujoco.rollout import Rollout
from dog import POLICY, LO, HI, NAMES, HOLD, commands, initial, assess, model


def main():
    a = argparse.ArgumentParser()
    a.add_argument("--generations", type=int, default=30)
    a.add_argument("--population", type=int, default=64)
    a.add_argument("--seed", type=int, default=37)
    a.add_argument("--threads", type=int, default=min(12, os.cpu_count() or 1))
    a.add_argument("--out", type=str, default=str(POLICY))
    args = a.parse_args()
    from pathlib import Path

    out = Path(args.out)
    out.parent.mkdir(exist_ok=True, parents=True)
    log = out.with_suffix(".training.csv")
    rng = np.random.default_rng(args.seed)
    models = [model(mu, ms) for mu, ms in [(0.8, 1.0), (0.68, 1.05), (0.93, 0.95)]]
    datas = [[mj.MjData(m) for _ in range(args.threads)] for m in models]
    starts = [initial(m) for m in models]

    def run(pool, p, duration, idx):
        control = commands(p, duration).repeat(HOLD, axis=1)
        s, z = pool.rollout(models[idx], datas[idx], starts[idx], control)
        return assess(s, z, starts[idx], duration)["score"]

    mean = np.array([1.75, 0.0, 0.0, 0.55, 0.55, np.pi, np.pi, 0.0, 0.0, 0.0])
    sigma = (HI - LO) * 0.25
    archive = []
    best = None
    highest = -np.inf
    with Rollout(nthread=args.threads) as pool, log.open("w", newline="") as f:
        writer = csv.writer(f)
        writer.writerow(
            ["generation", "best_train_score", "median_train_score", "best_long_score"]
        )
        start = time.monotonic()
        for g in range(args.generations):
            n = args.population
            p = np.clip(mean + rng.normal(size=(n, len(mean))) * sigma, LO, HI)
            p[-1] = mean
            p[: max(2, n // 10)] = rng.uniform(
                LO, HI, size=(max(2, n // 10), len(mean))
            )
            if best is not None:
                p[-2] = best
            scores = 0.55 * run(pool, p, 3.0, 0) + 0.45 * run(pool, p, 3.0, 1 + g % 2)
            order = np.argsort(scores)[::-1]
            elite = p[order[: max(4, n // 6)]]
            mean = 0.2 * mean + 0.8 * np.mean(elite, axis=0)
            sigma = np.maximum(
                0.26 * sigma + 0.74 * np.std(elite, axis=0), (HI - LO) * 0.035
            )
            archive.extend(p[order[:2]].copy())
            if (g + 1) % 3 == 0 or g + 1 == args.generations:
                candidates = np.array(archive + ([] if best is None else [best]))
                archive = []
                sc = np.stack([run(pool, candidates, 8.0, idx) for idx in range(3)])
                robust = 0.65 * sc.mean(0) + 0.35 * sc.min(0)
                nbest = robust.argmax()
                best = candidates[nbest].copy()
                highest = float(robust[nbest])
                out.write_text(
                    json.dumps(
                        dict(
                            algorithm="CEM (elite policy search)",
                            seed=args.seed,
                            generations_completed=g + 1,
                            population=n,
                            parameter_names=NAMES,
                            parameters=best.tolist(),
                            selection_score=highest,
                            mujoco=mj.__version__,
                        ),
                        indent=2,
                    )
                    + "\n",
                    encoding="utf8",
                )
            writer.writerow(
                [
                    g + 1,
                    float(scores.max()),
                    float(np.median(scores)),
                    highest if best is not None else "",
                ]
            )
            f.flush()
            print(
                f"{g + 1:02} | best {scores.max():.4f} | median {np.median(scores):.4f} | long {highest:.4f} | {time.monotonic() - start:.1f}s",
                flush=True,
            )


if __name__ == "__main__":
    main()
