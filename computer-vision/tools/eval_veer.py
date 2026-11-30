"""Score veer detection on ESP-like clips that carry the true heading (see advio_to_esp.py).

For every 20 s window ("a crossing") the veer monitor is locked at the start and run twice:
on the TRUE heading and on the heading ESTIMATED from the frames. Pass/fail uses zones on
the true heading: off by 18+ degrees for 1 s must be cued on that side within 3 s; a cue
while truly within 6 degrees (or on the wrong side) is a false alert; 6-18 is a grey zone. Heading error is the
estimated minus true change over the window.

    python tools/eval_veer.py datasets/advio-esp/advio-22 datasets/advio-esp/advio-23
"""

import argparse
import csv
import json
import sys
import time
from pathlib import Path

import cv2
import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "detector"))
from veer import METHODS, HeadingEstimator, VeerMonitor  # noqa: E402

WEIGHTS = Path(__file__).resolve().parent.parent / "detector" / "weights" / "yolo26n.onnx"

WINDOW_S = 20.0
# A crossing is roughly straight: windows where the true heading stays within this of its
# start are "crossing-like". Street corners (90-degree turns) are scored separately.
CROSSING_MAX_DEG = 40.0
STEP_S = 5.0
EARLY_S, LATE_S = 1.0, 3.0


def load_clip(folder: Path) -> tuple[np.ndarray, np.ndarray, list[Path], float]:
    meta = json.loads((folder / "meta.json").read_text())
    rows = list(csv.DictReader(open(folder / "frames.csv")))
    t = np.array([float(r["t"]) for r in rows])
    truth = np.array([float(r["heading_deg"]) for r in rows])
    paths = [folder / "frames" / f"{int(r['index']):06d}.jpg" for r in rows]
    return t, truth, paths, float(meta["fx"])


def mover_boxes(folder: Path, paths: list[Path]) -> list[list[tuple[int, int, int, int]]]:
    """People and vehicles per frame from YOLO26n (COCO), cached in movers.json."""
    cache = folder / "movers.json"
    if cache.exists():
        return [[tuple(b) for b in frame] for frame in json.loads(cache.read_text())]
    import onnxruntime as ort
    from yolo import letterbox, predictions_to_boxes

    session = ort.InferenceSession(str(WEIGHTS), providers=["CPUExecutionProvider"])
    name = session.get_inputs()[0].name
    out = []
    for path in paths:
        frame = cv2.imread(str(path))
        boxed = letterbox(frame)
        rgb = cv2.cvtColor(boxed.image, cv2.COLOR_BGR2RGB)
        tensor = (rgb.astype(np.float32) / 255.0).transpose(2, 0, 1)[None, ...]
        boxes = predictions_to_boxes(session.run(None, {name: tensor})[0], boxed)
        out.append([(int(b.x0), int(b.y0), int(b.x1), int(b.y1)) for b in boxes if b.mover])
    cache.write_text(json.dumps(out))
    return out


def estimate(paths: list[Path], fx: float, method: str,
             ignore: list | None = None) -> tuple[np.ndarray, float]:
    estimator = HeadingEstimator(fx=fx, method=method)
    out, started = [], time.perf_counter()
    for i, path in enumerate(paths):
        boxes = ignore[i] if ignore else None
        out.append(estimator.update(cv2.imread(str(path), cv2.IMREAD_GRAYSCALE), boxes))
    ms_per_frame = 1000 * (time.perf_counter() - started) / len(paths)
    return np.array(out), ms_per_frame


def cues(t: np.ndarray, heading: np.ndarray) -> list:
    monitor = VeerMonitor()
    monitor.lock(None)
    found = []
    for ti, hi in zip(t, heading):
        cue = monitor.update(float(ti - t[0]), float(hi))
        if cue:
            found.append(cue)
    return found


# Pass/fail zones on the TRUE heading (smoothed like the monitor, relative to the start):
# off by >= MUST_CUE_DEG for HOLD_S must be cued (same side) within LATE_S; a cue while
# the walker is within NO_CUE_DEG is a false alert; in between, a cue is allowed.
MUST_CUE_DEG = 18.0
NO_CUE_DEG = 6.0
HOLD_S = 1.0


def smoothed_offset(t: np.ndarray, heading: np.ndarray, smooth_s: float = 1.0) -> np.ndarray:
    out = np.empty(len(t))
    lo = 0
    for i in range(len(t)):
        while t[lo] < t[i] - smooth_s:
            lo += 1
        out[i] = heading[lo:i + 1].mean()
    return out - out[0]


def must_cue_events(t: np.ndarray, offset: np.ndarray) -> list[tuple[float, str]]:
    """(time, side) when the true offset has been past MUST_CUE_DEG for HOLD_S."""
    events, since, side, done = [], None, None, False
    for ti, off in zip(t, offset):
        cur = "right" if off > 0 else "left"
        if abs(off) < NO_CUE_DEG or (side and cur != side):
            since, side, done = None, None, False
        if abs(off) >= MUST_CUE_DEG:
            if since is None:
                since, side = ti, cur
            if not done and ti - since >= HOLD_S:
                events.append((ti, cur))
                done = True
        elif since is not None and abs(off) < MUST_CUE_DEG:
            since = None if abs(off) < NO_CUE_DEG else since
    return events


def score(t: np.ndarray, truth: np.ndarray, est: np.ndarray, fps: float, crossing_only: bool) -> dict:
    n = int(WINDOW_S * fps)
    step = int(STEP_S * fps)
    errors, caught, missed, false_alerts, latencies = [], 0, 0, 0, []
    windows = [s for s in range(0, len(t) - n, step)
               if not crossing_only or np.max(np.abs(truth[s:s + n] - truth[s])) <= CROSSING_MAX_DEG]
    if not windows:
        return {"windows": 0}
    for start in windows:
        sl = slice(start, start + n)
        tw = t[sl] - t[sl][0]
        errors.append((est[sl][-1] - est[sl][0]) - (truth[sl][-1] - truth[sl][0]))
        offset = smoothed_offset(tw, truth[sl])
        est_cues = cues(t[sl], est[sl])
        for when, side in must_cue_events(tw, offset):
            match = [c for c in est_cues if c.side == side and -EARLY_S - HOLD_S <= c.t - when <= LATE_S]
            if match:
                caught += 1
                latencies.append(match[0].t - when)
            else:
                missed += 1
        for c in est_cues:
            k = int(np.searchsorted(tw, c.t))
            k = min(k, len(tw) - 1)
            true_side = "right" if offset[k] > 0 else "left"
            if abs(offset[k]) < NO_CUE_DEG or (true_side != c.side and abs(offset[k]) >= NO_CUE_DEG):
                false_alerts += 1
    errors = np.abs(np.array(errors))
    total = caught + missed
    minutes = len(windows) * WINDOW_S / 60
    return {
        "windows": len(windows),
        "heading_error_deg_median": round(float(np.median(errors)), 1),
        "heading_error_deg_p90": round(float(np.percentile(errors, 90)), 1),
        "must_cue": total,
        "caught_pct": round(100 * caught / total, 1) if total else None,
        "median_latency_s": round(float(np.median(latencies)), 2) if latencies else None,
        "false_alerts": false_alerts,
        "false_alerts_per_2_min": round(false_alerts / minutes * 2, 2) if minutes else None,
    }


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("clips", nargs="+", type=Path)
    parser.add_argument("--methods", nargs="+", default=list(METHODS), choices=METHODS)
    parser.add_argument("--no-mask", action="store_true", help="do not ignore people and vehicles")
    args = parser.parse_args()
    for folder in args.clips:
        t, truth, paths, fx = load_clip(folder)
        fps = (len(t) - 1) / (t[-1] - t[0])
        ignore = None if args.no_mask else mover_boxes(folder, paths)
        for method in args.methods:
            est, ms = estimate(paths, fx, method, ignore if method == "flow" else None)
            for crossing_only in (True, False):
                result = {"clip": folder.name, "method": method,
                          "windows_kind": "crossing-like" if crossing_only else "all", "ms_per_frame": round(ms, 1)}
                result.update(score(t, truth, est, fps, crossing_only))
                print(json.dumps(result))


if __name__ == "__main__":
    main()
