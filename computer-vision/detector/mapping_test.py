import json
import math

import numpy as np
import pytest

from mapping import FIX_STALE_S, FixTracker, MappingBridge, PhoneFix, mapping_detector, parse_fix
from policy import Box
from sightings import map_confidence
from supabase_client import RejectedSighting
from vocab import MAP, MAP_PROMPTS, STREET_PROMPTS, read_prompts, vocab_from_prompts, walk_prompts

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

def test_mapping_detector_prefers_the_map_model(tmp_path):
    assert mapping_detector(tmp_path) is None
    (tmp_path / "yoloe26n_walk.onnx").write_bytes(b"x")
    (tmp_path / "yoloe26n_walk.json").write_text(json.dumps({"prompts": walk_prompts()}))
    assert mapping_detector(tmp_path)[0].name == "yoloe26n_walk.onnx"
    (tmp_path / "yoloe26m_map.onnx").write_bytes(b"x")
    (tmp_path / "yoloe26m_map.json").write_text(json.dumps({"prompts": ["pole", "lamp post"]}))
    path, vocab = mapping_detector(tmp_path)
    assert path.name == "yoloe26m_map.onnx" and vocab.size == 2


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


# ---- the bridge end to end, with a fake detector and uploader -------------------

class Clock:
    def __init__(self):
        self.t = 100.0

    def __call__(self):
        return self.t


def make_bridge(tmp_path, uploader, config=object()):
    clock = Clock()
    seq = {"n": 0}

    def frames():
        seq["n"] += 1
        return np.zeros((480, 640, 3), np.uint8), seq["n"]

    bridge = MappingBridge(frames, config, detector=(tmp_path / "fake.onnx", MAP),
                           uploader=uploader, log_dir=tmp_path, clock=clock)
    pole = Box(class_name="pole", rank=2, confidence=0.6, x0=300, y0=150, x1=330, y1=470)
    bridge._detect = lambda frame: [pole]  # no model needed
    return bridge, clock


def walk(bridge, clock, seconds):
    reports = []
    for _ in range(int(seconds / 0.25)):
        clock.t += 0.25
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
