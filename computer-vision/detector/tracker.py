"""Follow detector boxes across frames and tell whether each one is coming closer.

Pure Python. A track is confirmed after ``CONFIRM_HITS`` matches. A track is
approaching when its box height grew by ``APPROACH_GROWTH`` over roughly the
last second; seconds-to-contact comes from that growth rate.

Two things keep a track through a walk (both from published trackers, checked on two
outdoor walks on 2026-12-02: detections inside a confirmed track rose from 0.12 to 0.63 for
static obstacles and from 0.18 to 0.48 for people and vehicles):
- ``shift``: how far the whole picture moved since the last frame (``motion.py``; the
  walker's chest turns and bounces). Tracks are moved by it before matching, so a thin box
  still overlaps its next sighting (BoT-SORT's camera-motion compensation).
- ``low``: boxes scoring ``LOW_CONFIDENCE_MIN`` up to the live floor. They may continue a
  track a full-score box started, never start one (ByteTrack), so a flickering score does
  not reset the count.
"""

from __future__ import annotations

import statistics
from dataclasses import dataclass, field, replace
from typing import Sequence

from policy import Box

MATCH_IOU = 0.3
# A box of another class continues a track only when it overlaps this much: the live model
# often calls one thing "person", then "chair", then "person" again.
CROSS_CLASS_IOU = 0.5
# 1 s (was 0.5): the live model sees a thing only every few frames, and a track that dies
# between sightings never reaches CONFIRM_HITS. Camera-shift compensation keeps the old box
# in place meanwhile.
EXPIRE_SECONDS = 1.0
CONFIRM_HITS = 3
APPROACH_WINDOW = 1.0
APPROACH_MIN_SPAN = 0.4
APPROACH_GROWTH = 1.15
HISTORY_SECONDS = 2.0
SMOOTH_SAMPLES = 3
# Decode floor for boxes that may only continue a track (the live floor is yolo.CONFIDENCE_MIN).
LOW_CONFIDENCE_MIN = 0.2


@dataclass(frozen=True)
class TrackView:
    track_id: int
    box: Box
    hits: int
    approaching: bool
    seconds_to_contact: float | None

    @property
    def confirmed(self) -> bool:
        return self.hits >= CONFIRM_HITS


@dataclass
class _Track:
    track_id: int
    box: Box
    hits: int
    last_seen: float
    history: list[tuple[float, float]] = field(default_factory=list)
    # Name votes: summed confidence per class, and that class's latest box (rank, mover).
    votes: dict[str, float] = field(default_factory=dict)
    by_class: dict[str, Box] = field(default_factory=dict)

    def see(self, box: Box) -> None:
        self.votes[box.class_name] = self.votes.get(box.class_name, 0.0) + box.confidence
        self.by_class[box.class_name] = box

    def named_box(self) -> Box:
        """The latest box, named by the vote: the live model often calls one thing "person",
        then "chair", then "person"; the name it gave most (by confidence) wins."""
        if not self.votes:
            return self.box
        name = max(self.votes, key=lambda c: self.votes[c])
        if name == self.box.class_name:
            return self.box
        named = self.by_class[name]
        return replace(self.box, class_name=name, rank=named.rank, mover=self.box.mover or named.mover)


class Tracker:
    def __init__(self) -> None:
        self._tracks: list[_Track] = []
        self._next_id = 1

    def reset(self) -> None:
        self._tracks = []

    def update(
        self,
        boxes: list[Box],
        now: float,
        shift: tuple[float, float] = (0.0, 0.0),
        low: Sequence[Box] = (),
    ) -> list[TrackView]:
        """``boxes``: this frame's full-score boxes. ``shift``: (dx, dy) pixels the picture
        moved since the last update. ``low``: weaker boxes that may only continue a track."""
        self._tracks = [t for t in self._tracks if now - t.last_seen <= EXPIRE_SECONDS]
        dx, dy = shift
        if dx or dy:
            for track in self._tracks:
                b = track.box
                track.box = replace(b, x0=b.x0 + dx, y0=b.y0 + dy, x1=b.x1 + dx, y1=b.y1 + dy)

        used_tracks: set[int] = set()
        used_boxes = self._match(boxes, now, used_tracks)
        self._match(list(low), now, used_tracks)

        for bi, box in enumerate(boxes):
            if bi in used_boxes:
                continue
            track = _Track(track_id=self._next_id, box=box, hits=1, last_seen=now, history=[(now, _height(box))])
            track.see(box)
            self._tracks.append(track)
            self._next_id += 1

        views: list[TrackView] = []
        for track in self._tracks:
            track.history = [h for h in track.history if now - h[0] <= HISTORY_SECONDS]
            if track.last_seen != now:
                continue
            approaching, seconds = _approach(track.history, now)
            views.append(
                TrackView(
                    track_id=track.track_id,
                    box=track.named_box(),
                    hits=track.hits,
                    approaching=approaching,
                    seconds_to_contact=seconds,
                )
            )
        return views

    def _match(self, boxes: list[Box], now: float, used_tracks: set[int]) -> set[int]:
        """Match ``boxes`` to tracks not in ``used_tracks`` (best overlap first); update the
        matched tracks and return the indices of the boxes used."""
        pairs: list[tuple[float, int, int]] = []
        for ti, track in enumerate(self._tracks):
            if ti in used_tracks:
                continue
            for bi, box in enumerate(boxes):
                overlap = iou(track.box, box)
                needed = MATCH_IOU if box.class_name == track.box.class_name else CROSS_CLASS_IOU
                if overlap >= needed:
                    pairs.append((overlap, ti, bi))
        pairs.sort(reverse=True)

        used_boxes: set[int] = set()
        for _overlap, ti, bi in pairs:
            if ti in used_tracks or bi in used_boxes:
                continue
            used_tracks.add(ti)
            used_boxes.add(bi)
            track = self._tracks[ti]
            box = boxes[bi]
            if track.box.mover and not box.mover:
                box = replace(box, mover=True)  # a person misread as a chair still moves
            track.box = box
            track.see(box)
            track.hits += 1
            track.last_seen = now
            track.history.append((now, _height(boxes[bi])))
        return used_boxes


def _height(box: Box) -> float:
    return max(0.0, box.y1 - box.y0)


def _approach(history: list[tuple[float, float]], now: float) -> tuple[bool, float | None]:
    if len(history) < 2:
        return False, None
    window = [h for h in history if now - h[0] <= APPROACH_WINDOW + 0.2]
    if len(window) < 2 * SMOOTH_SAMPLES:
        return False, None
    # Median of a few samples at each end so one jittery box cannot fake an approach.
    current = statistics.median(h for _t, h in window[-SMOOTH_SAMPLES:])
    then_height = statistics.median(h for _t, h in window[:SMOOTH_SAMPLES])
    then_time = window[SMOOTH_SAMPLES // 2][0]
    span = now - then_time
    if span < APPROACH_MIN_SPAN or then_height <= 0:
        return False, None
    growth = current / then_height
    if growth < APPROACH_GROWTH:
        return False, None
    return True, span / (growth - 1.0)


def iou(a: Box, b: Box) -> float:
    ix0 = max(a.x0, b.x0)
    iy0 = max(a.y0, b.y0)
    ix1 = min(a.x1, b.x1)
    iy1 = min(a.y1, b.y1)
    inter = max(0.0, ix1 - ix0) * max(0.0, iy1 - iy0)
    area_a = max(0.0, a.x1 - a.x0) * max(0.0, a.y1 - a.y0)
    area_b = max(0.0, b.x1 - b.x0) * max(0.0, b.y1 - b.y0)
    union = area_a + area_b - inter
    if union <= 0:
        return 0.0
    return inter / union
