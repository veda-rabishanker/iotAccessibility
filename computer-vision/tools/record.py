"""Record the collar camera's stream to a clip folder (frames exactly as sent, with times).

    python tools/record.py --label calib-2-4-6m --seconds 5
    python tools/record.py --url http://172.20.10.2:81/stream --label walk-poles     (Ctrl+C to stop)

Writes recordings/<date>_<time>_<label>/frames/000001.jpg ..., frames.csv (index, t,
bytes) with t in seconds since the first frame, and meta.json (url, size, fps, camera
/status). The JPEGs are not re-encoded, so a replay sees exactly what the camera sent.
Uses /stream?raw=1 (plain binary), which current firmware serves and older firmware
ignores.
"""

import argparse
import csv
import json
import re
import socket
import time
import urllib.parse
import urllib.request
from datetime import datetime
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
DEFAULT_URL = "http://172.20.10.2:81/stream"
LENGTH = re.compile(rb"content-length:\s*(\d+)", re.IGNORECASE)


def camera_status(stream_url: str) -> dict:
    parts = urllib.parse.urlsplit(stream_url)
    try:
        with urllib.request.urlopen(f"http://{parts.hostname}/status", timeout=3) as resp:
            return json.loads(resp.read())
    except (OSError, ValueError):
        return {}


def frames(stream_url: str):
    """Yield (receive_time, jpeg_bytes) from the camera's MJPEG stream."""
    parts = urllib.parse.urlsplit(stream_url)
    path = (parts.path or "/stream") + ("?" + parts.query + "&raw=1" if parts.query else "?raw=1")
    sock = socket.create_connection((parts.hostname, parts.port or 80), timeout=10)
    sock.sendall(f"GET {path} HTTP/1.1\r\nHost: {parts.hostname}\r\nUser-Agent: strider-record\r\n\r\n".encode())
    buf = b""
    try:
        while True:
            chunk = sock.recv(65536)
            if not chunk:
                return
            buf += chunk
            while True:
                end = buf.find(b"\r\n\r\n")
                if end < 0:
                    break
                match = LENGTH.search(buf[:end])
                if not match:  # HTTP response headers or a boundary line: skip past them.
                    buf = buf[end + 4:]
                    continue
                size = int(match.group(1))
                if len(buf) < end + 4 + size:
                    break
                yield time.monotonic(), buf[end + 4:end + 4 + size]
                buf = buf[end + 4 + size:]
    finally:
        sock.close()


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--url", default=DEFAULT_URL, help=f"stream address (default {DEFAULT_URL})")
    parser.add_argument("--label", required=True, help="what this clip is, e.g. drift-left or calib-2-4-6m")
    parser.add_argument("--seconds", type=float, default=0, help="stop after this long (0 = until Ctrl+C)")
    args = parser.parse_args()

    status = camera_status(args.url)
    folder = ROOT / "recordings" / f"{datetime.now():%Y-%m-%d_%H%M%S}_{args.label}"
    (folder / "frames").mkdir(parents=True)
    rows, start, size = [], None, None
    print(f"Recording {args.url} into {folder} (Ctrl+C to stop)")
    try:
        for received, jpeg in frames(args.url):
            start = received if start is None else start
            t = received - start
            rows.append((len(rows) + 1, round(t, 3), len(jpeg)))
            (folder / "frames" / f"{len(rows):06d}.jpg").write_bytes(jpeg)
            if size is None:
                import cv2
                import numpy as np

                image = cv2.imdecode(np.frombuffer(jpeg, np.uint8), cv2.IMREAD_COLOR)
                size = None if image is None else [int(image.shape[1]), int(image.shape[0])]
            if len(rows) % 10 == 0:
                print(f"\r{len(rows)} frames, {t:.1f} s, {len(rows) / max(t, 1e-6):.1f} fps", end="", flush=True)
            if args.seconds and t >= args.seconds:
                break
    except KeyboardInterrupt:
        pass
    print()
    with open(folder / "frames.csv", "w", newline="") as f:
        out = csv.writer(f)
        out.writerow(["index", "t", "bytes"])
        out.writerows(rows)
    seconds = rows[-1][1] if rows else 0
    meta = {
        "url": args.url,
        "label": args.label,
        "recorded": datetime.now().isoformat(timespec="seconds"),
        "frames": len(rows),
        "seconds": seconds,
        "fps": round(len(rows) / seconds, 2) if seconds else None,
        "size": size,
        "camera_status": status,
    }
    (folder / "meta.json").write_text(json.dumps(meta, indent=2))
    print(json.dumps(meta, indent=2))


if __name__ == "__main__":
    main()
