"""Veer detection for street crossings, from the collar camera alone.

The camera is strapped to the walker, so when the walker turns the camera turns and the
whole scene slides sideways in the picture. ``HeadingEstimator`` measures that slide
between consecutive frames and adds it up into a heading (degrees, positive = turned
right). ``VeerMonitor`` locks the heading when a crossing starts and cues "veering left"
or "veering right" when the walker has drifted off it.

It catches turning off course. It cannot see a walker who keeps facing straight but
drifts sideways; that needs the crosswalk stripes.
"""

from __future__ import annotations

import math
from collections import deque
from dataclasses import dataclass

import cv2
import numpy as np

METHODS = ("phase", "flow")
FB_MAX_PX = 1.0  # Largest round-trip error (pixels) for a tracked point to count.


class HeadingEstimator:
    """Accumulates the camera's turning from frame to frame.

    ``fx`` is the focal length in pixels at the frame width used (fx = width / 2 /
    tan(horizontal_fov / 2)); it turns a sideways shift in pixels into degrees.

    Methods:
    - ``phase``: phase correlation of the whole frame. Fast; a large mover that fills
      the view can pull it.
    - ``flow``: tracks corner points and fits shift = turn + k * (x - centre), so the
      outward spread of walking forward is not read as a turn. Points inside ``ignore``
      boxes (detected vehicles, people) are dropped.
    """

    def __init__(self, fx: float, method: str = "flow") -> None:
        if method not in METHODS:
            raise ValueError(f"method must be one of {METHODS}")
        self.fx = fx
        self.method = method
        self.heading = 0.0
        self._prev: np.ndarray | None = None
        self._window: np.ndarray | None = None
        self.last_confidence = 0.0
        self.last_turn = 0.0  # Degrees turned between the last two frames.
        self.last_source = ""  # "flow", "phase" or "held": which measurement was used.

    def reset(self) -> None:
        self.heading = 0.0
        self.last_turn = 0.0
        self._prev = None

    def update(self, frame: np.ndarray, ignore: list[tuple[int, int, int, int]] | None = None) -> float:
        """Feed the next frame (BGR or grey). Returns the heading so far, in degrees."""
        gray = frame if frame.ndim == 2 else cv2.cvtColor(frame, cv2.COLOR_BGR2GRAY)
        if self._prev is not None and self._prev.shape == gray.shape:
            if self.method == "flow":
                dx, confidence = self._flow_shift(self._prev, gray, ignore or [])
            else:
                dx, confidence = self._phase_shift(self._prev, gray)
            self.last_confidence = confidence
            # No trustworthy measurement counts as no turn. Falling back to the whole frame,
            # or assuming the walker kept turning, both raised false alerts on ADVIO.
            self.last_turn = 0.0
            self.last_source = "none"
            if dx is not None:
                # The scene slides left (dx < 0) when the camera turns right.
                self.last_turn = -math.degrees(math.atan2(dx, self.fx))
                self.last_source = self.method
            self.heading += self.last_turn
        self._prev = gray
        return self.heading

    def _phase_shift(self, prev: np.ndarray, gray: np.ndarray) -> tuple[float | None, float]:
        if self._window is None or self._window.shape != gray.shape:
            self._window = cv2.createHanningWindow((gray.shape[1], gray.shape[0]), cv2.CV_64F)
        (dx, _dy), response = cv2.phaseCorrelate(prev.astype(np.float64), gray.astype(np.float64), self._window)
        if response < 0.05:  # No clear match (blur, blank scene): assume no turn.
            return None, response
        return dx, response

    def _flow_shift(self, prev: np.ndarray, gray: np.ndarray,
                    ignore: list[tuple[int, int, int, int]]) -> tuple[float | None, float]:
        mask = np.full(prev.shape, 255, np.uint8)
        for x1, y1, x2, y2 in ignore:
            mask[max(0, y1):max(0, y2), max(0, x1):max(0, x2)] = 0
        points = cv2.goodFeaturesToTrack(prev, maxCorners=200, qualityLevel=0.01, minDistance=7, mask=mask)
        if points is None or len(points) < 12:
            return None, 0.0
        moved, status, _err = cv2.calcOpticalFlowPyrLK(prev, gray, points, None, winSize=(21, 21), maxLevel=3)
        # Forward-backward check: track back and keep points that return to where they
        # started. Repeating texture (paving, rails) matches the neighbouring tile and fails.
        back, back_status, _err = cv2.calcOpticalFlowPyrLK(gray, prev, moved, None, winSize=(21, 21), maxLevel=3)
        round_trip = np.linalg.norm((back - points).reshape(-1, 2), axis=1)
        good = (status.ravel() == 1) & (back_status.ravel() == 1) & (round_trip < FB_MAX_PX)
        if good.sum() < 12:
            return None, 0.0
        x = points[good, 0, 0]
        dx = moved[good, 0, 0] - x
        centred = x - prev.shape[1] / 2
        # Robust fit of dx = turn + spread * centred: least squares, drop outliers, refit.
        keep = np.ones(len(dx), bool)
        for _ in range(3):
            design = np.stack([np.ones(keep.sum()), centred[keep]], 1)
            (turn, spread), *_ = np.linalg.lstsq(design, dx[keep], rcond=None)
            residual = np.abs(dx - (turn + spread * centred))
            scale = 1.4826 * np.median(residual[keep]) + 0.5
            new_keep = residual < 2.5 * scale
            if new_keep.sum() < 12 or np.array_equal(new_keep, keep):
                break
            keep = new_keep
        return float(turn), float(keep.mean())


@dataclass
class VeerCue:
    t: float
    side: str  # "left" or "right"
    off_by_deg: float

    @property
    def speech(self) -> str:
        return f"Veering {self.side}."


class VeerMonitor:
    """Turns a heading stream into "veering left/right" cues during a crossing.

    The heading is smoothed over ``smooth_s`` to ignore the chest's twist with each step.
    A cue fires when the smoothed heading is more than ``threshold_deg`` off the locked
    heading for ``hold_s``; it repeats every ``repeat_s`` while still off, and stops once
    the walker is back within ``release_deg``.
    """

    def __init__(self, threshold_deg: float = 12.0, hold_s: float = 1.0, release_deg: float = 6.0,
                 smooth_s: float = 1.0, repeat_s: float = 2.5) -> None:
        self.threshold_deg = threshold_deg
        self.hold_s = hold_s
        self.release_deg = release_deg
        self.smooth_s = smooth_s
        self.repeat_s = repeat_s
        self.locked: float | None = None
        self._recent: deque[tuple[float, float]] = deque()
        self._off_since: float | None = None
        self._off_side: str | None = None
        self._last_cue_t = -math.inf
        self._cued_this_veer = False

    def lock(self, heading: float | None = None) -> None:
        """Start a crossing. With no heading given, the next smoothed reading is used."""
        self.locked = heading
        self._recent.clear()
        self._off_since = None
        self._off_side = None
        self._last_cue_t = -math.inf
        self._cued_this_veer = False

    def smoothed(self) -> float | None:
        if not self._recent:
            return None
        return float(np.mean([h for _t, h in self._recent]))

    def update(self, t: float, heading: float) -> VeerCue | None:
        self._recent.append((t, heading))
        while self._recent and self._recent[0][0] < t - self.smooth_s:
            self._recent.popleft()
        current = self.smoothed()
        if self.locked is None:
            self.locked = current
            return None
        off = current - self.locked
        side = "right" if off > 0 else "left"
        if abs(off) <= self.release_deg or (self._off_side and side != self._off_side):
            self._off_since = None
            self._off_side = None
            self._cued_this_veer = False
        if abs(off) < self.threshold_deg:
            return None
        if self._off_since is None:
            self._off_since, self._off_side = t, side
        if t - self._off_since < self.hold_s:
            return None
        if self._cued_this_veer and t - self._last_cue_t < self.repeat_s:
            return None
        self._last_cue_t = t
        self._cued_this_veer = True
        return VeerCue(t=t, side=side, off_by_deg=round(abs(off), 1))
