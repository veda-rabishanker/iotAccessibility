"""Looming: whatever is straight ahead is filling more of the view, fast.

Works on any object, named or not, whether it moves toward the walker or the walker moves
toward it: the detector can miss a thing, or call it something different every frame, but
it cannot stop the picture from growing. (Biology uses the same signal: tau, time to contact
= size / rate of growth.)

How: take the middle of the picture from about ``LOOK_BACK`` seconds ago (``TEMPLATE_X`` x
``TEMPLATE_Y`` of a ``SIZE`` grey frame), enlarge it by each of ``SCALES`` and find where it
fits the current frame best (normalised correlation, so the chest turning or bouncing,
which only slides the picture, does not matter). If an enlarged copy fits clearly better
than the original size (``MIN_GAIN``), the view grew by that scale ``s`` over ``dt``, and a
flat surface at that scale reaches the camera in ``dt / (s - 1)`` seconds.

Only the middle third, never the sides: walking past a wall, the wall beside you also grows
(its forward distance shrinks) though you will never hit it. In the middle that only
happens for what is in your path. The floor is kept out (``TEMPLATE_Y`` stops above the
bottom) because the floor just ahead of a chest camera always grows fast.

A finding needs ``CONFIRM`` of the last ``CONFIRM_OF`` passes under ``LOOM_SECONDS`` so one
blurred frame cannot fire it. Pure OpenCV/NumPy; tested with synthetic zooms in
``looming_test.py``. Thresholds are first guesses, to tune on a recorded walk.
"""

from __future__ import annotations

from collections import deque
from dataclasses import dataclass

import cv2
import numpy as np

SIZE = (128, 96)  # (width, height) of the grey frame this works on
TEMPLATE_X = (0.33, 0.67)
TEMPLATE_Y = (0.2, 0.65)
LOOK_BACK = 0.5  # seconds
LOOK_BACK_RANGE = (0.3, 0.8)
SCALES = tuple(round(1.0 + 0.03 * i, 2) for i in range(21))  # 1.00 .. 1.60
# Correlation (0-1) the best enlarged copy must beat the original size by, and must reach.
MIN_GAIN = 0.04
MIN_SCORE = 0.5
# Grey-level standard deviation below which the middle is too plain to measure (a blank wall
# in the dark, motion blur).
MIN_TEXTURE = 6.0
LOOM_SECONDS = 2.0  # ~2.4 m at walking pace
VERY_NEAR_SECONDS = 0.9
CONFIRM = 2
CONFIRM_OF = 3


@dataclass(frozen=True)
class LoomingFinding:
    side: str
    seconds_to_contact: float


def shrink(gray: np.ndarray) -> np.ndarray:
    """A full-size grey frame as the ``SIZE`` frame ``update`` expects."""
    return cv2.resize(gray, SIZE, interpolation=cv2.INTER_AREA)


def growth(before: np.ndarray, after: np.ndarray) -> float | None:
    """How much the middle of ``before`` grew to fit ``after`` (1.0 = not at all), or None
    when it can't be told (too plain, or no scale fits well)."""
    h, w = before.shape[:2]
    x0, x1 = int(TEMPLATE_X[0] * w), int(TEMPLATE_X[1] * w)
    y0, y1 = int(TEMPLATE_Y[0] * h), int(TEMPLATE_Y[1] * h)
    template = before[y0:y1, x0:x1].astype(np.float32)
    if float(template.std()) < MIN_TEXTURE:
        return None
    image = after.astype(np.float32)
    scores = []
    for scale in SCALES:
        tw, th = int(round(template.shape[1] * scale)), int(round(template.shape[0] * scale))
        if tw >= w or th >= h:
            break
        scaled = cv2.resize(template, (tw, th), interpolation=cv2.INTER_LINEAR)
        result = cv2.matchTemplate(image, scaled, cv2.TM_CCOEFF_NORMED)
        scores.append(float(result.max()))
    if not scores:
        return None
    best = int(np.argmax(scores))
    if scores[best] < MIN_SCORE:
        return None
    if best == 0 or scores[best] - scores[0] < MIN_GAIN:
        return 1.0
    scale = SCALES[best]
    if 0 < best < len(scores) - 1:
        # Parabola through the neighbours for a fraction of a step.
        a, b, c = scores[best - 1], scores[best], scores[best + 1]
        denom = a - 2 * b + c
        if denom < 0:
            scale += 0.5 * (a - c) / denom * (SCALES[1] - SCALES[0])
    return scale


class LoomingDetector:
    def __init__(self) -> None:
        self._frames: deque[tuple[float, np.ndarray]] = deque()
        self._recent: deque[float | None] = deque(maxlen=CONFIRM_OF)

    def reset(self) -> None:
        self._frames.clear()
        self._recent.clear()

    def update(self, small: np.ndarray, now: float) -> LoomingFinding | None:
        """``small``: this frame as a ``SIZE`` grey image (``shrink``). Returns a finding
        when the middle of the view has been closing in fast for a few passes."""
        while self._frames and now - self._frames[0][0] > LOOK_BACK_RANGE[1]:
            self._frames.popleft()
        reference = None
        for t, frame in self._frames:
            age = now - t
            if LOOK_BACK_RANGE[0] <= age <= LOOK_BACK_RANGE[1] and (
                reference is None or abs(age - LOOK_BACK) < abs(now - reference[0] - LOOK_BACK)
            ):
                reference = (t, frame)
        self._frames.append((now, small))

        seconds = None
        if reference is not None:
            scale = growth(reference[1], small)
            if scale is not None and scale > 1.0:
                seconds = (now - reference[0]) / (scale - 1.0)
        self._recent.append(seconds)
        closing = [s for s in self._recent if s is not None and s < LOOM_SECONDS]
        if seconds is None or seconds >= LOOM_SECONDS or len(closing) < CONFIRM:
            return None
        return LoomingFinding(side="center", seconds_to_contact=min(closing[-CONFIRM:]))
