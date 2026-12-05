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
    p._frame_seq = 1
    return p, session


def _next_frame(p: Pipeline) -> None:
    """A new camera picture arrived (same pixels; the detector only runs on new ones)."""
    p._frame_seq += 1


def test_live_results_are_published_for_the_map_bridge(tmp_path, monkeypatch):
    p, session = _pipeline(tmp_path, monkeypatch)
    assert p.recent_detections() == () and p.latest_detections() is None
    p._infer_once()
    _next_frame(p)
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
        _next_frame(p)
    results = p.recent_detections()
    assert len(results) == DETECTIONS_KEPT and results[-1].seq == DETECTIONS_KEPT + 3
    p._stop_capture = lambda: None  # no capture thread in this test
    monkeypatch.setattr(pipeline_mod.threading, "Thread", _NoThread)
    p._restart_capture()
    assert p.recent_detections() == ()


def test_the_same_camera_frame_is_never_run_twice(tmp_path, monkeypatch):
    """A stalled stream leaves the same picture in place; it must not count as new sightings."""
    p, session = _pipeline(tmp_path, monkeypatch)
    for _ in range(4):
        p._infer_once()
    assert session.runs == 1
    _next_frame(p)
    p._infer_once()
    assert session.runs == 2


def test_weak_boxes_reach_the_tracker_but_not_the_map_bridge(tmp_path, monkeypatch):
    """The 0.3 bollard is under the live floor: it may continue a track, never be mapped."""
    p, _session = _pipeline(tmp_path, monkeypatch)
    seen = {}
    original = p._tracker.update

    def spy(boxes, now, shift=(0.0, 0.0), low=()):
        seen["boxes"], seen["low"] = boxes, list(low)
        return original(boxes, now, shift=shift, low=low)

    p._tracker.update = spy
    p._infer_once()
    assert sorted(b.class_name for b in seen["boxes"]) == ["person", "pole"]
    # The "bollard" prompt means class "pole"; it is the only weak box (score 0.3).
    assert [(b.class_name, b.confidence) for b in seen["low"]] == [("pole", 0.3)]
    assert all(b.confidence >= 0.45 for b in p.latest_detections().boxes)


class _NoThread:
    def __init__(self, *args, **kwargs) -> None:
        pass

    def start(self) -> None:
        pass


def test_a_spoken_cue_stays_published_long_enough_for_the_phone():
    """The next pass used to replace it at once with a quiet "holding" cue, so the phone,
    polling every 0.4 s, missed about half the warnings."""
    import time

    from policy import Cue, quiet

    p = Pipeline()
    spoken = Cue(kind="obstacle", speech="Person ahead. Keep right.", reason="pass", side="center",
                 class_name="person", timestamp=time.time())
    with p._lock:
        p._store_cue(spoken)
        p._store_cue(quiet("holding", "center", "person"))
        assert p._cue.kind == "obstacle"
        p._cue = spoken.__class__(**{**spoken.__dict__, "timestamp": time.time() - 2.0})
        p._store_cue(quiet("clear"))
        assert p._cue.kind == "quiet"


def test_control_url_targets_port_80_of_the_stream_host():
    from pipeline import control_url

    assert control_url("http://172.20.10.6:81/stream", True) == "http://172.20.10.6/control?flip=1"
    assert control_url("http://strider-cam.local:81/stream", False) == "http://strider-cam.local/control?flip=0"
    assert control_url("not a url", True) is None


def test_scene_lists_every_tracked_box_across_the_picture():
    from policy import Box
    from tracker import TrackView

    person = TrackView(1, Box("person", 3, 0.9, 0, 0, 64, 300), hits=5, approaching=True, seconds_to_contact=2.0)
    chair = TrackView(2, Box("chair", 2, 0.8, 560, 200, 640, 330), hits=4, approaching=False, seconds_to_contact=None)
    new = TrackView(3, Box("pole", 2, 0.8, 300, 0, 340, 300), hits=1, approaching=False, seconds_to_contact=None)
    scene = pipeline_mod.scene_of([person, chair, new], 640)
    assert [s["id"] for s in scene] == [1, 2, 3]  # a new track (1 hit) shows too
    assert scene[0] == {"id": 1, "class_name": "person", "x": 0.05, "h": 300, "approaching": True}
    assert scene[1]["x"] == 0.938 and scene[1]["class_name"] == "chair"


def test_snapshot_drops_a_stale_scene(monkeypatch):
    p = Pipeline()
    p._scene = [{"id": 1, "class_name": "chair", "x": 0.5, "h": 100, "approaching": False}]
    p._scene_time = pipeline_mod.time.time()
    assert len(p.snapshot()["scene"]) == 1
    p._scene_time -= pipeline_mod.SCENE_STALE_SECONDS + 0.1
    assert p.snapshot()["scene"] == []
