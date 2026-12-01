import math

import numpy as np
import pytest

from tilt import TiltEstimator, camera_height_from_body_height, pitch_from_matches

W, H, FX = 640, 480, 614.0


def rot_x(deg: float) -> np.ndarray:
    a = math.radians(deg)
    return np.array([[1, 0, 0], [0, math.cos(a), -math.sin(a)], [0, math.sin(a), math.cos(a)]])


def rot_y(deg: float) -> np.ndarray:
    a = math.radians(deg)
    return np.array([[math.cos(a), 0, math.sin(a)], [0, 1, 0], [-math.sin(a), 0, math.cos(a)]])


def project(points_cam: np.ndarray) -> np.ndarray:
    return np.stack([FX * points_cam[:, 0] / points_cam[:, 2] + W / 2,
                     FX * points_cam[:, 1] / points_cam[:, 2] + H / 2], 1)


def walk_step(pitch_down: float, sway_deg: float = 0.0, yaw_deg: float = 0.0, seed: int = 0,
              step_m: float = 0.25, noise_px: float = 0.0):
    """A street scene (points 2-25 m ahead, ground and walls) seen by a camera tilted down by
    `pitch_down` before and after a level step forward, with optional rotation in between."""
    rng = np.random.default_rng(seed)
    n = 300
    world = np.stack([rng.uniform(-6, 6, n), rng.uniform(-1.4, 2.5, n), rng.uniform(2, 25, n)], 1)  # x right, y down, z ahead
    world[:100, 1] = 1.3  # a third of the points on the ground, 1.3 m below the camera
    # World -> camera. With y pointing down, rot_x(+t) as world->camera makes the camera's
    # viewing axis (0, sin t, cos t) in the world: tilted DOWN by t.
    to_cam1 = rot_x(pitch_down)
    to_cam2 = rot_x(pitch_down) @ rot_y(yaw_deg) @ rot_x(sway_deg)
    cam1 = world @ to_cam1.T
    cam2 = (world - np.array([0, 0, step_m])) @ to_cam2.T
    keep = (cam1[:, 2] > 0.5) & (cam2[:, 2] > 0.5)
    a, b = project(cam1[keep]), project(cam2[keep])
    inside = (a[:, 0] > 0) & (a[:, 0] < W) & (a[:, 1] > 0) & (a[:, 1] < H) & (b[:, 0] > 0) & (b[:, 0] < W) & (b[:, 1] > 0) & (b[:, 1] < H)
    a, b = a[inside], b[inside]
    if noise_px:
        a = a + rng.normal(0, noise_px, a.shape)
        b = b + rng.normal(0, noise_px, b.shape)
    return a.astype(np.float32), b.astype(np.float32)


@pytest.mark.parametrize("tilt", [0.0, 8.0, 14.0, 25.0])
def test_reads_the_tilt_of_a_level_step(tilt):
    # Sanity-check the scene itself: the camera's viewing axis points down by `tilt`.
    axis_in_world = rot_x(tilt).T @ np.array([0, 0, 1.0])
    assert math.degrees(math.atan2(axis_in_world[1], axis_in_world[2])) == pytest.approx(tilt)
    a, b = walk_step(tilt)
    assert pitch_from_matches(a, b, FX, W, H) == pytest.approx(tilt, abs=0.5)


def test_turning_does_not_change_the_reading_and_a_bob_reads_as_the_later_tilt():
    # Turning 3 degrees between frames: tilt still 12 exactly without pixel noise, and as a
    # median over steps with noise (one noisy turning step alone can be a few degrees off).
    a, b = walk_step(12.0, yaw_deg=3.0, seed=4)
    assert pitch_from_matches(a, b, FX, W, H) == pytest.approx(12.0, abs=0.2)
    noisy = [pitch_from_matches(*walk_step(12.0, yaw_deg=3.0, noise_px=0.3, seed=s), FX, W, H) for s in range(15)]
    assert float(np.median([p for p in noisy if p is not None])) == pytest.approx(12.0, abs=1.0)
    # The chest bobs 2 degrees down between frames: the reading is the tilt at the second
    # frame (14). Bobs go both ways while walking, so the median over steps is the mean tilt.
    a, b = walk_step(12.0, sway_deg=2.0, yaw_deg=3.0, noise_px=0.3, seed=4)
    assert pitch_from_matches(a, b, FX, W, H) == pytest.approx(14.0, abs=0.7)


def test_standing_still_gives_no_reading():
    a, b = walk_step(12.0, step_m=0.001)
    assert pitch_from_matches(a, b, FX, W, H) is None


def test_median_over_many_noisy_steps():
    est = TiltEstimator(FX, min_samples=20)
    rng = np.random.default_rng(7)
    for i in range(40):
        sway = rng.normal(0, 2)  # the chest bobs with each step
        a, b = walk_step(15.0, sway_deg=sway, yaw_deg=rng.normal(0, 2), noise_px=0.5, seed=i)
        step = pitch_from_matches(a, b, FX, W, H)
        if step is not None:
            est._pitches.append(step)
    result = est.estimate
    assert result is not None and result.samples >= 20
    assert result.pitch_down_deg == pytest.approx(15.0, abs=1.0)


def test_no_estimate_until_enough_walking():
    est = TiltEstimator(FX, min_samples=40)
    for i in range(10):
        a, b = walk_step(10.0, seed=i)
        est._pitches.append(pitch_from_matches(a, b, FX, W, H))
    assert est.estimate is None


def test_camera_height_from_body_height():
    assert camera_height_from_body_height(1.75) == pytest.approx(1.26)
    assert camera_height_from_body_height(1.60) == pytest.approx(1.152)
