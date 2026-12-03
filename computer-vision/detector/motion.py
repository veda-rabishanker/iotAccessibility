"""How far the whole picture moved between two frames: the walker's chest turning and bouncing.

The ESP32-CAM has no motion sensor, so this is measured from the pictures. Each frame is
shrunk to a 64x48 grey thumbnail (``THUMB``, made by the caller: ``cv2.resize(gray, THUMB,
INTER_AREA)`` here, Skia on the phone), with its mean brightness removed so auto-exposure
changes do not look like motion. The shift is the offset with the lowest mean absolute
difference: a full search on 32x24 halves of the thumbnails, then +-1 cell at 64x48, then a
parabola through the neighbouring costs for a fraction of a cell. About 80k
subtract-and-compare steps per frame, cheap enough for the phone's JavaScript.

The tracker moves its boxes by this shift before matching (BoT-SORT's camera-motion
compensation, without its optical flow). Checked on two outdoor walks against OpenCV optical
flow (see ``motion_test.py`` and the 2026-12-02 handoff).

Pure NumPy; mirrored line for line by ``src/lib/detector/motion.ts``.
"""

from __future__ import annotations

import numpy as np

THUMB = (64, 48)  # (width, height) cells
# Search range at the coarse level, in coarse cells (each 2 fine cells): +-8 and +-6 fine
# cells, i.e. +-12.5% of the width and height (+-80 x +-60 px at 640x480).
COARSE_X = 4
COARSE_Y = 3
# Below this improvement over "no shift" (grey levels, 0-255), call it no shift: a flat or
# featureless view gives no reliable answer.
MIN_GAIN = 0.5


def prepare(thumb: np.ndarray) -> np.ndarray:
    """A 64x48 grey thumbnail (any numeric type) as float32 with its mean removed."""
    t = np.asarray(thumb, dtype=np.float32)
    return t - float(t.mean())


def _halve(t: np.ndarray) -> np.ndarray:
    return 0.25 * (t[0::2, 0::2] + t[1::2, 0::2] + t[0::2, 1::2] + t[1::2, 1::2])


def _cost(prev: np.ndarray, cur: np.ndarray, dx: int, dy: int) -> float:
    """Mean |cur(x, y) - prev(x - dx, y - dy)| over the overlap: content moved by (dx, dy)."""
    h, w = cur.shape
    x0, x1 = max(0, dx), min(w, w + dx)
    y0, y1 = max(0, dy), min(h, h + dy)
    a = cur[y0:y1, x0:x1]
    b = prev[y0 - dy : y1 - dy, x0 - dx : x1 - dx]
    return float(np.mean(np.abs(a - b)))


def _vertex(minus: float, centre: float, plus: float) -> float:
    """Offset (-0.5..0.5) of a parabola's lowest point through three equally spaced costs."""
    curve = minus - 2.0 * centre + plus
    if curve <= 1e-9:
        return 0.0
    return max(-0.5, min(0.5, 0.5 * (minus - plus) / curve))


def estimate_shift(prev: np.ndarray, cur: np.ndarray, frame_size: tuple[int, int]) -> tuple[float, float]:
    """Pixels (dx, dy) the picture content moved from ``prev`` to ``cur`` (both from
    ``prepare``), in a frame of ``frame_size`` = (width, height). Right and down are positive."""
    coarse_prev, coarse_cur = _halve(prev), _halve(cur)
    best = (0, 0)
    best_cost = _cost(coarse_prev, coarse_cur, 0, 0)
    for dy in range(-COARSE_Y, COARSE_Y + 1):
        for dx in range(-COARSE_X, COARSE_X + 1):
            c = _cost(coarse_prev, coarse_cur, dx, dy)
            if c < best_cost:
                best, best_cost = (dx, dy), c

    centre = (2 * best[0], 2 * best[1])
    costs: dict[tuple[int, int], float] = {}
    fine = centre
    fine_cost = float("inf")
    for dy in range(centre[1] - 1, centre[1] + 2):
        for dx in range(centre[0] - 1, centre[0] + 2):
            c = _cost(prev, cur, dx, dy)
            costs[(dx, dy)] = c
            if c < fine_cost:
                fine, fine_cost = (dx, dy), c

    still = costs[(0, 0)] if (0, 0) in costs else _cost(prev, cur, 0, 0)
    if still - fine_cost < MIN_GAIN:
        return 0.0, 0.0

    def around(dx: int, dy: int) -> float:
        if (dx, dy) not in costs:
            costs[(dx, dy)] = _cost(prev, cur, dx, dy)
        return costs[(dx, dy)]

    fx = fine[0] + _vertex(around(fine[0] - 1, fine[1]), fine_cost, around(fine[0] + 1, fine[1]))
    fy = fine[1] + _vertex(around(fine[0], fine[1] - 1), fine_cost, around(fine[0], fine[1] + 1))
    width, height = frame_size
    return fx * width / THUMB[0], fy * height / THUMB[1]
