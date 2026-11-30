import math

import numpy as np
import pytest

from veer import HeadingEstimator, VeerMonitor

FPS = 6


def run(monitor: VeerMonitor, headings: list[float]) -> list:
    cues = []
    for i, h in enumerate(headings):
        cue = monitor.update(i / FPS, h)
        if cue:
            cues.append(cue)
    return cues


def sway(seconds: float, amplitude: float = 4.0, offset: float = 0.0) -> list[float]:
    """Chest twist with each step (~1.8 steps/s) around a fixed heading."""
    n = int(seconds * FPS)
    return [offset + amplitude * math.sin(2 * math.pi * 0.9 * i / FPS) for i in range(n)]


def test_straight_walk_with_step_sway_never_cues():
    monitor = VeerMonitor()
    assert run(monitor, sway(30, amplitude=6)) == []


def test_slow_drift_right_cues_right_once_it_passes_the_threshold():
    monitor = VeerMonitor()
    # 3 s straight, then drift right at 3 deg/s for 10 s.
    headings = sway(3) + [3.0 * i / FPS for i in range(10 * FPS)]
    cues = run(monitor, headings)
    assert cues and all(c.side == "right" for c in cues)
    first = cues[0]
    # 12 deg is reached ~4 s into the drift (+ smoothing lag), then held 1 s.
    assert 3 + 4 <= first.t <= 3 + 4 + 1.0 + 1.5
    assert first.speech == "Veering right."


def test_drift_left_cues_left():
    cues = run(VeerMonitor(), sway(3) + [-3.0 * i / FPS for i in range(10 * FPS)])
    assert cues and cues[0].side == "left"


def test_brief_swerve_under_hold_time_does_not_cue():
    # A half-second 20-degree swerve, e.g. stepping round something, then back.
    headings = sway(3) + [20.0] * (FPS // 2) + sway(5)
    assert run(VeerMonitor(), headings) == []


def test_cue_repeats_while_still_off_course_but_not_every_frame():
    cues = run(VeerMonitor(), sway(2) + [25.0] * (10 * FPS))
    assert 3 <= len(cues) <= 5  # ~every 2.5 s over ~9 s off course


def test_back_on_course_resets_so_a_new_veer_cues_again():
    monitor = VeerMonitor()
    headings = sway(2) + [25.0] * (3 * FPS) + [0.0] * (3 * FPS) + [-25.0] * (3 * FPS)
    sides = [c.side for c in run(monitor, headings)]
    assert "right" in sides and "left" in sides
    assert sides.index("right") < sides.index("left")


def test_lock_uses_the_heading_at_the_start_of_the_crossing():
    monitor = VeerMonitor()
    monitor.lock(40.0)  # e.g. lined up with the crossing at 40 deg
    assert run(monitor, sway(10, offset=40.0)) == []


def textured_scene(width: int = 640, height: int = 240, seed: int = 1) -> np.ndarray:
    rng = np.random.default_rng(seed)
    noise = rng.integers(0, 255, (height // 8, width // 8), dtype=np.uint8)
    big = np.kron(noise, np.ones((8, 8), np.uint8))
    return big


@pytest.mark.parametrize("method", ["phase", "flow"])
def test_estimator_reads_a_pan_as_a_turn_with_the_right_sign(method):
    scene = textured_scene()
    fx = 300.0
    estimator = HeadingEstimator(fx=fx, method=method)
    # View window slides RIGHT across the scene by 4 px per frame = the camera turning right.
    for i in range(20):
        estimator.update(scene[:, 100 + 4 * i: 100 + 4 * i + 320])
    expected = 19 * math.degrees(math.atan2(4, fx))
    assert estimator.heading == pytest.approx(expected, rel=0.1)
    assert estimator.heading > 0


@pytest.mark.parametrize("method", ["phase", "flow"])
def test_estimator_still_scene_stays_near_zero(method):
    scene = textured_scene()[:, :320]
    estimator = HeadingEstimator(fx=300.0, method=method)
    for _ in range(30):
        estimator.update(scene)
    assert abs(estimator.heading) < 0.5


def test_flow_ignores_points_inside_ignore_boxes():
    rng = np.random.default_rng(3)
    background = textured_scene(seed=4)[:, :320]
    estimator = HeadingEstimator(fx=300.0, method="flow")
    car = rng.integers(0, 255, (80, 120), dtype=np.uint8)
    for i in range(12):
        frame = background.copy()
        start = 60 + 10 * i  # A "car" sliding fast across a still background.
        frame[80:160, start % 200: start % 200 + 120] = car
        estimator.update(frame, ignore=[(0, 80, 320, 160)])
    assert abs(estimator.heading) < 1.0
