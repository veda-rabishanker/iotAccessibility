"""Turn an ADVIO sequence into an ESP32-CAM-like clip with the true heading per frame.

ADVIO (Cortés et al., ECCV 2018, CC BY-NC 4.0) films walks with an iPhone and gives the
ground-truth camera orientation at 100 Hz. Veer detection is tuned against it, so each
clip is made to look like what the collar camera sends: landscape 4:3, 320x240, ~6 fps,
heavily compressed JPEG. The heading is where the camera points, flattened onto the
ground, in degrees, unwrapped (it can pass 360), relative to the first frame.

    python tools/advio_to_esp.py datasets/advio/advio-22 datasets/advio-esp/advio-22

Output: frames/000001.jpg ..., frames.csv (index,t,heading_deg,pitch_down_deg), meta.json.
"""

import argparse
import csv
import json
import math
from pathlib import Path

import cv2
import numpy as np

# ADVIO world frame: y is up (the walk stays at y ~ 0). Phone frame: the rear camera looks
# along -z (checked against the walking direction and the Kalibr camera-to-IMU transform).
CAMERA_FORWARD = np.array([0.0, 0.0, -1.0])
OUT_W, OUT_H = 320, 240  # QVGA, the live stream size; --width 640 gives VGA
# iPhone intrinsics for sequences 20-23 (ADVIO calibration/iphone-04.yaml): fx at 720 px wide.
IPHONE_FX = 1081.1
IPHONE_W = 720


def quat_to_matrix(w: np.ndarray, x: np.ndarray, y: np.ndarray, z: np.ndarray) -> np.ndarray:
    """Body-to-world rotation matrices, shape (n, 3, 3), from unit quaternions (w, x, y, z)."""
    return np.stack([
        np.stack([1 - 2 * (y * y + z * z), 2 * (x * y - w * z), 2 * (x * z + w * y)], -1),
        np.stack([2 * (x * y + w * z), 1 - 2 * (x * x + z * z), 2 * (y * z - w * x)], -1),
        np.stack([2 * (x * z - w * y), 2 * (y * z + w * x), 1 - 2 * (x * x + y * y)], -1),
    ], 1)


def headings_deg(quats: np.ndarray) -> np.ndarray:
    """Heading of the camera's view direction on the ground plane, unwrapped, in degrees.

    Positive is a turn to the walker's right (clockwise seen from above).
    """
    rot = quat_to_matrix(quats[:, 0], quats[:, 1], quats[:, 2], quats[:, 3])
    forward = rot @ CAMERA_FORWARD  # (n, 3) in world coordinates
    # Seen from above (+y), with x and z on the ground: atan2(x, -z) grows clockwise
    # when y is up in a right-handed frame, i.e. a right turn is positive.
    angle = np.arctan2(forward[:, 0], -forward[:, 2])
    return np.degrees(np.unwrap(angle))


def pitch_down_deg(quats: np.ndarray) -> np.ndarray:
    """How far the camera points below the horizon, in degrees (world y is up)."""
    rot = quat_to_matrix(quats[:, 0], quats[:, 1], quats[:, 2], quats[:, 3])
    forward = rot @ CAMERA_FORWARD
    return -np.degrees(np.arcsin(np.clip(forward[:, 1], -1, 1)))


def esp_crop(frame: np.ndarray, out_w: int = OUT_W) -> np.ndarray:
    """Centre-crop a portrait frame to landscape 4:3 and shrink it (320x240 by default)."""
    h, w = frame.shape[:2]
    crop_h = w * 3 // 4
    top = (h - crop_h) // 2
    return cv2.resize(frame[top:top + crop_h], (out_w, out_w * 3 // 4), interpolation=cv2.INTER_AREA)


def convert(src: Path, dst: Path, fps: float, jpeg_quality: int, out_w: int = OUT_W) -> dict:
    poses = np.loadtxt(src / "ground-truth" / "pose.csv", delimiter=",")
    pose_t, pose_heading = poses[:, 0], headings_deg(poses[:, 4:8])
    pose_pitch = pitch_down_deg(poses[:, 4:8])
    frame_times = np.loadtxt(src / "iphone" / "frames.csv", delimiter=",")[:, 0]

    (dst / "frames").mkdir(parents=True, exist_ok=True)
    video = cv2.VideoCapture(str(src / "iphone" / "frames.mov"))
    rows, sizes = [], []
    next_t = max(frame_times[0], pose_t[0])
    for index, t in enumerate(frame_times):
        ok, frame = video.read()
        if not ok:
            break
        if t < next_t or t > pose_t[-1]:
            continue
        next_t += 1.0 / fps
        small = esp_crop(frame, out_w)
        ok, jpeg = cv2.imencode(".jpg", small, [cv2.IMWRITE_JPEG_QUALITY, jpeg_quality])
        if not ok:
            continue
        number = len(rows) + 1
        (dst / "frames" / f"{number:06d}.jpg").write_bytes(jpeg.tobytes())
        sizes.append(len(jpeg))
        rows.append((number, round(float(t), 4), float(np.interp(t, pose_t, pose_heading)),
                     float(np.interp(t, pose_t, pose_pitch))))
    video.release()
    if not rows:
        raise SystemExit("no frames converted")

    start = rows[0][2]
    with open(dst / "frames.csv", "w", newline="") as f:
        out = csv.writer(f)
        out.writerow(["index", "t", "heading_deg", "pitch_down_deg"])
        for number, t, heading, pitch in rows:
            out.writerow([number, t, round(heading - start, 3), round(pitch, 2)])

    scale = out_w / IPHONE_W  # The crop keeps the full width, so only the resize scales fx.
    fx = IPHONE_FX * scale
    meta = {
        "source": f"ADVIO {src.name} (Cortes et al., ECCV 2018), CC BY-NC 4.0",
        "frames": len(rows),
        "fps": fps,
        "seconds": round(rows[-1][1] - rows[0][1], 1),
        "width": out_w,
        "height": out_w * 3 // 4,
        "fx": round(fx, 1),
        "horizontal_fov_deg": round(math.degrees(2 * math.atan(out_w / 2 / fx)), 1),
        "jpeg_quality": jpeg_quality,
        "mean_jpeg_bytes": int(np.mean(sizes)),
        "heading": "degrees, positive = turned right, relative to the first frame",
    }
    (dst / "meta.json").write_text(json.dumps(meta, indent=2))
    return meta


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("src", type=Path, help="unpacked ADVIO sequence, e.g. datasets/advio/advio-22")
    parser.add_argument("dst", type=Path, help="output folder")
    parser.add_argument("--fps", type=float, default=6.0, help="frames per second to keep (ESP streams ~5-7)")
    parser.add_argument("--jpeg-quality", type=int, default=40,
                        help="OpenCV JPEG quality; ~40 gives frames about as small as the ESP's QVGA q15")
    parser.add_argument("--width", type=int, default=OUT_W, choices=(320, 640),
                        help="320 = QVGA (live stream), 640 = VGA (sharper, slower)")
    args = parser.parse_args()
    print(json.dumps(convert(args.src, args.dst, args.fps, args.jpeg_quality, args.width), indent=2))


if __name__ == "__main__":
    main()
