"""Score the automatic tilt estimate on clips that carry the true tilt per frame.

    python tools/eval_tilt.py datasets/advio-esp/advio-22 datasets/advio-esp/advio-23

For each WINDOW_S of walking, compares the estimator's median tilt with the true median
tilt over the same frames (pitch_down_deg from advio_to_esp.py). People and vehicles are
masked if the clip has movers.json (from eval_veer.py).
"""

import csv
import json
import sys
from pathlib import Path

import cv2
import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "detector"))
from tilt import pitch_from_matches, TiltEstimator  # noqa: E402,F401

WINDOW_S = 60.0


def main() -> None:
    for folder in map(Path, sys.argv[1:]):
        meta = json.loads((folder / "meta.json").read_text())
        rows = list(csv.DictReader(open(folder / "frames.csv")))
        if "pitch_down_deg" not in rows[0]:
            raise SystemExit(f"{folder}: no pitch_down_deg column; regenerate with tools/advio_to_esp.py")
        movers_path = folder / "movers.json"
        movers = json.loads(movers_path.read_text()) if movers_path.exists() else None
        t = np.array([float(r["t"]) for r in rows])
        truth = np.array([float(r["pitch_down_deg"]) for r in rows])
        est = TiltEstimator(fx=float(meta["fx"]))
        steps = np.full(len(rows), np.nan)
        for i, r in enumerate(rows):
            frame = cv2.imread(str(folder / "frames" / f"{int(r['index']):06d}.jpg"), cv2.IMREAD_GRAYSCALE)
            ignore = [tuple(b) for b in movers[i]] if movers else None
            est.update(frame, ignore)
            if est.last_step is not None:
                steps[i] = est.last_step
        errors, report = [], []
        for start in np.arange(t[0], t[-1] - WINDOW_S / 2, WINDOW_S):
            sel = (t >= start) & (t < start + WINDOW_S)
            got = steps[sel & ~np.isnan(steps)]
            if len(got) < 20:
                continue
            true_mid, est_mid = float(np.median(truth[sel])), float(np.median(got))
            errors.append(est_mid - true_mid)
            report.append(f"  {start - t[0]:5.0f}-{start - t[0] + WINDOW_S:3.0f} s: true {true_mid:5.1f}  estimated {est_mid:5.1f}  ({len(got)} walking frames)")
        errors = np.array(errors)
        used = np.count_nonzero(~np.isnan(steps))
        print(f"{folder.name}: {used}/{len(rows)} frames gave a reading; per-minute error median {np.median(np.abs(errors)):.1f} deg, worst {np.max(np.abs(errors)):.1f} deg, bias {np.mean(errors):+.1f} deg")
        print("\n".join(report))


if __name__ == "__main__":
    main()
