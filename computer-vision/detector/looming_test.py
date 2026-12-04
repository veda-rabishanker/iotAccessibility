import cv2
import numpy as np

from looming import LOOM_SECONDS, SIZE, LoomingDetector, growth


def _scene(seed: int = 1) -> np.ndarray:
    """A textured grey picture twice the working size (blurred noise: like a cluttered room)."""
    rng = np.random.default_rng(seed)
    noise = rng.integers(0, 256, (SIZE[1] * 2, SIZE[0] * 2)).astype(np.float32)
    return cv2.GaussianBlur(noise, (0, 0), 3).astype(np.uint8)


def _view(scene: np.ndarray, zoom: float, dx: float = 0.0, dy: float = 0.0) -> np.ndarray:
    """The ``SIZE`` frame seen through a camera zoomed ``zoom`` times into the scene centre,
    slid by (dx, dy) working pixels."""
    h, w = scene.shape
    cx, cy = w / 2 + dx * 2 / zoom, h / 2 + dy * 2 / zoom
    m = np.array([[zoom / 2, 0, SIZE[0] / 2 - cx * zoom / 2], [0, zoom / 2, SIZE[1] / 2 - cy * zoom / 2]])
    m[0, 0] = m[1, 1] = zoom / 2
    return cv2.warpAffine(scene, m.astype(np.float32), SIZE, flags=cv2.INTER_LINEAR)


def test_growth_measures_a_zoom():
    scene = _scene()
    scale = growth(_view(scene, 1.0), _view(scene, 1.24))
    assert scale is not None and abs(scale - 1.24) < 0.04


def test_sliding_picture_is_not_growth():
    """The chest turning or bouncing slides the picture; that is not coming closer."""
    scene = _scene(2)
    scale = growth(_view(scene, 1.0), _view(scene, 1.0, dx=12, dy=-8))
    assert scale == 1.0


def test_plain_view_tells_nothing():
    flat = np.full((SIZE[1], SIZE[0]), 120, np.uint8)
    assert growth(flat, flat) is None


def _walk(zoom_at, times):
    detector = LoomingDetector()
    scene = _scene(3)
    return [detector.update(_view(scene, zoom_at(t), dy=3 * np.sin(9 * t)), t) for t in times]


def test_closing_in_fast_fires_after_a_few_passes():
    # Walking at 1.2 m/s toward something 2.4 m away: size = 2.4 / (2.4 - 1.2 t).
    times = [i * 0.125 for i in range(10)]
    findings = _walk(lambda t: 2.4 / (2.4 - 1.2 * t), times)
    fired = [f for f in findings if f is not None]
    assert fired, "should warn while closing in"
    assert findings[3] is None  # needs half a second of history first
    assert fired[-1].side == "center"
    assert fired[-1].seconds_to_contact < LOOM_SECONDS


def test_something_far_away_does_not_fire():
    # 8 m away at walking pace: the view grows only ~8% over half a second.
    times = [i * 0.125 for i in range(12)]
    findings = _walk(lambda t: 8.0 / (8.0 - 1.2 * t), times)
    assert all(f is None for f in findings)


def test_standing_still_does_not_fire():
    times = [i * 0.125 for i in range(12)]
    assert all(f is None for f in _walk(lambda t: 1.0, times))
