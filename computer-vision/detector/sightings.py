"""Turn detector tracks into obstacle sightings for the community map.

The map (docs/superpowers/specs/2026-11-30-community-obstacle-map.md) stores obstacles
that stay put: poles, cones and barriers, low branches, bins on the sidewalk. This module
is the camera side of that seam. It decides which tracked boxes are worth reporting,
waits until one has been seen steadily, works out roughly where it is, and builds a
report shaped exactly like the app's ``ObstacleSighting``.

Movers (cars, bikes, people, dogs, scooters, open car doors) are never mapped: they are
gone by the time anyone else walks past.

Position: the bearing comes from the box's horizontal position and the lens focal
length; the distance from where the box meets the ground, using the camera's height and
downward tilt (Depth Anything only gives relative depth). GPS error (5-10 m) dominates
either way, so metre-level precision is not the goal.
"""

from __future__ import annotations

import math
from dataclasses import dataclass, field
from datetime import datetime, timezone

from policy import Box

# Detector class -> (map kind, speakable label). Classes not listed are never mapped.
MAPPABLE: dict[str, tuple[str, str]] = {
    "pole": ("pole", "Pole"),
    "hydrant": ("pole", "Fire hydrant"),
    "barrier": ("barrier", "Barrier"),
    "bin": ("blocked-sidewalk", "Bin on the sidewalk"),
    "branch": ("overhead", "Low branch"),
}

# The open-vocabulary detector scores real poles and bins at only 0.15-0.6 and finds a
# given one in some frames but not others (checked on ADVIO street footage), so mapping
# keeps low-scoring static boxes and relies on repeat sightings instead of a high cut-off.
MIN_BOX_CONFIDENCE = 0.2
# An object must be seen this many times, over at least this long, with these scores.
MIN_HITS = 3
MIN_SECONDS = 1.0
MIN_MEAN_CONFIDENCE = 0.25
MIN_BEST_CONFIDENCE = 0.3
# A detection joins an earlier one of the same class if it is this close (fraction of the
# frame width; things drift outward as you walk up to them) and it was seen this recently.
MATCH_FRACTION = 0.2
GAP_SECONDS = 2.0
# Do not report the same kind again within this distance and time (one walk past a pole).
DEDUPE_METRES = 10.0
DEDUPE_SECONDS = 120.0
# Distance guesses: clamp to what a chest camera can place, default when it cannot.
MIN_DISTANCE_M = 1.0
MAX_DISTANCE_M = 15.0
# Only report once the object has been seen close enough to place (8 m): a far box ends
# at or above the horizon, where the ground-plane distance is unknown or unreliable.
MAX_REPORT_DISTANCE_M = 8.0
DEFAULT_DISTANCE_M = 4.0
OVERHEAD_DISTANCE_M = 3.0
# The map (report_sighting / rules.ts) rejects confidence below 0.5: its scale means "how sure
# is this report", after multi-frame confirmation. The open-vocabulary detector's raw scores
# run low (real bollards 0.15-0.6), so a report that passed the gates above starts at the
# map's floor and rises one-for-one with the mean box score: mean 0.25 -> 0.5, 0.75+ -> 1.
MAP_CONFIDENCE_FLOOR = 0.5
# Within this many degrees of straight ahead counts as "ahead".
AHEAD_DEG = 10.0
EARTH_M_PER_DEG_LAT = 111_320.0


@dataclass(frozen=True)
class CameraGeometry:
    """Where the camera sits and how it sees. Defaults: a chest-height collar camera
    tilted slightly down, ESP32-CAM at VGA (the firmware default) with its stock lens
    (~55 degrees across). Height and tilt are guesses until the collar is calibrated."""

    width: int = 640
    height: int = 480
    fx: float = 614.0  # pixels; width / 2 / tan(hfov / 2)
    camera_height_m: float = 1.3
    pitch_down_deg: float = 10.0

    def for_frame(self, width: int, height: int) -> "CameraGeometry":
        """The same camera at another frame size: the field of view stays, so the focal
        length in pixels scales with the width (QVGA has half VGA's fx)."""
        if (width, height) == (self.width, self.height):
            return self
        return CameraGeometry(width=width, height=height, fx=self.fx * width / self.width,
                              camera_height_m=self.camera_height_m, pitch_down_deg=self.pitch_down_deg)

    def with_pose(self, camera_height_m: float | None = None, pitch_down_deg: float | None = None) -> "CameraGeometry":
        """The same camera worn differently: height from the walker's height
        (tilt.camera_height_from_body_height), tilt from tilt.TiltEstimator."""
        return CameraGeometry(width=self.width, height=self.height, fx=self.fx,
                              camera_height_m=self.camera_height_m if camera_height_m is None else camera_height_m,
                              pitch_down_deg=self.pitch_down_deg if pitch_down_deg is None else pitch_down_deg)


@dataclass(frozen=True)
class Relative:
    """Where an obstacle is from the walker: degrees right of straight ahead, metres."""

    bearing_deg: float
    distance_m: float
    side: str  # "left", "ahead" or "right"
    measured: bool = True  # False when the distance is a default guess


def relative_position(box: Box, kind: str, cam: CameraGeometry) -> Relative:
    cx = (box.x0 + box.x1) / 2
    bearing = math.degrees(math.atan2(cx - cam.width / 2, cam.fx))
    measured = True
    if kind == "overhead":
        distance = OVERHEAD_DISTANCE_M
    else:
        # Angle below the horizon of the box's bottom edge, where it meets the ground.
        below = cam.pitch_down_deg + math.degrees(math.atan2(box.y1 - cam.height / 2, cam.fx))
        if below > 2.0:
            distance = cam.camera_height_m / math.tan(math.radians(below))
        else:
            distance = DEFAULT_DISTANCE_M  # Bottom at or above the horizon: can't tell.
            measured = False
        distance = min(MAX_DISTANCE_M, max(MIN_DISTANCE_M, distance))
    side = "ahead" if abs(bearing) <= AHEAD_DEG else ("right" if bearing > 0 else "left")
    return Relative(bearing_deg=bearing, distance_m=distance, side=side, measured=measured)


def offset_lat_lng(lat: float, lng: float, bearing_deg: float, metres: float) -> tuple[float, float]:
    """Move ``metres`` from (lat, lng) along a compass bearing (0 = north, 90 = east)."""
    b = math.radians(bearing_deg)
    d_north = metres * math.cos(b)
    d_east = metres * math.sin(b)
    new_lat = lat + d_north / EARTH_M_PER_DEG_LAT
    new_lng = lng + d_east / (EARTH_M_PER_DEG_LAT * math.cos(math.radians(lat)))
    return new_lat, new_lng


def distance_m(a: tuple[float, float], b: tuple[float, float]) -> float:
    """Approximate ground distance between two (lat, lng) points, fine at street scale."""
    d_north = (b[0] - a[0]) * EARTH_M_PER_DEG_LAT
    d_east = (b[1] - a[1]) * EARTH_M_PER_DEG_LAT * math.cos(math.radians((a[0] + b[0]) / 2))
    return math.hypot(d_north, d_east)


@dataclass(frozen=True)
class Fix:
    """The phone's position and walking direction when a frame was seen."""

    lat: float
    lng: float
    accuracy_m: float
    heading_deg: float  # compass bearing of the walking direction, 0 = north


@dataclass
class _Candidate:
    class_name: str
    first_seen: float
    last_seen: float
    centre: tuple[float, float]
    hits: int = 0
    confidence_sum: float = 0.0
    best_confidence: float = 0.0
    best_box: Box | None = None
    best_seen: float = 0.0  # when the best (nearest) view was seen
    reported: bool = False


@dataclass
class SightingReporter:
    """Feed it every frame's detector boxes with the phone's fix; it returns reports to upload.

    It does its own matching rather than using the live tracker: mapping can wait a second
    and must tolerate an object dropping out of a few frames. Each report is a dict shaped
    like the app's ``ObstacleSighting`` (camelCase keys), ready for
    ``ObstacleMap.reportSighting``.
    """

    device_id: str
    camera: CameraGeometry = field(default_factory=CameraGeometry)
    _candidates: list[_Candidate] = field(default_factory=list)
    _recent: list[tuple[str, tuple[float, float], float]] = field(default_factory=list)
    # The view and placement behind the latest report, for checking reports by eye.
    last_view: tuple[Box, float, Relative] | None = None

    def update(self, boxes: list[Box], now: float, fix: Fix | None,
               seen_at: datetime | None = None, frame_size: tuple[int, int] | None = None) -> list[dict]:
        """``frame_size`` (width, height) of the frame the boxes came from; the camera
        geometry follows it, so a QVGA or HD frame is not measured as VGA."""
        if frame_size is not None:
            self.camera = self.camera.for_frame(*frame_size)
        self._candidates = [c for c in self._candidates if now - c.last_seen <= GAP_SECONDS]
        self._recent = [r for r in self._recent if now - r[2] <= DEDUPE_SECONDS]
        limit = MATCH_FRACTION * self.camera.width
        taken: set[int] = set()
        reports: list[dict] = []
        for box in sorted(boxes, key=lambda b: -b.confidence):
            if box.class_name not in MAPPABLE or box.mover or box.confidence < MIN_BOX_CONFIDENCE:
                continue
            centre = ((box.x0 + box.x1) / 2, (box.y0 + box.y1) / 2)
            match = None
            for i, cand in enumerate(self._candidates):
                if i in taken or cand.class_name != box.class_name:
                    continue
                gap = math.dist(centre, cand.centre)
                if gap <= limit and (match is None or gap < math.dist(centre, self._candidates[match].centre)):
                    match = i
            if match is None:
                self._candidates.append(_Candidate(box.class_name, now, now, centre))
                match = len(self._candidates) - 1
            taken.add(match)
            cand = self._candidates[match]
            cand.last_seen, cand.centre = now, centre
            cand.hits += 1
            cand.confidence_sum += box.confidence
            cand.best_confidence = max(cand.best_confidence, box.confidence)
            if cand.best_box is None or _closer(box, cand.best_box, MAPPABLE[box.class_name][0]):
                cand.best_box, cand.best_seen = box, now
            report = self._maybe_report(cand, now, fix, seen_at)
            if report:
                reports.append(report)
        return reports

    def _maybe_report(self, cand: _Candidate, now: float, fix: Fix | None,
                      seen_at: datetime | None) -> dict | None:
        if cand.reported or fix is None:
            return None
        if (cand.hits < MIN_HITS or now - cand.first_seen < MIN_SECONDS
                or cand.confidence_sum / cand.hits < MIN_MEAN_CONFIDENCE
                or cand.best_confidence < MIN_BEST_CONFIDENCE):
            return None
        kind = MAPPABLE[cand.class_name][0]
        rel = relative_position(cand.best_box, kind, self.camera)
        if kind != "overhead" and (not rel.measured or rel.distance_m > MAX_REPORT_DISTANCE_M):
            return None  # Not close enough to place yet; wait for a nearer view.
        cand.reported = True
        self.last_view = (cand.best_box, cand.best_seen, rel)
        report = self._build(cand, fix, seen_at or datetime.now(timezone.utc))
        spot = (report["location"]["lat"], report["location"]["lng"])
        if any(kind == report["kind"] and distance_m(spot, where) <= DEDUPE_METRES
               for kind, where, _t in self._recent):
            return None
        self._recent.append((report["kind"], spot, now))
        return report

    def _build(self, cand: _Candidate, fix: Fix, seen_at: datetime) -> dict:
        kind, label = MAPPABLE[cand.class_name]
        rel = relative_position(cand.best_box, kind, self.camera)
        lat, lng = offset_lat_lng(fix.lat, fix.lng, fix.heading_deg + rel.bearing_deg, rel.distance_m)
        # Placement error grows with distance; combine it with the GPS error.
        accuracy = math.hypot(fix.accuracy_m, 0.3 * rel.distance_m)
        return {
            "kind": kind,
            "label": label,
            "location": {"lat": round(lat, 7), "lng": round(lng, 7)},
            "accuracyM": round(accuracy, 1),
            "side": rel.side,
            "confidence": map_confidence(cand.confidence_sum / cand.hits),
            "seenAt": seen_at.isoformat().replace("+00:00", "Z"),
            "deviceId": self.device_id,
            "source": "camera",
        }


def map_confidence(mean_box_confidence: float) -> float:
    """The map's confidence for a confirmed track with this mean detector score."""
    lifted = MAP_CONFIDENCE_FLOOR + (mean_box_confidence - MIN_MEAN_CONFIDENCE)
    return round(min(1.0, max(MAP_CONFIDENCE_FLOOR, lifted)), 2)


def _closer(new: Box, old: Box, kind: str) -> bool:
    """Is ``new`` a closer (better-placed) view than ``old``? On the ground, the box whose
    bottom edge is lowest in the frame is the nearest; ties go to the newer view. Overhead
    things have no ground contact, so the bigger box is taken as nearer."""
    if kind == "overhead":
        return _area(new) >= _area(old)
    return new.y1 >= old.y1


def _area(box: Box) -> float:
    return max(0.0, box.x1 - box.x0) * max(0.0, box.y1 - box.y0)
