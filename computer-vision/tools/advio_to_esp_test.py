import math

import numpy as np

from advio_to_esp import esp_crop, headings_deg, pitch_down_deg


def yaw_quat(degrees_left: float) -> list[float]:
    """Quaternion (w, x, y, z) for a turn about world up (+y); positive = counter-clockwise
    seen from above, which is a turn to the LEFT for someone facing -z."""
    half = math.radians(degrees_left) / 2
    return [math.cos(half), 0.0, math.sin(half), 0.0]


def test_facing_minus_z_is_heading_zero():
    assert abs(headings_deg(np.array([yaw_quat(0)]))[0]) < 1e-9


def test_right_turn_is_positive_and_left_is_negative():
    right, left = headings_deg(np.array([yaw_quat(-30), yaw_quat(30)]))
    assert math.isclose(right, 30, abs_tol=1e-6)
    assert math.isclose(left, -30, abs_tol=1e-6)


def test_heading_unwraps_past_half_a_turn():
    turns = np.array([yaw_quat(-d) for d in range(0, 400, 10)])
    out = headings_deg(turns)
    assert math.isclose(out[-1], 390, abs_tol=1e-6)
    assert np.all(np.diff(out) > 0)


def test_tilting_the_phone_down_does_not_change_heading():
    # Pitch 40 degrees down about the phone's x axis, then turn 20 degrees right.
    pitch = math.radians(-40) / 2
    q_pitch = np.array([math.cos(pitch), math.sin(pitch), 0.0, 0.0])
    q_yaw = np.array(yaw_quat(-20))
    w1, x1, y1, z1 = q_yaw
    w2, x2, y2, z2 = q_pitch
    q = [w1 * w2 - x1 * x2 - y1 * y2 - z1 * z2,
         w1 * x2 + x1 * w2 + y1 * z2 - z1 * y2,
         w1 * y2 - x1 * z2 + y1 * w2 + z1 * x2,
         w1 * z2 + x1 * y2 - y1 * x2 + z1 * w2]
    assert math.isclose(headings_deg(np.array([q]))[0], 20, abs_tol=1e-6)


def test_esp_crop_is_landscape_qvga():
    portrait = np.zeros((1280, 720, 3), np.uint8)
    assert esp_crop(portrait).shape == (240, 320, 3)


def test_pitch_down_reads_the_camera_tilt_below_the_horizon():
    tilt = math.radians(-30) / 2  # rotate about the phone's x axis: camera looks 30 deg down
    q = np.array([[math.cos(tilt), math.sin(tilt), 0.0, 0.0], yaw_quat(0)])
    down, level = pitch_down_deg(q)
    assert math.isclose(down, 30, abs_tol=1e-6) and abs(level) < 1e-9
