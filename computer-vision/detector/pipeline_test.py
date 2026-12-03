import numpy as np

import pipeline as pipeline_mod
from eval_log import EvalLog
from pipeline import DETECTIONS_KEPT, DetectorSpec, Pipeline
from vocab import WALK


class _FakeSession:
    """A YOLOE one-to-many head [1, 4+K, N] with one pole, one person and one weak pole."""

    def __init__(self) -> None:
        pred = np.zeros((1, 4 + WALK.size, 3), np.float32)
        # Letterboxed 640x640 network pixels for a 640x480 frame (pad_y 80).
        pred[0, :4, 0] = [315, 390, 30, 300]
        pred[0, 4 + 8, 0] = 0.6  # "pole"
        pred[0, :4, 1] = [100, 400, 80, 200]
        pred[0, 4 + 6, 1] = 0.9  # "person"
        pred[0, :4, 2] = [500, 400, 20, 200]
        pred[0, 4 + 9, 2] = 0.3  # "bollard", under the live floor
        self.pred = pred
        self.runs = 0

    def get_inputs(self):
        class _Input:
            name = "images"

        return [_Input()]

    def run(self, _outputs, _feed):
        self.runs += 1
        return [self.pred]


def _pipeline(tmp_path, monkeypatch) -> tuple[Pipeline, _FakeSession]:
    weights = tmp_path / "fake.onnx"
    weights.write_bytes(b"x")
    spec = DetectorSpec("fake", "fake", weights, WALK)
    monkeypatch.setitem(pipeline_mod.DETECTORS, "fake", spec)
    p = Pipeline()
    p._log = EvalLog(tmp_path)
    p._detector = "fake"
    session = _FakeSession()
    p._sessions["fake"] = session
    rng = np.random.default_rng(0)
    p._frame = rng.integers(40, 200, (480, 640, 3), dtype=np.uint8)  # passes the quality gate
    p._camera_opened = True
    return p, session


def test_live_results_are_published_for_the_map_bridge(tmp_path, monkeypatch):
    p, session = _pipeline(tmp_path, monkeypatch)
    assert p.recent_detections() == () and p.latest_detections() is None
    p._infer_once()
    p._infer_once()
    results = p.recent_detections()
    assert session.runs == 2  # one model run per result; the bridge adds none
    assert [r.seq for r in results] == [1, 2] and p.latest_detections() is results[-1]
    first = results[0]
    assert first.frame_size == (640, 480)
    # The live decode floor applies (the 0.3 bollard is not there).
    assert sorted(b.class_name for b in first.boxes) == ["person", "pole"]
    assert isinstance(first.boxes, tuple)
    assert p.live_detector() == "fake.onnx"


def test_only_recent_live_results_are_kept_and_a_new_camera_clears_them(tmp_path, monkeypatch):
    p, _session = _pipeline(tmp_path, monkeypatch)
    for _ in range(DETECTIONS_KEPT + 3):
        p._infer_once()
    results = p.recent_detections()
    assert len(results) == DETECTIONS_KEPT and results[-1].seq == DETECTIONS_KEPT + 3
    p._stop_capture = lambda: None  # no capture thread in this test
    monkeypatch.setattr(pipeline_mod.threading, "Thread", _NoThread)
    p._restart_capture()
    assert p.recent_detections() == ()


class _NoThread:
    def __init__(self, *args, **kwargs) -> None:
        pass

    def start(self) -> None:
        pass
