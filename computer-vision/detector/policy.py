"""Turn tracked detections and a depth finding into one walking cue.

Choosing, most urgent first (only the winner is cued):
1. something closing in: a tracked box growing fast (``CONTACT_SECONDS`` to contact) that is
   a person/vehicle anywhere, or anything else in the walking path; else the middle of the
   view itself growing fast (``looming.py``, catches what the detector misses or misnames)
2. drop (depth)
3. the NEAREST of: head height (depth), a named obstacle in the path, or (only with no named
   one) an unnamed obstacle in the path (depth). "Very near" beats "near"; on a tie, head
   height > named > unnamed. (Head height used to win outright, so a wall flagged at head
   height hid a chair right in front of the walker.)

The same cue is held for ``HOLD_SECONDS``. During a hold only a strictly more urgent cue
may interrupt, and that includes the same cue getting nearer ("near" to "very near"), so
something closing in is warned again instead of swallowed by the hold.

While the camera is still (``still``: the picture has not changed since the last cue) the same cue is not repeated, so a camera resting on a desk or a walker standing
at a wall hears it once. That covers named obstacles too: on 2026-12-04 a still camera
repeated a misread "Vehicle ahead" ten times in two minutes. The policy never says the path is clear.
"""

from __future__ import annotations

from dataclasses import dataclass, replace
from typing import TYPE_CHECKING

if TYPE_CHECKING:
    from corridor import DepthFinding
    from looming import LoomingFinding
    from tracker import TrackView

HOLD_SECONDS = 4.0
LEFT_FRACTION = 0.35
RIGHT_FRACTION = 0.65
NEAR_BOTTOM_FRACTION = 0.55
NEAR_HEIGHT_FRACTION = 0.12
VERY_NEAR_BOTTOM_FRACTION = 0.9
VERY_NEAR_HEIGHT_FRACTION = 0.5
CONTACT_SECONDS = 3.0
VERY_NEAR_CONTACT_SECONDS = 1.5
VERY_NEAR_DEPTH_STRENGTH = 0.6

PRIORITY = {
    "approaching": 50,
    "drop": 45,
    "head": 40,
    "pass": 20,
    "blocked": 20,
    "path": 10,
}
# Always above anything chosen by nearness.
ALWAYS_FIRST = ("approaching", "drop")
VERY_NEAR_BONUS = 100
# Approaching/drop: "very near" still outranks "near" of the same kind (and so interrupts its
# hold) without approaching ever dropping below a drop.
ALWAYS_FIRST_VERY_NEAR = 2


@dataclass(frozen=True)
class Box:
    class_name: str
    rank: int
    confidence: float
    x0: float
    y0: float
    x1: float
    y1: float
    mover: bool = False


@dataclass(frozen=True)
class Cue:
    kind: str
    speech: str
    reason: str
    side: str | None
    class_name: str | None
    confidence: float | None = None
    distance: str | None = None
    source: str | None = None
    timestamp: float = 0.0


@dataclass(frozen=True)
class PolicyState:
    key: tuple[str, str | None, str | None] | None = None
    priority: int = 0
    hold_until: float = 0.0
    # Every cue spoken while the camera has stayed still since (see ``still``): all of
    # them, since a still view can alternate between two (a camera lying against fabric
    # gave "High obstacle ahead" and "Obstacle ahead" in turn for minutes, 2026-12-04).
    spoken_still: frozenset[tuple[str, str | None, str | None]] = frozenset()


def quiet(reason: str, side: str | None = None, class_name: str | None = None) -> Cue:
    return Cue(kind="quiet", speech="", reason=reason, side=side, class_name=class_name)


def decide(
    tracks: list[TrackView],
    depth: DepthFinding | None,
    width: int,
    height: int,
    now: float,
    state: PolicyState,
    still: bool = False,
    looming: LoomingFinding | None = None,
) -> tuple[Cue, PolicyState]:
    """``still``: the camera's view has not changed since the last cue was spoken.
    ``looming``: the middle of the view is closing in fast (``looming.py``)."""
    if not still and state.spoken_still:
        state = replace(state, spoken_still=frozenset())
    candidate = _choose(tracks, depth, width, height, looming)
    if candidate is None:
        pending = any(not t.confirmed and _is_near(t.box, height) for t in tracks)
        return quiet("pending" if pending else "clear"), state

    priority = urgency(candidate)
    key = (candidate.reason, candidate.class_name, candidate.side)
    if still and key in state.spoken_still:
        return quiet("holding", candidate.side, candidate.class_name), state
    holding = now < state.hold_until
    if holding and priority <= state.priority:
        return quiet("holding", candidate.side, candidate.class_name), state
    spoken_still = state.spoken_still | {key}
    return candidate, PolicyState(
        key=key, priority=priority, hold_until=now + HOLD_SECONDS, spoken_still=spoken_still
    )


def urgency(cue: Cue) -> int:
    """How urgent a cue is: approaching/drop first, then nearness, then kind."""
    base = PRIORITY[cue.reason]
    if cue.reason in ALWAYS_FIRST:
        return 10 * VERY_NEAR_BONUS + base + (ALWAYS_FIRST_VERY_NEAR if cue.distance == "very near" else 0)
    return (VERY_NEAR_BONUS if cue.distance == "very near" else 0) + base


def _choose(
    tracks: list[TrackView],
    depth: DepthFinding | None,
    width: int,
    height: int,
    looming: LoomingFinding | None = None,
) -> Cue | None:
    confirmed = [t for t in tracks if t.confirmed]

    # Anything closing in, whatever its class: a person or vehicle anywhere in view, anything
    # else only in the walking path (things beside the path grow too as you pass them).
    closing = [
        t
        for t in confirmed
        if (t.box.mover or _in_path(t.box, width))
        and t.approaching
        and t.seconds_to_contact is not None
        and t.seconds_to_contact < CONTACT_SECONDS
    ]
    if closing:
        track = min(closing, key=lambda t: t.seconds_to_contact)
        side = _box_side(track.box, width)
        name = _spoken(track.box.class_name)
        word = "approaching" if track.box.mover else "close"
        return Cue(
            kind="obstacle",
            speech=f"{name} {word}." if side == "center" else f"{name} {word}, {side}.",
            reason="approaching",
            side=side,
            class_name=track.box.class_name,
            confidence=track.box.confidence,
            distance="very near" if track.seconds_to_contact < VERY_NEAR_CONTACT_SECONDS else "near",
            source="detector",
        )
    if looming is not None:
        return Cue(
            kind="obstacle",
            speech="Watch out, ahead." if looming.side == "center" else f"Watch out, {looming.side}.",
            reason="approaching",
            side=looming.side,
            class_name=None,
            distance="very near" if looming.seconds_to_contact < VERY_NEAR_CONTACT_SECONDS else "near",
            source="looming",
        )

    if depth is not None and depth.kind == "drop":
        return _depth_cue(depth)

    options: list[Cue] = []
    if depth is not None and depth.kind == "head":
        options.append(_depth_cue(depth))
    boxes = [t.box for t in confirmed]
    subject = _select_subject(boxes, width, height)
    if subject is not None:
        side = _box_side(subject, width)
        speech, reason = _line_for(subject, side, _occupied_sides(boxes, width, height))
        options.append(Cue(
            kind="obstacle",
            speech=speech,
            reason=reason,
            side=side,
            class_name=subject.class_name,
            confidence=subject.confidence,
            distance=_box_distance(subject, height),
            source="detector",
        ))
    elif depth is not None and depth.kind == "path":
        options.append(_depth_cue(depth))
    if not options:
        return None
    # max() keeps the first of equals, and options are in tie-break order.
    return max(options, key=urgency)


_DEPTH_SPEECH = {
    "head": "High obstacle ahead.",
    "drop": "Drop ahead. Stop.",
    "path": "Obstacle ahead.",
}


def _depth_cue(depth: DepthFinding) -> Cue:
    return Cue(
        kind="obstacle",
        speech=_DEPTH_SPEECH[depth.kind],
        reason=depth.kind,
        side="center",
        class_name=None,
        confidence=round(depth.strength, 2),
        distance="very near" if depth.strength >= VERY_NEAR_DEPTH_STRENGTH else "near",
        source="depth",
    )


def _spoken(class_name: str) -> str:
    from vocab import SPOKEN_BY_CLASS

    return SPOKEN_BY_CLASS.get(class_name, class_name.replace("_", " ").capitalize())


def _is_near(box: Box, height: int) -> bool:
    return box.y1 > NEAR_BOTTOM_FRACTION * height and (
        box.y1 - box.y0
    ) >= NEAR_HEIGHT_FRACTION * height


def _box_distance(box: Box, height: int) -> str:
    if box.y1 > VERY_NEAR_BOTTOM_FRACTION * height or (
        box.y1 - box.y0
    ) >= VERY_NEAR_HEIGHT_FRACTION * height:
        return "very near"
    return "near"


def _in_path(box: Box, width: int) -> bool:
    """The box reaches into the middle band the walker is heading into."""
    return box.x1 > LEFT_FRACTION * width and box.x0 < RIGHT_FRACTION * width


def _box_side(box: Box, width: int) -> str:
    center_x = (box.x0 + box.x1) / 2.0
    if center_x < LEFT_FRACTION * width:
        return "left"
    if center_x > RIGHT_FRACTION * width:
        return "right"
    return "center"


def _best(boxes: list[Box]) -> Box:
    return max(boxes, key=lambda box: (box.rank, box.confidence))


def _select_subject(boxes: list[Box], width: int, height: int) -> Box | None:
    # Only what reaches into the path: people and things wholly off to one side are not in
    # the way (outdoors they made a warning every few seconds).
    near = [box for box in boxes if _is_near(box, height) and _in_path(box, width)]
    if not near:
        return None

    ranked = [box for box in near if box.rank >= 2]
    if ranked:
        candidates = ranked
    elif len(near) == 1:
        candidates = near
    else:
        return None

    center = [box for box in candidates if _box_side(box, width) == "center"]
    pool = center if center else candidates
    return _best(pool)


def _occupied_sides(boxes: list[Box], width: int, height: int) -> dict[str, bool]:
    occupied = {"left": False, "center": False, "right": False}
    for box in boxes:
        if box.rank < 2 or not _is_near(box, height):
            continue
        occupied[_box_side(box, width)] = True
    return occupied


def _line_for(subject: Box, side: str, occupied: dict[str, bool]) -> tuple[str, str]:
    name = _spoken(subject.class_name)
    if side == "left":
        if occupied["right"]:
            return "Path blocked.", "blocked"
        return f"{name} left. Keep right.", "pass"
    if side == "right":
        if occupied["left"]:
            return "Path blocked.", "blocked"
        return f"{name} right. Keep left.", "pass"
    if occupied["left"] and occupied["right"]:
        return "Path blocked.", "blocked"
    if occupied["left"]:
        return f"{name} ahead. Keep right.", "pass"
    if occupied["right"]:
        return f"{name} ahead. Keep left.", "pass"
    return f"{name} ahead. Keep right.", "pass"
