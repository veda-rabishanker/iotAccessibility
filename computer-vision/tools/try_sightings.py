"""Run detection, tracking and the sighting reporter over an ESP-like clip and show what
would be uploaded to the community map. A sanity check on real footage, not a score.

    python tools/try_sightings.py datasets/advio-esp/advio-22 --gps datasets/advio/advio-22/iphone/platform-locations.csv

Writes reports.json and reports.jpg (each reported box, cropped from its frame) into the
clip folder.
"""

import argparse
import csv
import json
import math
import sys
from datetime import datetime, timedelta, timezone
from pathlib import Path

import cv2
import numpy as np
import onnxruntime as ort

HERE = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(HERE / "detector"))
from sightings import CameraGeometry, Fix, SightingReporter  # noqa: E402
from tilt import TiltEstimator, camera_height_from_body_height  # noqa: E402
from vocab import WALK, Vocabulary, read_prompts, vocab_from_prompts  # noqa: E402
from yolo import CONFIDENCE_MIN, letterbox, predictions_to_boxes  # noqa: E402 (after sys.path)

# As the viewer's map bridge does now: the live YOLOE-26n with the live decode floor. The
# YOLOE-26m map model (disabled in the bridge) can still be tried with --weights and
# --min-confidence 0.2 (sightings.MIN_BOX_CONFIDENCE).
WEIGHTS = HERE / "detector" / "weights" / "yoloe26n_walk.onnx"


def vocab_for(weights: Path) -> Vocabulary:
    """Class meanings for an exported model, from its prompt file. Prompts beyond Strider's
    list (extra wordings like "metal bollard") count as poles."""
    prompts = read_prompts(weights.with_suffix(".json"))
    return WALK if prompts is None else vocab_from_prompts(weights.stem, prompts)


def gps_track(path: Path) -> np.ndarray:
    """(t, lat, lng, accuracy_m) rows from an ADVIO platform-locations.csv."""
    rows = [r for r in csv.reader(open(path)) if len(r) >= 4]
    return np.array([[float(r[0]), float(r[1]), float(r[2]), float(r[3])] for r in rows])


def fix_at(gps: np.ndarray, t: float, last_heading: float | None) -> tuple[Fix | None, float | None]:
    if t < gps[0, 0] or t > gps[-1, 0]:
        return None, last_heading
    lat = float(np.interp(t, gps[:, 0], gps[:, 1]))
    lng = float(np.interp(t, gps[:, 0], gps[:, 2]))
    acc = float(np.interp(t, gps[:, 0], gps[:, 3]))
    # Walking direction from where GPS puts us 6 s apart; keep the last one when standing.
    lat0 = float(np.interp(t - 6, gps[:, 0], gps[:, 1]))
    lng0 = float(np.interp(t - 6, gps[:, 0], gps[:, 2]))
    d_north = (lat - lat0) * 111_320
    d_east = (lng - lng0) * 111_320 * math.cos(math.radians(lat))
    heading = last_heading
    if math.hypot(d_north, d_east) > 3:
        heading = math.degrees(math.atan2(d_east, d_north)) % 360
    if heading is None:
        return None, None
    return Fix(lat=lat, lng=lng, accuracy_m=acc, heading_deg=heading), heading


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("clip", type=Path)
    parser.add_argument("--gps", type=Path, required=True)
    parser.add_argument("--pitch", type=float, default=None,
                        help="camera tilt down, degrees; default: per frame from frames.csv if present, else 10")
    parser.add_argument("--auto-tilt", action="store_true",
                        help="estimate the tilt from the walk itself (tilt.py), as the app will; ignores --pitch")
    parser.add_argument("--height", type=float, default=1.3, help="camera height, metres")
    parser.add_argument("--body-height", type=float, default=None,
                        help="walker's height in metres; sets the camera height to 72%% of it (overrides --height)")
    parser.add_argument("--weights", type=Path, default=WEIGHTS, help="exported YOLOE .onnx (with its .json)")
    parser.add_argument("--min-confidence", type=float, default=CONFIDENCE_MIN,
                        help="decode floor for boxes (default: the live detector's)")
    parser.add_argument("--out", default="reports", help="output name for the .json and .jpg")
    args = parser.parse_args()

    meta = json.loads((args.clip / "meta.json").read_text())
    rows = list(csv.DictReader(open(args.clip / "frames.csv")))
    gps = gps_track(args.gps)
    camera_height = camera_height_from_body_height(args.body_height) if args.body_height else args.height
    camera = CameraGeometry(width=meta["width"], height=meta["height"], fx=meta["fx"],
                            camera_height_m=camera_height, pitch_down_deg=args.pitch or 10.0)
    tilt = TiltEstimator(fx=meta["fx"]) if args.auto_tilt else None
    vocab = vocab_for(args.weights)
    session = ort.InferenceSession(str(args.weights), providers=["CPUExecutionProvider"])
    name = session.get_inputs()[0].name
    reporter = SightingReporter("advio-test", camera=camera)
    start = datetime(2018, 1, 1, tzinfo=timezone.utc)
    heading, reports, crops, seen = None, [], [], {}
    for row in rows:
        t = float(row["t"])
        frame = cv2.imread(str(args.clip / "frames" / f"{int(row['index']):06d}.jpg"))
        if tilt is not None:
            # As in the app: the walk itself sets the tilt; 10 deg until there is enough walking.
            estimate = tilt.update(frame)
            pitch = estimate.pitch_down_deg if estimate else 10.0
        else:
            pitch = args.pitch if args.pitch is not None else float(row.get("pitch_down_deg") or 10.0)
        reporter.camera = camera.with_pose(pitch_down_deg=pitch)
        seen[t] = frame
        for old in [k for k in seen if k < t - 10]:
            del seen[old]
        boxed = letterbox(frame)
        rgb = cv2.cvtColor(boxed.image, cv2.COLOR_BGR2RGB)
        tensor = (rgb.astype(np.float32) / 255.0).transpose(2, 0, 1)[None, ...]
        boxes = predictions_to_boxes(session.run(None, {name: tensor})[0], boxed, vocab,
                                     min_confidence=args.min_confidence)
        fix, heading = fix_at(gps, t, heading)
        for report in reporter.update(boxes, t, fix, seen_at=start + timedelta(seconds=t)):
            report["frame"] = int(row["index"])  # Extra fields for checking; not uploaded.
            report["t"] = round(t, 1)
            reports.append(report)
            match, when, rel = reporter.last_view
            tile = seen.get(when, frame).copy()  # The nearest view, which placed it.
            x0, y0, x1, y1 = (int(v) for v in (match.x0, match.y0, match.x1, match.y1))
            cv2.rectangle(tile, (x0, y0), (x1, y1), (0, 255, 255), 3)
            report["distanceM"] = round(rel.distance_m, 1)
            cv2.rectangle(tile, (0, 0), (tile.shape[1], 30), (0, 0, 0), -1)
            cv2.putText(tile, f"{len(reports)}: {report['label']} {report['side']} ~{rel.distance_m:.0f} m",
                        (6, 22), 0, tile.shape[1] / 900, (0, 255, 255), 2)
            crops.append(cv2.resize(tile, (320, 240)))
    (args.clip / f"{args.out}.json").write_text(json.dumps(reports, indent=2))
    if crops:
        cols = 5
        while len(crops) % cols:
            crops.append(np.zeros_like(crops[0]))
        grid = np.vstack([np.hstack(crops[i:i + cols]) for i in range(0, len(crops), cols)])
        cv2.imwrite(str(args.clip / f"{args.out}.jpg"), grid)
    by_kind: dict[str, int] = {}
    for r in reports:
        by_kind[r["kind"]] = by_kind.get(r["kind"], 0) + 1
    minutes = (float(rows[-1]["t"]) - float(rows[0]["t"])) / 60
    print(json.dumps({"reports": len(reports), "per_minute": round(len(reports) / minutes, 1), "by_kind": by_kind}))



if __name__ == "__main__":
    main()
