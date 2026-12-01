"""Estimate how far the collar camera points below the horizon, automatically, while the
walker walks. No calibration step for the user.

When the walker moves forward the camera moves forward, and walking is close to level. So
the angle between the camera's direction of travel and its viewing direction is its
downward tilt. The direction of travel comes from the essential matrix between consecutive
frames (OpenCV), which separates the camera's translation from its rotation (stride sway,
turning). One frame is noisy; the estimate is the median over a window of walking frames.

The tilt feeds the ground-plane distance in sightings.py (CameraGeometry.pitch_down_deg).
Camera height comes from the walker's height (camera_height_from_body_height).
"""

from __future__ import annotations

import math
from collections import deque
from dataclasses import dataclass

import cv2
import numpy as np

# Collar camera height as a share of body height: the top of the sternum sits at roughly
# 72% of standing height in adults (anthropometric tables put it at ~0.70-0.74).
COLLAR_HEIGHT_RATIO = 0.72

# Per-frame quality gates.
MIN_POINTS = 25  # tracked points that survive the forward-backward check
MIN_INLIERS = 20  # essential-matrix inliers
MIN_MEDIAN_FLOW_PX = 1.0  # below this the walker is standing still: no direction to read
FB_MAX_PX = 1.0  # forward-backward round-trip error allowed (pixels)
MAX_STEP_PITCH_DEG = 60.0  # a per-frame estimate beyond this is a failed solve


def camera_height_from_body_height(body_height_m: float) -> float:
    """Collar camera height for a walker of this height (metres)."""
    return COLLAR_HEIGHT_RATIO * body_height_m


@dataclass(frozen=True)
class TiltEstimate:
    pitch_down_deg: float
    samples: int  # walking frames the median is over
    spread_deg: float  # median absolute deviation of those frames


class TiltEstimator:
    """Feed it consecutive frames while the walker walks; read `estimate` once it has enough.

    `fx` is the focal length in pixels at the frame size used (CameraGeometry.fx);
    `ignore` boxes (people, vehicles) are left out because their own motion is not the
    walker's. Frames where the walker stands still are skipped automatically.
    """

    def __init__(self, fx: float, window: int = 400, min_samples: int = 40) -> None:
        self.fx = fx
        self.window = window
        self.min_samples = min_samples
        self._prev: np.ndarray | None = None
        self._pitches: deque[float] = deque(maxlen=window)
        self.last_step: float | None = None

    def reset(self) -> None:
        self._prev = None
        self._pitches.clear()

    def update(self, frame: np.ndarray, ignore: list[tuple[int, int, int, int]] | None = None) -> TiltEstimate | None:
        gray = frame if frame.ndim == 2 else cv2.cvtColor(frame, cv2.COLOR_BGR2GRAY)
        self.last_step = None
        if self._prev is not None and self._prev.shape == gray.shape:
            step = self._step(self._prev, gray, ignore or [])
            if step is not None:
                self._pitches.append(step)
                self.last_step = step
        self._prev = gray
        return self.estimate

    @property
    def estimate(self) -> TiltEstimate | None:
        if len(self._pitches) < self.min_samples:
            return None
        values = np.array(self._pitches)
        median = float(np.median(values))
        spread = float(np.median(np.abs(values - median)))
        return TiltEstimate(pitch_down_deg=median, samples=len(values), spread_deg=spread)

    def _step(self, prev: np.ndarray, gray: np.ndarray, ignore: list[tuple[int, int, int, int]]) -> float | None:
        h, w = prev.shape
        mask = np.full(prev.shape, 255, np.uint8)
        for x1, y1, x2, y2 in ignore:
            mask[max(0, y1):max(0, y2), max(0, x1):max(0, x2)] = 0
        pts = cv2.goodFeaturesToTrack(prev, maxCorners=300, qualityLevel=0.01, minDistance=7, mask=mask)
        if pts is None or len(pts) < MIN_POINTS:
            return None
        nxt, ok, _ = cv2.calcOpticalFlowPyrLK(prev, gray, pts, None, winSize=(21, 21), maxLevel=3)
        back, ok_back, _ = cv2.calcOpticalFlowPyrLK(gray, prev, nxt, None, winSize=(21, 21), maxLevel=3)
        good = (ok.ravel() == 1) & (ok_back.ravel() == 1) & (np.linalg.norm((back - pts).reshape(-1, 2), axis=1) < FB_MAX_PX)
        if good.sum() < MIN_POINTS:
            return None
        return pitch_from_matches(pts[good].reshape(-1, 2), nxt[good].reshape(-1, 2), self.fx, w, h)


def pitch_from_matches(a: np.ndarray, b: np.ndarray, fx: float, width: int, height: int) -> float | None:
    """Downward tilt (degrees) from matched points in two frames, assuming the camera moved
    level. None when the camera barely moved, moved sideways, or the solve failed."""
    if len(a) < MIN_POINTS or np.median(np.linalg.norm(b - a, axis=1)) < MIN_MEDIAN_FLOW_PX:
        return None  # standing still
    k = np.array([[fx, 0, width / 2], [0, fx, height / 2], [0, 0, 1]], dtype=np.float64)
    e, inliers = cv2.findEssentialMat(a, b, k, method=cv2.RANSAC, prob=0.999, threshold=1.0)
    if e is None or e.shape != (3, 3):
        return None
    n, _r, t, _m = cv2.recoverPose(e, a, b, k, mask=inliers)
    if n < MIN_INLIERS:
        return None
    # recoverPose maps first-camera points into the second camera: x2 = R x1 + t. Moving
    # forward by d makes t = -d, so the travel direction is -t, up to the essential
    # matrix's sign ambiguity: take the one that points forward.
    travel = -t.ravel()
    if travel[2] < 0:
        travel = -travel
    if travel[2] <= 0.3 * np.linalg.norm(travel):  # mostly sideways: not walking forward
        return None
    # Camera axes: x right, y down, z forward. Level travel seen by a camera tilted down
    # points "up" in the image (negative y).
    pitch = math.degrees(math.atan2(-travel[1], travel[2]))
    if abs(pitch) > MAX_STEP_PITCH_DEG:
        return None
    return pitch
