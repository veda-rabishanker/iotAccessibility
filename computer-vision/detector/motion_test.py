import numpy as np

from motion import THUMB, estimate_shift, prepare

W, H = THUMB
FRAME = (640, 480)  # 10 px per thumbnail cell


def _scene(seed: int = 0) -> np.ndarray:
    """A textured 64x48 view with a margin, so shifted crops stay inside it."""
    rng = np.random.default_rng(seed)
    big = rng.integers(0, 255, (H + 40, W + 40)).astype(np.float32)
    # Blur a little: real thumbnails are smooth, and the parabola needs a smooth cost.
    for _ in range(2):
        big = (big + np.roll(big, 1, 0) + np.roll(big, 1, 1) + np.roll(big, (1, 1), (0, 1))) / 4
    return big


def _view(big: np.ndarray, dx: int, dy: int) -> np.ndarray:
    """The window whose content appears moved by (dx, dy) cells relative to _view(big, 0, 0)."""
    return big[20 - dy : 20 - dy + H, 20 - dx : 20 - dx + W]


def test_still_view_is_no_shift():
    big = _scene()
    a = prepare(_view(big, 0, 0))
    assert estimate_shift(a, a.copy(), FRAME) == (0.0, 0.0)


def test_whole_cell_shifts_are_found_in_frame_pixels():
    big = _scene(1)
    prev = prepare(_view(big, 0, 0))
    for dx, dy in [(3, 0), (-5, 0), (0, 2), (-2, -3), (7, 5), (-8, -6)]:
        sx, sy = estimate_shift(prev, prepare(_view(big, dx, dy)), FRAME)
        assert abs(sx - 10 * dx) <= 3 and abs(sy - 10 * dy) <= 3, (dx, dy, sx, sy)


def test_brightness_change_alone_is_not_motion():
    big = _scene(2)
    prev = prepare(_view(big, 0, 0))
    brighter = prepare(_view(big, 0, 0) * 1.0 + 40.0)
    assert estimate_shift(prev, brighter, FRAME) == (0.0, 0.0)


def test_featureless_view_is_no_shift():
    flat = prepare(np.full((H, W), 120.0))
    assert estimate_shift(flat, flat.copy(), FRAME) == (0.0, 0.0)


def test_half_cell_shift_is_interpolated():
    # Content moved 2.5 cells: average of the 2- and 3-cell views.
    big = _scene(3)
    prev = prepare(_view(big, 0, 0))
    cur = prepare(0.5 * (_view(big, 2, 0) + _view(big, 3, 0)))
    sx, sy = estimate_shift(prev, cur, FRAME)
    assert 20 <= sx <= 30 and abs(sy) <= 3, (sx, sy)


def test_shift_scales_with_frame_size():
    big = _scene(4)
    prev = prepare(_view(big, 0, 0))
    cur = prepare(_view(big, 4, 0))
    sx, _ = estimate_shift(prev, cur, (320, 240))
    assert abs(sx - 20) <= 2
