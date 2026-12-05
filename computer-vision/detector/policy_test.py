from corridor import DepthFinding
from looming import LoomingFinding
from policy import Box, PolicyState, decide
from tracker import TrackView

WIDTH = 640
HEIGHT = 480


def _box(
    class_name: str,
    rank: int,
    x0: float,
    y0: float,
    x1: float,
    y1: float,
    confidence: float = 0.9,
) -> Box:
    return Box(
        class_name=class_name,
        rank=rank,
        confidence=confidence,
        x0=x0,
        y0=y0,
        x1=x1,
        y1=y1,
        mover=class_name in ("person", "vehicle", "bike"),
    )


def person(x0: float, y0: float, x1: float, y1: float, confidence: float = 0.9) -> Box:
    return _box("person", 2, x0, y0, x1, y1, confidence)


def vehicle(x0: float, y0: float, x1: float, y1: float, confidence: float = 0.9) -> Box:
    return _box("vehicle", 3, x0, y0, x1, y1, confidence)


def bag(x0: float, y0: float, x1: float, y1: float, confidence: float = 0.9) -> Box:
    return _box("bag", 1, x0, y0, x1, y1, confidence)


# Near boxes: y1 > 264 and height >= 57.6. Centers: left < 224, right > 416.
# Side boxes reach into the middle band (224-416 of 640): wholly-side ones stay quiet.
LEFT_PERSON = person(100, 280, 240, 450)
FAR_LEFT_PERSON = person(40, 280, 180, 450)
RIGHT_PERSON = person(400, 280, 540, 450)
FAR_RIGHT_PERSON = person(460, 280, 600, 450)
CENTER_PERSON = person(250, 280, 390, 450)
TOP_PERSON = person(250, 20, 390, 200)
RIGHT_VEHICLE = vehicle(430, 200, 630, 470)
CENTER_VEHICLE = vehicle(250, 260, 390, 450)
CENTER_BAG = bag(280, 300, 360, 420)
LEFT_BAG = bag(110, 300, 230, 420)
FAR_LEFT_BAG = bag(40, 300, 160, 420)


def track(box: Box, hits: int = 3, approaching: bool = False, contact: float | None = None) -> TrackView:
    return TrackView(track_id=id(box), box=box, hits=hits, approaching=approaching, seconds_to_contact=contact)


def call(boxes, now: float, state: PolicyState | None = None, hits: int = 3, depth=None, still=False, looming=None):
    if state is None:
        state = PolicyState()
    tracks = [b if isinstance(b, TrackView) else track(b, hits) for b in boxes]
    return decide(tracks, depth, WIDTH, HEIGHT, now, state, still=still, looming=looming)


def after_confirm(boxes, now: float = 0.0):
    return call(boxes, now)


def test_no_boxes_is_clear():
    cue, _ = call([], 0.0)
    assert cue.speech == ""
    assert cue.reason == "clear"
    assert cue.kind == "quiet"
    assert cue.side is None
    assert cue.class_name is None


def test_person_only_in_top_half_is_clear():
    cue, _ = call([TOP_PERSON], 0.0)
    assert cue.speech == ""
    assert cue.reason == "clear"
    assert cue.kind == "quiet"


def test_person_on_left_right_empty():
    cue, _ = after_confirm([LEFT_PERSON])
    assert cue.speech == "Person left. Keep right."
    assert cue.reason == "pass"
    assert cue.kind == "obstacle"
    assert cue.side == "left"
    assert cue.class_name == "person"


def test_person_wholly_off_to_a_side_is_not_in_the_way():
    for box in (FAR_LEFT_PERSON, FAR_RIGHT_PERSON):
        cue, _ = after_confirm([box])
        assert cue.kind == "quiet"


def test_person_on_right_left_empty():
    cue, _ = after_confirm([RIGHT_PERSON])
    assert cue.speech == "Person right. Keep left."
    assert cue.reason == "pass"
    assert cue.kind == "obstacle"
    assert cue.side == "right"
    assert cue.class_name == "person"


def test_center_person_vehicle_on_right():
    cue, _ = after_confirm([CENTER_PERSON, RIGHT_VEHICLE])
    assert cue.speech == "Person ahead. Keep left."
    assert cue.reason == "pass"
    assert cue.kind == "obstacle"
    assert cue.side == "center"
    assert cue.class_name == "person"


def test_center_vehicle_beats_person_on_left():
    cue, _ = after_confirm([CENTER_VEHICLE, LEFT_PERSON])
    assert cue.speech == "Vehicle ahead. Keep right."
    assert cue.reason == "pass"
    assert cue.kind == "obstacle"
    assert cue.side == "center"
    assert cue.class_name == "vehicle"


def test_all_three_thirds_blocked():
    cue, _ = after_confirm([LEFT_PERSON, CENTER_PERSON, RIGHT_PERSON])
    assert cue.speech == "Path blocked."
    assert cue.reason == "blocked"
    assert cue.kind == "obstacle"
    assert cue.side == "center"


def test_bag_alone_in_center():
    cue, _ = after_confirm([CENTER_BAG])
    assert cue.speech == "Bag ahead. Keep right."
    assert cue.reason == "pass"
    assert cue.kind == "obstacle"
    assert cue.side == "center"
    assert cue.class_name == "bag"


def test_bag_beside_person_person_wins():
    cue, _ = after_confirm([CENTER_BAG, LEFT_PERSON])
    assert cue.speech == "Person left. Keep right."
    assert cue.reason == "pass"
    assert cue.class_name == "person"


def test_unconfirmed_near_track_is_pending():
    cue, _ = call([LEFT_PERSON], 0.0, hits=2)
    assert cue.speech == ""
    assert cue.reason == "pending"
    assert cue.kind == "quiet"


def test_confirmed_track_speaks_with_extra_fields():
    cue, _ = after_confirm([LEFT_PERSON])
    assert cue.speech == "Person left. Keep right."
    assert cue.confidence == 0.9
    assert cue.distance == "very near"  # bottom of box in the last 10% of the frame
    assert cue.source == "detector"
    mid, _ = after_confirm([person(100, 280, 240, 400)])
    assert mid.distance == "near"


def test_one_second_after_spoken_cue_is_holding():
    boxes = [LEFT_PERSON]
    _, state = after_confirm(boxes, now=0.0)
    cue, _ = call(boxes, 1.0, state)
    assert cue.speech == ""
    assert cue.reason == "holding"
    assert cue.kind == "quiet"


def test_five_seconds_after_spoken_cue_speaks_again():
    boxes = [LEFT_PERSON]
    _, state = after_confirm(boxes, now=0.0)
    cue, _ = call(boxes, 5.0, state)
    assert cue.speech == "Person left. Keep right."
    assert cue.reason == "pass"
    assert cue.kind == "obstacle"


def test_approaching_mover_beats_static_obstacle():
    far_bike = _box("bike", 3, 60, 150, 140, 260)
    cue, _ = call([CENTER_PERSON, track(far_bike, approaching=True, contact=2.0)], 0.0)
    assert cue.speech == "Bike approaching, left."
    assert cue.reason == "approaching"
    assert cue.distance == "near"


def test_approaching_too_slowly_is_not_cued_as_approaching():
    cue, _ = call([track(CENTER_PERSON, approaching=True, contact=6.0)], 0.0)
    assert cue.reason == "pass"


def test_anything_in_the_path_closing_in_is_cued():
    """Not only people and vehicles: a chair the walker is heading into fast."""
    chair = _box("chair", 2, 260, 300, 380, 470)
    cue, _ = call([track(chair, approaching=True, contact=1.2)], 0.0)
    assert cue.reason == "approaching"
    assert cue.speech == "Chair close."
    assert cue.distance == "very near"


def test_static_thing_beside_the_path_growing_is_not_closing_in():
    """Things beside the path grow too as you walk past them."""
    cue, _ = call([track(FAR_LEFT_BAG, approaching=True, contact=1.2)], 0.0)
    assert cue.reason != "approaching"


def test_looming_warns_with_no_detection_at_all():
    cue, _ = call([], 0.0, looming=LoomingFinding("center", 1.2))
    assert cue.kind == "obstacle"
    assert cue.reason == "approaching"
    assert cue.speech == "Watch out, ahead."
    assert cue.source == "looming"


def test_named_thing_closing_in_beats_looming():
    chair = _box("chair", 2, 260, 300, 380, 470)
    cue, _ = call([track(chair, approaching=True, contact=1.2)], 0.0, looming=LoomingFinding("center", 1.0))
    assert cue.speech == "Chair close."


def test_looming_beats_a_drop():
    cue, _ = call([], 0.0, depth=DepthFinding("drop", 0.9), looming=LoomingFinding("center", 1.2))
    assert cue.source == "looming"


def test_getting_nearer_interrupts_the_hold():
    """Seen at a distance, then much nearer within the hold: warn again."""
    first, state = call([person(280, 270, 360, 400)], 0.0)
    assert first.distance == "near"
    near_again, _ = call([person(200, 100, 440, 470)], 1.0, state)
    assert near_again.kind == "obstacle"
    assert near_again.distance == "very near"


def test_approaching_getting_very_near_interrupts_the_hold():
    bike = _box("bike", 3, 260, 200, 380, 400)
    _, state = call([track(bike, approaching=True, contact=2.5)], 0.0)
    cue, _ = call([track(bike, approaching=True, contact=1.0)], 1.0, state)
    assert cue.kind == "obstacle"
    assert cue.distance == "very near"


def test_head_height_depth_beats_named_obstacle():
    cue, _ = call([LEFT_PERSON], 0.0, depth=DepthFinding("head", 0.7))
    assert cue.speech == "High obstacle ahead."
    assert cue.source == "depth"
    assert cue.class_name is None
    assert cue.distance == "very near"


def test_drop_is_cued():
    cue, _ = call([], 0.0, depth=DepthFinding("drop", 0.4))
    assert cue.speech == "Drop ahead. Stop."
    assert cue.distance == "near"


def test_very_near_named_obstacle_beats_near_head_height():
    """A chair right in front must not be hidden by something farther at head height."""
    very_near_chair = _box("chair", 2, 250, 200, 390, 470)
    cue, _ = call([very_near_chair], 0.0, depth=DepthFinding("head", 0.4))
    assert cue.class_name == "chair"
    assert cue.distance == "very near"


def test_very_near_unnamed_path_beats_near_head_height():
    cue, _ = call([], 0.0, depth=DepthFinding("path", 0.8))
    assert cue.speech == "Obstacle ahead."
    cue, _ = call([], 0.0, depth=DepthFinding("head", 0.4))
    assert cue.speech == "High obstacle ahead."


def test_drop_beats_a_very_near_named_obstacle():
    very_near_chair = _box("chair", 2, 250, 200, 390, 470)
    cue, _ = call([very_near_chair], 0.0, depth=DepthFinding("drop", 0.4))
    assert cue.reason == "drop"


def test_still_camera_hears_a_depth_cue_once():
    _, state = call([], 0.0, depth=DepthFinding("head", 0.7), still=True)
    cue, state = call([], 5.0, state, depth=DepthFinding("head", 0.7), still=True)
    assert cue.kind == "quiet"
    cue, state = call([], 60.0, state, depth=DepthFinding("head", 0.7), still=True)
    assert cue.kind == "quiet"
    # The camera moves: the same warning may be said again after the hold.
    cue, _ = call([], 61.0, state, depth=DepthFinding("head", 0.7), still=False)
    assert cue.speech == "High obstacle ahead."


def test_still_camera_still_hears_a_new_kind_of_depth_cue():
    _, state = call([], 0.0, depth=DepthFinding("head", 0.7), still=True)
    cue, _ = call([], 5.0, state, depth=DepthFinding("drop", 0.7), still=True)
    assert cue.reason == "drop"


def test_still_camera_alternating_between_two_cues_hears_each_once():
    # 2026-12-04: a camera lying against fabric gave head and path in turn for minutes.
    head, path = DepthFinding("head", 0.7), DepthFinding("path", 0.7)
    spoken = []
    state = None
    for i in range(12):
        cue, state = call([], i * 5.0, state, depth=head if i % 2 == 0 else path, still=True)
        if cue.kind == "obstacle":
            spoken.append(cue.reason)
    assert spoken == ["head", "path"]
    cue, _ = call([], 61.0, state, depth=head, still=False)
    assert cue.reason == "head"


def test_unnamed_path_obstacle_loses_to_named_one():
    cue, _ = call([CENTER_PERSON], 0.0, depth=DepthFinding("path", 0.5))
    assert cue.class_name == "person"
    cue, _ = call([], 0.0, depth=DepthFinding("path", 0.5))
    assert cue.speech == "Obstacle ahead."


def test_higher_priority_interrupts_a_hold():
    _, state = call([LEFT_PERSON], 0.0)
    cue, _ = call([LEFT_PERSON], 1.0, state, depth=DepthFinding("drop", 0.5))
    assert cue.reason == "drop"


def test_lower_priority_waits_for_the_hold():
    _, state = call([], 0.0, depth=DepthFinding("drop", 0.5))
    cue, _ = call([LEFT_PERSON], 1.0, state)
    assert cue.reason == "holding"
    cue, _ = call([LEFT_PERSON], 4.5, state)
    assert cue.reason == "pass"


def test_policy_never_speaks_the_word_clear():
    scenes = [[], [LEFT_PERSON], [LEFT_PERSON, CENTER_PERSON, RIGHT_PERSON], [CENTER_BAG]]
    for scene in scenes:
        cue, _ = call(scene, 0.0)
        assert "clear" not in cue.speech.lower()


def test_still_camera_hears_a_named_obstacle_once():
    """A misread "Vehicle ahead" repeated ten times from a camera sitting still (2026-12-04)."""
    first, state = call([CENTER_VEHICLE], 0.0, still=False)
    assert first.kind == "obstacle"
    again, state = call([CENTER_VEHICLE], 5.0, state, still=True)
    assert again.kind == "quiet"
    moved, _ = call([CENTER_VEHICLE], 6.0, state, still=False)
    assert moved.kind == "obstacle"
