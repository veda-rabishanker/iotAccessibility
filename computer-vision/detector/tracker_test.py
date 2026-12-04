from policy import Box
from tracker import Tracker


def _person(x0: float, y0: float, x1: float, y1: float) -> Box:
    return Box("person", 2, 0.9, x0, y0, x1, y1, mover=True)


def test_steady_box_is_confirmed_but_not_approaching():
    tracker = Tracker()
    views = []
    for step in range(8):
        views = tracker.update([_person(100, 200, 200, 400)], step * 0.125)
    assert len(views) == 1
    assert views[0].confirmed
    assert views[0].approaching is False
    assert views[0].seconds_to_contact is None


def test_growing_box_is_approaching_with_seconds_to_contact():
    tracker = Tracker()
    views = []
    # Height grows 100 -> 150 over 1.0 s: growth 1.5, contact about 2 s away.
    for step in range(9):
        t = step * 0.125
        h = 100 + 50 * (t / 1.0)
        views = tracker.update([_person(100, 400 - h, 200, 400)], t)
    view = views[0]
    assert view.approaching is True
    assert 1.5 < view.seconds_to_contact < 2.5


def test_two_people_keep_separate_ids():
    tracker = Tracker()
    left = _person(0, 200, 100, 400)
    right = _person(500, 200, 600, 400)
    first = tracker.update([left, right], 0.0)
    second = tracker.update([right, left], 0.125)
    ids_first = {round(v.box.x0): v.track_id for v in first}
    ids_second = {round(v.box.x0): v.track_id for v in second}
    assert ids_first == ids_second


def test_unseen_track_expires_and_restarts_count():
    tracker = Tracker()
    for step in range(4):
        tracker.update([_person(100, 200, 200, 400)], step * 0.125)
    tracker.update([], 0.5)
    views = tracker.update([_person(100, 200, 200, 400)], 1.6)
    assert views[0].hits == 1
    assert not views[0].confirmed


def test_different_class_overlapping_loosely_does_not_match():
    tracker = Tracker()
    tracker.update([_person(100, 200, 200, 400)], 0.0)
    dog = Box("dog", 2, 0.9, 140, 200, 240, 400, mover=True)  # IoU 0.43
    views = tracker.update([dog], 0.125)
    assert [v.hits for v in views] == [1]


def test_different_class_in_the_same_place_continues_the_track():
    """The live model often flips its name for one thing between frames."""
    tracker = Tracker()
    tracker.update([_person(100, 200, 200, 400)], 0.0)
    tracker.update([Box("chair", 2, 0.9, 100, 200, 200, 400)], 0.125)
    views = tracker.update([_person(100, 200, 200, 400)], 0.25)
    assert views[0].hits == 3
    assert views[0].confirmed


def test_one_misnaming_does_not_rename_a_person():
    tracker = Tracker()
    tracker.update([_person(100, 200, 200, 400)], 0.0)
    views = tracker.update([Box("chair", 2, 0.9, 100, 200, 200, 400)], 0.125)
    assert views[0].box.class_name == "person"
    assert views[0].box.mover


def test_a_misnamed_person_keeps_moving_even_when_renamed():
    tracker = Tracker()
    tracker.update([_person(100, 200, 200, 400)], 0.0)
    tracker.update([Box("chair", 2, 0.9, 100, 200, 200, 400)], 0.125)
    views = tracker.update([Box("chair", 2, 0.9, 100, 200, 200, 400)], 0.25)
    assert views[0].box.class_name == "chair"
    assert views[0].box.mover


def test_track_survives_a_gap_between_sightings():
    tracker = Tracker()
    tracker.update([_person(100, 200, 200, 400)], 0.0)
    tracker.update([], 0.4)
    tracker.update([_person(100, 200, 200, 400)], 0.8)
    views = tracker.update([_person(100, 200, 200, 400)], 1.6)
    assert views[0].confirmed


def test_jittery_box_of_a_still_person_is_not_approaching():
    tracker = Tracker()
    heights = [100, 118, 99, 101, 120, 100, 98, 119, 100]
    views = []
    for step, h in enumerate(heights):
        views = tracker.update([_person(100, 400 - h, 200, 400)], step * 0.125)
    assert views[0].approaching is False


def _pole(x0: float, confidence: float = 0.6) -> Box:
    return Box("pole", 2, confidence, x0, 150, x0 + 12, 450, mover=False)


def test_camera_turn_breaks_a_thin_box_without_the_shift():
    """A 12 px pole; the walker's chest turns 20 px between frames. No overlap at all."""
    tracker = Tracker()
    for step in range(4):
        views = tracker.update([_pole(300 + 20 * step)], step * 0.125)
    assert views[0].hits == 1


def test_camera_shift_keeps_a_thin_box_on_its_track():
    tracker = Tracker()
    for step in range(4):
        views = tracker.update([_pole(300 + 20 * step)], step * 0.125, shift=(20.0 if step else 0.0, 0.0))
    assert views[0].hits == 4 and views[0].confirmed


def test_a_track_unseen_for_a_frame_still_follows_the_camera():
    tracker = Tracker()
    tracker.update([_pole(300)], 0.0)
    tracker.update([], 0.125, shift=(20.0, 0.0))
    views = tracker.update([_pole(340)], 0.25, shift=(20.0, 0.0))
    assert views[0].hits == 2


def test_low_score_box_continues_a_track():
    tracker = Tracker()
    tracker.update([_pole(300, 0.6)], 0.0)
    tracker.update([], 0.125, low=[_pole(300, 0.25)])
    views = tracker.update([], 0.25, low=[_pole(300, 0.3)])
    assert len(views) == 1 and views[0].hits == 3 and views[0].confirmed


def test_low_score_box_never_starts_a_track():
    tracker = Tracker()
    for step in range(5):
        views = tracker.update([], step * 0.125, low=[_pole(300, 0.3)])
    assert views == []


def test_full_score_box_wins_over_a_low_one_for_the_same_track():
    tracker = Tracker()
    tracker.update([_pole(300, 0.6)], 0.0)
    views = tracker.update([_pole(302, 0.7)], 0.125, low=[_pole(300, 0.25)])
    assert len(views) == 1 and views[0].box.confidence == 0.7


def test_a_track_keeps_the_name_it_was_given_most():
    """person, chair, person, chair(weak): still a person."""
    tracker = Tracker()
    boxes = [
        _person(100, 200, 200, 400),
        Box("chair", 2, 0.5, 100, 200, 200, 400),
        _person(100, 200, 200, 400),
        Box("chair", 2, 0.5, 100, 200, 200, 400),
    ]
    views = []
    for step, box in enumerate(boxes):
        views = tracker.update([box], step * 0.125)
    assert views[0].box.class_name == "person"
    assert views[0].box.mover
