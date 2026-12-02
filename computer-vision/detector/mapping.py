"""The upload bridge: collar-camera sightings -> community map, until models run on the phone.

During a walking session the app POSTs its GPS fix to the laptop viewer every second
(``POST /api/fix``). While a fresh fix is arriving, this module takes the newest camera
frame from the pipeline a few times a second, runs the mapping detector at ~2 Hz,
estimates the camera's tilt from the walk (tilt.py), and feeds ``SightingReporter``.
Each report is uploaded to Supabase with the phone's device id (supabase_client.py) and
appended to ``logs/sightings-<date>.jsonl`` with the upload result, for checking later.

No fix, no detection: the laptop does nothing for the map unless a session is running.
Heading is the walking direction from GPS (the phone is in a pocket, so its compass says
nothing about where the camera faces): the phone's course when it is moving, else the
direction between recent fixes at least a few metres apart.
"""

from __future__ import annotations

import json
import math
import threading
import time
from collections import deque
from collections.abc import Callable
from dataclasses import dataclass
from datetime import datetime, timezone
from pathlib import Path

import cv2
import numpy as np

from ort_session import cpu_session
from sightings import MIN_BOX_CONFIDENCE, CameraGeometry, Fix, SightingReporter
from supabase_client import RejectedSighting, SupabaseConfig, report_sighting
from tilt import TiltEstimator, camera_height_from_body_height
from vocab import Vocabulary, read_prompts, vocab_from_prompts
from yolo import letterbox, predictions_to_boxes

DETECTOR_DIR = Path(__file__).resolve().parent
WEIGHTS = DETECTOR_DIR / "weights"
LOG_DIR = DETECTOR_DIR.parent / "logs"

# Mapping model first (YOLOE-26m + pole wordings, tools/export_models.py), else the live one.
MAPPING_WEIGHTS = ("yoloe26m_map.onnx", "yoloe26n_walk.onnx")

FIX_STALE_S = 3.0  # a fix older than this means the session stopped (or the phone left)
COURSE_MIN_SPEED = 0.5  # m/s; below this the phone's course is noise
HEADING_BASELINE_M = 3.0  # recent fixes this far apart give a walking direction
HEADING_WINDOW_S = 10.0
TICK_S = 0.2  # tilt runs on every new frame up to this rate
DETECT_PERIOD_S = 0.5  # mapping detector ~2 Hz alongside the live models (~360 ms each)
MAP_ONLY_DETECT_PERIOD_S = 0.3  # ~3 Hz with the CPU to itself (--map-only): more chances per pole
RETRY_S = 5.0
MAX_QUEUE = 200
DEFAULT_CAMERA_HEIGHT_M = 1.3


def mapping_detector(weights_dir: Path = WEIGHTS) -> tuple[Path, Vocabulary] | None:
    """The best exported mapping model and its class meanings, or None if none exist."""
    for name in MAPPING_WEIGHTS:
        path = weights_dir / name
        prompts = read_prompts(path.with_suffix(".json"))
        if path.is_file() and prompts:
            return path, vocab_from_prompts(path.stem, prompts)
    return None


@dataclass(frozen=True)
class PhoneFix:
    t: float  # when it arrived (monotonic seconds)
    lat: float
    lng: float
    accuracy_m: float
    course_deg: float | None
    speed_mps: float | None


@dataclass(frozen=True)
class FixMessage:
    """One POST /api/fix body, validated."""

    fix: PhoneFix
    device_id: str
    body_height_m: float | None


def _number(data: dict, key: str, required: bool = True) -> float | None:
    value = data.get(key)
    if value is None and not required:
        return None
    if isinstance(value, bool) or not isinstance(value, (int, float)) or not math.isfinite(value):
        if required:
            raise ValueError(f"{key} must be a number")
        return None
    return float(value)


def parse_fix(data: object, now: float) -> FixMessage:
    """Validate a fix from the app: {lat, lng, accuracyM, courseDeg?, speedMps?, deviceId,
    bodyHeightM?}. Raises ValueError with a short reason."""
    if not isinstance(data, dict):
        raise ValueError("expected a JSON object")
    lat, lng, accuracy = _number(data, "lat"), _number(data, "lng"), _number(data, "accuracyM")
    if not -90 <= lat <= 90 or not -180 <= lng <= 180:
        raise ValueError("lat/lng out of range")
    if accuracy < 0:
        raise ValueError("accuracyM must be >= 0")
    device_id = data.get("deviceId")
    if not isinstance(device_id, str) or not 1 <= len(device_id) <= 64:
        raise ValueError("deviceId must be a 1-64 character string")
    course = _number(data, "courseDeg", required=False)
    if course is not None and not 0 <= course < 360:
        course = None  # iOS reports -1 when it has no course
    speed = _number(data, "speedMps", required=False)
    if speed is not None and speed < 0:
        speed = None
    height = _number(data, "bodyHeightM", required=False)
    if height is not None and not 1.0 <= height <= 2.5:
        height = None
    return FixMessage(PhoneFix(now, lat, lng, accuracy, course, speed), device_id, height)


def _metres(a: PhoneFix, b: PhoneFix) -> tuple[float, float]:
    """(north, east) metres from a to b."""
    north = (b.lat - a.lat) * 111_320.0
    east = (b.lng - a.lng) * 111_320.0 * math.cos(math.radians((a.lat + b.lat) / 2))
    return north, east


class FixTracker:
    """The phone's latest position plus a walking direction, as a sightings ``Fix``."""

    def __init__(self) -> None:
        self._history: deque[PhoneFix] = deque(maxlen=60)
        self.heading_deg: float | None = None

    def add(self, fix: PhoneFix) -> None:
        self._history.append(fix)
        if fix.course_deg is not None and fix.speed_mps is not None and fix.speed_mps >= COURSE_MIN_SPEED:
            self.heading_deg = fix.course_deg
            return
        # Most recent earlier fix far enough away to give a direction.
        for old in reversed(list(self._history)[:-1]):
            if fix.t - old.t > HEADING_WINDOW_S:
                break
            north, east = _metres(old, fix)
            if math.hypot(north, east) >= HEADING_BASELINE_M:
                self.heading_deg = math.degrees(math.atan2(east, north)) % 360
                return
        # Standing still: keep the last walking direction.

    def latest(self) -> PhoneFix | None:
        return self._history[-1] if self._history else None

    def current(self, now: float) -> Fix | None:
        """A fix to place sightings with, or None if stale or no direction yet."""
        last = self.latest()
        if last is None or now - last.t > FIX_STALE_S or self.heading_deg is None:
            return None
        return Fix(lat=last.lat, lng=last.lng, accuracy_m=last.accuracy_m, heading_deg=self.heading_deg)


FrameSource = Callable[[], "tuple[np.ndarray, int] | None"]
Uploader = Callable[[SupabaseConfig, dict], dict]


class MappingBridge:
    """Runs the mapping chain while the app sends fixes; uploads what it finds."""

    def __init__(
        self,
        frames: FrameSource,
        config: SupabaseConfig | None,
        detector: tuple[Path, Vocabulary] | None = None,
        uploader: Uploader = report_sighting,
        log_dir: Path | None = LOG_DIR,
        clock: Callable[[], float] = time.monotonic,
        detect_period_s: float = DETECT_PERIOD_S,
        threads: int | None = None,
    ) -> None:
        self._threads_n = threads
        self._frames = frames
        self._detect_period_s = detect_period_s
        self._config = config
        self._detector = detector if detector is not None else mapping_detector()
        self._uploader = uploader
        self._log_dir = log_dir
        self._clock = clock
        self._lock = threading.Lock()
        self._fixes = FixTracker()
        self._device_id = ""
        self._body_height_m: float | None = None
        self._reporter = SightingReporter(device_id="")
        self._tilt: TiltEstimator | None = None
        self._pitch_deg: float | None = None
        self._session = None
        self._last_seq: int | None = None
        self._last_detect = -math.inf
        self._mover_boxes: list[tuple[int, int, int, int]] = []
        self._queue: deque[dict] = deque(maxlen=MAX_QUEUE)
        self._wake = threading.Event()
        self._stop = threading.Event()
        self._threads: list[threading.Thread] = []
        self._counts = {"found": 0, "sent": 0, "merged": 0, "rejected": 0, "failed": 0}
        self._last_error = ""
        self._last_report: dict | None = None

    # ---- inputs ------------------------------------------------------------

    def set_fix(self, data: object) -> dict:
        """Handle one POST /api/fix. Raises ValueError for a bad body."""
        message = parse_fix(data, self._clock())
        with self._lock:
            self._fixes.add(message.fix)
            self._device_id = message.device_id
            if message.body_height_m is not None:
                self._body_height_m = message.body_height_m
        return self.status()

    # ---- threads -----------------------------------------------------------

    def start(self) -> None:
        if self._threads:
            return
        for target, name in ((self._work_loop, "mapping"), (self._upload_loop, "mapping-upload")):
            thread = threading.Thread(target=target, name=name, daemon=True)
            thread.start()
            self._threads.append(thread)

    def stop(self) -> None:
        self._stop.set()
        self._wake.set()

    def _work_loop(self) -> None:
        while not self._stop.is_set():
            started = self._clock()
            try:
                self.step()
            except Exception as exc:  # Never take the viewer down; say why on /api/mapping.
                with self._lock:
                    self._last_error = f"mapping: {exc}"
            self._stop.wait(max(0.0, TICK_S - (self._clock() - started)))

    def step(self) -> list[dict]:
        """One tick: new frame -> tilt, and every detect period -> detector -> reports.
        Returns the reports queued this tick (for tests)."""
        now = self._clock()
        with self._lock:
            fix = self._fixes.current(now)
            device_id, body_height = self._device_id, self._body_height_m
        if fix is None or self._detector is None:
            return []
        grabbed = self._frames()
        if grabbed is None:
            return []
        frame, seq = grabbed
        if seq == self._last_seq:
            return []
        self._last_seq = seq
        height, width = frame.shape[:2]

        camera = CameraGeometry().for_frame(width, height)
        if self._tilt is None or self._tilt.fx != camera.fx:
            self._tilt = TiltEstimator(fx=camera.fx)
        estimate = self._tilt.update(frame, ignore=self._mover_boxes)
        if estimate is not None:
            self._pitch_deg = estimate.pitch_down_deg

        if now - self._last_detect < self._detect_period_s:
            return []
        self._last_detect = now
        boxes = self._detect(frame)
        self._mover_boxes = [(int(b.x0), int(b.y0), int(b.x1), int(b.y1)) for b in boxes if b.mover]
        camera_height = (camera_height_from_body_height(body_height) if body_height
                         else DEFAULT_CAMERA_HEIGHT_M)
        self._reporter.device_id = device_id
        self._reporter.camera = camera.with_pose(camera_height_m=camera_height,
                                                 pitch_down_deg=self._pitch_deg)
        reports = self._reporter.update(boxes, now, fix, seen_at=datetime.now(timezone.utc),
                                        frame_size=(width, height))
        if reports:
            with self._lock:
                self._counts["found"] += len(reports)
                self._queue.extend(reports)
            self._wake.set()
        return reports

    def _detect(self, frame: np.ndarray):
        path, vocab = self._detector
        if self._session is None:
            self._session = cpu_session(path, self._threads_n)
        boxed = letterbox(frame)
        rgb = cv2.cvtColor(boxed.image, cv2.COLOR_BGR2RGB)
        tensor = (rgb.astype(np.float32) / 255.0).transpose(2, 0, 1)[None, ...]
        output = self._session.run(None, {self._session.get_inputs()[0].name: tensor})[0]
        return predictions_to_boxes(output, boxed, vocab, min_confidence=MIN_BOX_CONFIDENCE)

    def _upload_loop(self) -> None:
        while not self._stop.is_set():
            self._wake.wait(RETRY_S)
            self._wake.clear()
            while not self._stop.is_set() and self.upload_next():
                pass

    def upload_next(self) -> bool:
        """Upload the oldest queued report. Returns False when there is nothing to do now
        (empty queue, not configured, or a network failure to retry later)."""
        with self._lock:
            if not self._queue:
                return False
            report = self._queue[0]
        if self._config is None:
            with self._lock:
                self._queue.popleft()
                self._last_report = report
            self._log(report, {"uploaded": False, "why": "Supabase not configured"})
            return True
        try:
            result = self._uploader(self._config, report)
        except RejectedSighting as exc:
            with self._lock:
                self._queue.popleft()
                self._counts["rejected"] += 1
                self._last_error = f"rejected: {exc.reason}"
                self._last_report = report
            self._log(report, {"uploaded": False, "rejected": exc.reason})
            return True
        except Exception as exc:
            with self._lock:
                self._counts["failed"] += 1
                self._last_error = f"upload: {exc}"
            return False  # Keep it queued; retry after RETRY_S.
        with self._lock:
            self._queue.popleft()
            self._counts["sent"] += 1
            if isinstance(result, dict) and result.get("merged"):
                self._counts["merged"] += 1
            self._last_report = report
        self._log(report, {"uploaded": True, "result": result})
        return True

    def _log(self, report: dict, outcome: dict) -> None:
        if self._log_dir is None:
            return
        try:
            self._log_dir.mkdir(parents=True, exist_ok=True)
            day = datetime.now(timezone.utc).strftime("%Y-%m-%d")
            with open(self._log_dir / f"sightings-{day}.jsonl", "a", encoding="utf-8") as f:
                f.write(json.dumps({**report, **outcome}) + "\n")
        except OSError:
            pass

    # ---- status ------------------------------------------------------------

    def status(self) -> dict:
        now = self._clock()
        with self._lock:
            last = self._fixes.latest()
            fix_age = None if last is None else round(now - last.t, 1)
            return {
                "configured": self._config is not None,
                "detector": self._detector[0].name if self._detector else None,
                "active": last is not None and now - last.t <= FIX_STALE_S,
                "fixAgeS": fix_age,
                "headingDeg": None if self._fixes.heading_deg is None else round(self._fixes.heading_deg),
                "tiltDeg": None if self._pitch_deg is None else round(self._pitch_deg, 1),
                "queued": len(self._queue),
                **self._counts,
                "lastLabel": self._last_report["label"] if self._last_report else None,
                "lastError": self._last_error,
            }
