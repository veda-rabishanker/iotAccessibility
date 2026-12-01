import math
from datetime import datetime, timezone

import pytest

from policy import Box
from sightings import (
    CameraGeometry,
    Fix,
    SightingReporter,
    distance_m,
    offset_lat_lng,
    relative_position,
)

# The tests' boxes are in a 320x240 frame (QVGA), so measure them with QVGA geometry.
CAM = CameraGeometry().for_frame(320, 240)
FIX = Fix(lat=30.2849, lng=-97.7341, accuracy_m=5.0, heading_deg=0.0)  # facing north
SEEN = datetime(2026, 11, 30, 18, 0, tzinfo=timezone.utc)
FPS = 6


def box(name="pole", conf=0.8, x0=150, y0=60, x1=170, y1=200, mover=False):
    return Box(class_name=name, rank=2, confidence=conf, x0=x0, y0=y0, x1=x1, y1=y1, mover=mover)


def run(reporter, frames, fix=FIX):
    """frames: list of per-frame box lists, at 6 fps. Returns all reports."""
    out = []
    for i, boxes in enumerate(frames):
        out += reporter.update(boxes, i / FPS, fix, seen_at=SEEN)
    return out


def test_steady_pole_is_reported_once_with_the_app_shape():
    reports = run(SightingReporter("dev-1", camera=CAM), [[box()]] * 20)
    assert len(reports) == 1
    r = reports[0]
    assert set(r) == {"kind", "label", "location", "accuracyM", "side", "confidence", "seenAt", "deviceId", "source"}
    assert r["kind"] == "pole" and r["label"] == "Pole" and r["source"] == "camera"
    assert r["deviceId"] == "dev-1" and r["seenAt"] == "2026-11-30T18:00:00Z"
    assert set(r["location"]) == {"lat", "lng"}
    assert 0.5 <= r["confidence"] <= 1


def test_movers_and_unlisted_classes_are_never_reported():
    frames = [[box("person", mover=True), box("vehicle", mover=True), box("bench"), box("bag")]] * 30
    assert run(SightingReporter("d", camera=CAM), frames) == []


def test_needs_enough_hits_time_and_confidence():
    assert run(SightingReporter("d", camera=CAM), [[box()]] * 5) == []  # 5 hits but under 1 s
    assert run(SightingReporter("d", camera=CAM), [[box(conf=0.15)]] * 30) == []  # below the box floor
    assert run(SightingReporter("d", camera=CAM), [[box(conf=0.22)]] * 30) == []  # never scored 0.3


def test_low_scores_count_once_repeated_like_the_real_detector():
    # Real bollards score 0.16-0.6 and flicker; seen repeatedly they still get reported.
    scores = [0.21, 0.0, 0.34, 0.0, 0.0, 0.26, 0.19, 0.31, 0.0, 0.24]
    frames = [[box(conf=c)] if c else [] for c in scores]
    assert len(run(SightingReporter("d", camera=CAM), frames)) == 1


def test_a_short_dropout_is_tolerated_but_a_long_gap_starts_over():
    # 2 hits, a 1 s dropout, 2 more hits: still one object seen over > 1 s, so it reports.
    frames = [[box()]] * 2 + [[]] * 6 + [[box()]] * 2
    assert len(run(SightingReporter("d", camera=CAM), frames)) == 1
    # 2 hits, a 3 s gap, 2 hits: two separate short glimpses, nothing reported.
    frames = [[box()]] * 2 + [[]] * 18 + [[box()]] * 2
    assert run(SightingReporter("d", camera=CAM), frames) == []


def test_boxes_far_apart_in_the_frame_are_separate_objects():
    reporter = SightingReporter("d", camera=CAM)
    left, right = box(x0=10, x1=40), box(x0=270, x1=300)
    run(reporter, [[left, right]] * 3)
    assert len(reporter._candidates) == 2


def test_two_poles_a_few_metres_apart_count_once_like_the_map_merges_them():
    # The map merges same-kind obstacles within 10 m; reporting both would just merge.
    reports = run(SightingReporter("d", camera=CAM), [[box(x0=10, x1=40), box(x0=270, x1=300)]] * 12)
    assert len(reports) == 1


def test_different_kinds_left_and_right_are_both_reported_on_their_sides():
    reports = run(SightingReporter("d", camera=CAM), [[box("pole", x0=10, x1=40), box("bin", x0=270, x1=300)]] * 12)
    assert sorted((r["kind"], r["side"]) for r in reports) == [("blocked-sidewalk", "right"), ("pole", "left")]


def test_no_gps_fix_holds_the_report_until_there_is_one():
    reporter = SightingReporter("d", camera=CAM)
    for i in range(12):
        assert reporter.update([box()], i / FPS, None) == []
    assert len(reporter.update([box()], 12 / FPS, FIX, seen_at=SEEN)) == 1


def test_same_pole_seen_again_later_is_not_reported_twice():
    reporter = SightingReporter("d", camera=CAM)
    frames = [[box()]] * 12 + [[]] * 20 + [[box()]] * 12  # gone 3 s, back as a "new" object
    assert len(run(reporter, frames)) == 1


def test_two_different_kinds_at_the_same_spot_are_both_reported():
    frames = [[box("pole"), box("barrier", x0=120, x1=200)]] * 12
    kinds = sorted(r["kind"] for r in run(SightingReporter("d", camera=CAM), frames))
    assert kinds == ["barrier", "pole"]


def test_side_comes_from_where_the_box_is():
    left = relative_position(box(x0=10, x1=40), "pole", CAM)
    ahead = relative_position(box(x0=150, x1=170), "pole", CAM)
    right = relative_position(box(x0=280, x1=310), "pole", CAM)
    assert (left.side, ahead.side, right.side) == ("left", "ahead", "right")
    assert left.bearing_deg < 0 < right.bearing_deg


def test_lower_box_bottom_means_closer():
    near = relative_position(box(y1=235), "pole", CAM)
    far = relative_position(box(y1=150), "pole", CAM)
    assert near.distance_m < far.distance_m
    # Ground plane check: 1.3 m camera, 10 deg tilt, bottom at y=235 is 115 px below centre.
    expected = 1.3 / math.tan(math.radians(10 + math.degrees(math.atan2(115, CAM.fx))))
    assert near.distance_m == pytest.approx(expected, rel=1e-6)


def test_bottom_above_the_horizon_uses_the_default_and_overhead_is_close():
    assert relative_position(box(y1=40), "pole", CAM).distance_m == pytest.approx(4.0)
    assert relative_position(box(y0=0, y1=60), "overhead", CAM).distance_m == pytest.approx(3.0)


def test_report_lands_ahead_in_the_walking_direction():
    east = Fix(lat=FIX.lat, lng=FIX.lng, accuracy_m=5.0, heading_deg=90.0)
    r = run(SightingReporter("d", camera=CAM), [[box()]] * 12, fix=east)[0]
    lat, lng = r["location"]["lat"], r["location"]["lng"]
    assert lng > FIX.lng and abs(lat - FIX.lat) * 111_320 < 1.0  # east of the walker, same latitude
    assert 1.0 <= distance_m((FIX.lat, FIX.lng), (lat, lng)) <= 15.0
    assert r["accuracyM"] >= 5.0


def test_offset_and_distance_agree():
    lat, lng = offset_lat_lng(30.0, -97.0, 45.0, 100.0)
    assert distance_m((30.0, -97.0), (lat, lng)) == pytest.approx(100.0, rel=1e-3)


def test_far_objects_wait_for_a_close_enough_view_before_reporting():
    # Walking up to a pole: its box grows downward a few pixels per frame.
    reporter = SightingReporter("d", camera=CAM)
    reports, when = [], []
    for i in range(40):
        bottom = 30 + 5 * i  # starts above the horizon (y=120 minus the tilt), ends near the feet
        out = reporter.update([box(y0=bottom - 60, y1=bottom)], i / FPS, FIX, seen_at=SEEN)
        if out:
            reports += out
            when.append(bottom)
    assert len(reports) == 1  # one pole, reported once
    place = relative_position(box(y1=when[0]), "pole", CAM)
    assert place.measured and place.distance_m <= 8.0


def test_overhead_branches_report_without_a_ground_contact():
    branch = box("branch", y0=0, y1=50)
    assert len(run(SightingReporter("d", camera=CAM), [[branch]] * 12)) == 1


def test_geometry_scales_with_frame_size():
    vga = CameraGeometry()
    assert (vga.width, vga.height, vga.fx) == (640, 480, 614.0)
    qvga = vga.for_frame(320, 240)
    assert qvga.fx == pytest.approx(307.0)
    assert vga.for_frame(640, 480) is vga


def test_same_scene_at_two_sizes_places_the_same():
    small = relative_position(box(x0=250, x1=270, y1=200), "pole", CAM)
    big_box = Box(class_name="pole", rank=2, confidence=0.8, x0=500, y0=120, x1=540, y1=400)
    big = relative_position(big_box, "pole", CameraGeometry())
    assert big.bearing_deg == pytest.approx(small.bearing_deg, abs=0.2)
    assert big.distance_m == pytest.approx(small.distance_m, rel=0.01)


def test_reporter_follows_the_frame_size_it_is_given():
    reporter = SightingReporter("d")  # VGA geometry by default
    vga_box = Box(class_name="pole", rank=2, confidence=0.8, x0=300, y0=120, x1=340, y1=400)
    out = []
    for i in range(12):
        out += reporter.update([vga_box], i / FPS, FIX, seen_at=SEEN, frame_size=(640, 480))
    assert reporter.camera.width == 640 and len(out) == 1 and out[0]["side"] == "ahead"
