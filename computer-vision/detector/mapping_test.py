import json
import math

import numpy as np
import pytest

from mapping import DETECTIONS_STALE_S, FIX_STALE_S, FixTracker, MappingBridge, PhoneFix, parse_fix
from policy import Box
from sightings import map_confidence
from supabase_client import RejectedSighting
from vocab import MAP, MAP_PROMPTS, STREET_PROMPTS, read_prompts, vocab_from_prompts, walk_prompts
from yolo import Detections

M_PER_DEG = 111_320.0


def fix_at(t, north=0.0, east=0.0, course=None, speed=None, lat0=30.2849, lng0=-97.7341):
    return PhoneFix(t=t, lat=lat0 + north / M_PER_DEG,
                    lng=lng0 + east / (M_PER_DEG * math.cos(math.radians(lat0))),
                    accuracy_m=5.0, course_deg=course, speed_mps=speed)


def body(**over):
    return {"lat": 30.2849, "lng": -97.7341, "accuracyM": 6.0, "deviceId": "abc123", **over}


# ---- parse_fix ---------------------------------------------------------------

def test_parse_fix_accepts_the_app_body():
    m = parse_fix(body(courseDeg=90.0, speedMps=1.2, bodyHeightM=1.75), now=5.0)
    assert m.device_id == "abc123" and m.body_height_m == 1.75
    assert m.fix.t == 5.0 and m.fix.course_deg == 90.0 and m.fix.speed_mps == 1.2


def test_parse_fix_drops_unknown_course_and_odd_height():
    m = parse_fix(body(courseDeg=-1, speedMps=-1, bodyHeightM=7), now=0)
    assert m.fix.course_deg is None and m.fix.speed_mps is None and m.body_height_m is None


@pytest.mark.parametrize("bad", [
    None, [], body(lat=91), body(lng="x"), body(accuracyM=-1), body(deviceId=""),
    body(deviceId="x" * 65), body(lat=float("nan")), body(lat=True),
])
def test_parse_fix_rejects_bad_bodies(bad):
    with pytest.raises(ValueError):
        parse_fix(bad, now=0)


# ---- FixTracker --------------------------------------------------------------

def test_heading_from_course_when_moving():
    tracker = FixTracker()
    tracker.add(fix_at(0, course=270.0, speed=1.3))
    assert tracker.heading_deg == 270.0


def test_heading_from_recent_fixes_when_no_course():
    tracker = FixTracker()
    for i in range(5):
        tracker.add(fix_at(i, east=1.2 * i))  # walking east, no course
    assert tracker.heading_deg == pytest.approx(90.0, abs=1)


def test_standing_still_keeps_the_last_direction():
    tracker = FixTracker()
    for i in range(5):
        tracker.add(fix_at(i, north=1.2 * i))
    for i in range(5, 15):
        tracker.add(fix_at(i, north=4.8 + 0.1 * ((i % 2) - 0.5)))  # GPS jitter in place
    assert tracker.heading_deg == pytest.approx(0.0, abs=1)


def test_current_is_none_until_a_direction_and_when_stale():
    tracker = FixTracker()
    tracker.add(fix_at(0))
    assert tracker.current(0.5) is None  # no direction yet
    tracker.add(fix_at(1, course=10.0, speed=1.0))
    assert tracker.current(1.5).heading_deg == 10.0
    assert tracker.current(1 + FIX_STALE_S + 0.1) is None


# ---- detector choice -----------------------------------------------------------

def test_extra_wordings_mean_pole():
    vocab = vocab_from_prompts("m", ["car", "lamp post", "something new"])
    assert [vocab.lookup(i).class_name for i in range(3)] == ["vehicle", "pole", "pole"]
    assert vocab.lookup(0).mover


def test_map_vocabulary_is_street_prompts_then_pole_wordings():
    assert MAP.size == len(STREET_PROMPTS) + 6
    assert MAP.lookup(len(STREET_PROMPTS)).class_name == "pole"
    # The live model's indoor words stay out of the map model.
    assert [p for p, _ in MAP_PROMPTS[: len(STREET_PROMPTS)]] == walk_prompts()[: len(STREET_PROMPTS)]
    assert "chair" in walk_prompts() and "chair" not in [p for p, _ in MAP_PROMPTS]


def test_read_prompts_handles_bad_files(tmp_path):
    (tmp_path / "a.json").write_text("not json")
    (tmp_path / "b.json").write_text(json.dumps({"prompts": [1, 2]}))
    assert read_prompts(tmp_path / "a.json") is None
    assert read_prompts(tmp_path / "b.json") is None
    assert read_prompts(tmp_path / "missing.json") is None


# ---- confidence on the map's scale ---------------------------------------------

def test_reported_confidence_always_passes_the_map_floor():
    assert map_confidence(0.25) == 0.5
    assert map_confidence(0.31) == 0.56
    assert map_confidence(0.9) == 1.0
    assert map_confidence(0.1) == 0.5


# ---- the bridge end to end, fed fake live-detector results ------------------------

POLE = Box(class_name="pole", rank=2, confidence=0.6, x0=300, y0=150, x1=330, y1=470)


class Clock:
    def __init__(self):
        self.t = 100.0

    def __call__(self):
        return self.t


class FakeLive:
    """Stands in for the pipeline: frames for tilt, and recent live results (oldest first)."""

    def __init__(self, clock, boxes=(POLE,), size=(640, 480)):
        self.clock, self.boxes, self.size = clock, tuple(boxes), size
        self.results: list[Detections] = []
        self.frame_seq = 0

    def frames(self):
        self.frame_seq += 1
        return np.zeros((self.size[1], self.size[0], 3), np.uint8), self.frame_seq

    def infer(self, boxes=None):
        seq = self.results[-1].seq + 1 if self.results else 1
        self.results = [*self.results[-9:], Detections(seq, self.clock.t, self.size,
                                                       self.boxes if boxes is None else tuple(boxes))]

    def recent(self):
        return tuple(self.results)


def make_bridge(tmp_path, uploader, config=object(), boxes=(POLE,)):
    clock = Clock()
    live = FakeLive(clock, boxes)
    bridge = MappingBridge(live.frames, live.recent, config, detector_name=lambda: "yoloe26n_walk.onnx",
                           uploader=uploader, log_dir=tmp_path, clock=clock)
    bridge.live = live
    return bridge, clock


def walk(bridge, clock, seconds):
    """Live results every 0.25 s, the bridge ticking after each."""
    reports = []
    for _ in range(int(seconds / 0.25)):
        clock.t += 0.25
        bridge.live.infer()
        bridge.set_fix(body(courseDeg=0.0, speedMps=1.2, bodyHeightM=1.8))
        reports += bridge.step()
    return reports


def test_bridge_does_nothing_without_fixes(tmp_path):
    bridge, clock = make_bridge(tmp_path, uploader=lambda c, r: {})
    for _ in range(20):
        clock.t += 0.25
        assert bridge.step() == []


def test_bridge_reports_a_steady_pole_and_uploads_it_once(tmp_path):
    sent = []
    bridge, clock = make_bridge(tmp_path, uploader=lambda c, r: sent.append(r) or {"merged": False})
    reports = walk(bridge, clock, 4)
    assert len(reports) == 1
    r = reports[0]
    assert r["kind"] == "pole" and r["deviceId"] == "abc123" and r["source"] == "camera"
    assert r["confidence"] >= 0.5 and r["accuracyM"] <= 30
    assert r["location"]["lat"] > 30.2849  # placed ahead (north) of the walker
    while bridge.upload_next():
        pass
    assert sent == [r]
    status = bridge.status()
    assert status["found"] == 1 and status["sent"] == 1 and status["queued"] == 0 and status["active"]
    logged = [json.loads(line) for line in next(tmp_path.glob("sightings-*.jsonl")).read_text().splitlines()]
    assert logged[0]["uploaded"] is True


def test_bridge_keeps_reports_through_network_failures(tmp_path):
    calls = {"n": 0}

    def flaky(config, report):
        calls["n"] += 1
        if calls["n"] == 1:
            raise OSError("no network")
        return {"merged": True}

    bridge, clock = make_bridge(tmp_path, uploader=flaky)
    walk(bridge, clock, 4)
    assert bridge.upload_next() is False  # failed, kept
    assert bridge.status()["queued"] == 1
    assert bridge.upload_next() is True
    status = bridge.status()
    assert status["sent"] == 1 and status["merged"] == 1 and status["failed"] == 1


def test_bridge_drops_rejected_reports(tmp_path):
    def reject(config, report):
        raise RejectedSighting("accuracy", "rejected: accuracy")

    bridge, clock = make_bridge(tmp_path, uploader=reject)
    walk(bridge, clock, 4)
    assert bridge.upload_next() is True
    status = bridge.status()
    assert status["rejected"] == 1 and status["queued"] == 0 and status["lastError"] == "rejected: accuracy"


def test_bridge_logs_only_when_not_configured(tmp_path):
    bridge, clock = make_bridge(tmp_path, uploader=lambda c, r: pytest.fail("must not upload"), config=None)
    walk(bridge, clock, 4)
    assert bridge.upload_next() is True
    assert bridge.status()["configured"] is False


def test_bridge_uses_each_live_result_once(tmp_path):
    bridge, clock = make_bridge(tmp_path, uploader=lambda c, r: {})
    seen = []
    bridge._reporter.update = lambda boxes, now, fix, **kw: seen.append((now, kw["frame_size"])) or []
    bridge.set_fix(body(courseDeg=0.0, speedMps=1.2))
    bridge.live.infer()
    bridge.step()
    bridge.step()  # nothing new: not fed again
    assert len(seen) == 1
    # Several results between two ticks (live 8 Hz, bridge 5 Hz): every one is fed, in order.
    for _ in range(3):
        clock.t += 0.1
        bridge.live.infer()
    bridge.step()
    assert [t for t, _ in seen] == pytest.approx([100.0, 100.1, 100.2, 100.3])
    assert seen[0][1] == (640, 480)


def test_bridge_skips_stale_live_results(tmp_path):
    bridge, clock = make_bridge(tmp_path, uploader=lambda c, r: {})
    seen = []
    bridge._reporter.update = lambda boxes, now, fix, **kw: seen.append(now) or []
    bridge.live.infer()  # the detector's last result, then it stalls
    clock.t += DETECTIONS_STALE_S + 0.5
    bridge.set_fix(body(courseDeg=0.0, speedMps=1.2))
    assert bridge.step() == [] and seen == []


def test_bridge_ignores_live_movers_and_unmapped_classes(tmp_path):
    person = Box(class_name="person", rank=2, confidence=0.9, x0=100, y0=100, x1=200, y1=470, mover=True)
    chair = Box(class_name="chair", rank=2, confidence=0.9, x0=400, y0=300, x1=500, y1=470)
    bridge, clock = make_bridge(tmp_path, uploader=lambda c, r: {}, boxes=(person, chair))
    assert walk(bridge, clock, 4) == []
    assert bridge._mover_boxes == [(100, 100, 200, 470)]  # kept out of the tilt estimate


def test_bridge_places_with_the_live_frame_size(tmp_path):
    clock = Clock()
    # The same pole in a QVGA frame: half the pixels, same place.
    small = Box(class_name="pole", rank=2, confidence=0.6, x0=150, y0=75, x1=165, y1=235)
    live = FakeLive(clock, (small,), size=(320, 240))
    bridge = MappingBridge(live.frames, live.recent, object(), uploader=lambda c, r: {},
                           log_dir=tmp_path, clock=clock)
    bridge.live = live
    vga, vga_clock = make_bridge(tmp_path, uploader=lambda c, r: {})
    a, b = walk(bridge, clock, 4), walk(vga, vga_clock, 4)
    assert len(a) == len(b) == 1
    assert a[0]["location"]["lat"] == pytest.approx(b[0]["location"]["lat"], abs=2e-6)


def test_status_names_the_live_detector(tmp_path):
    bridge, _clock = make_bridge(tmp_path, uploader=lambda c, r: {})
    assert bridge.status()["detector"] == "yoloe26n_walk.onnx"
