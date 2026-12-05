"""Capture, two models, tracking, and the walking cue.

Threads:
- capture: keeps only the newest frame (laptop webcam or ESP32 MJPEG URL).
- detector (8 Hz, each camera frame at most once): quality gate -> YOLO26n or YOLOE ->
  tracker (moved by the camera's own shift, ``motion.py``; weak boxes only continue tracks)
  -> policy -> cue. Each result's full-score boxes are also kept (``recent_detections``) for
  the map bridge.
- depth (~4 Hz): Depth Anything V2 Small -> corridor finding, read by the detector loop.

Nothing here raises on a missing camera or missing weights; the cue says why it is quiet.
"""

from __future__ import annotations

import os
import sys
import threading
import time
import urllib.request
from collections import deque
from dataclasses import dataclass, replace
from pathlib import Path

import cv2
import numpy as np

_DETECTOR_DIR = Path(__file__).resolve().parent
if str(_DETECTOR_DIR) not in sys.path:
    sys.path.insert(0, str(_DETECTOR_DIR))

from corridor import CORRIDOR_X, ConfirmState, DepthFinding, analyse, confirm
from depth import DepthModel, colourise
from eval_log import EvalLog
from ort_session import cpu_session
from failure_reason import quiet_failure_reason
from hold_memory import apply_hold_memory
from looming import LoomingDetector, shrink
from motion import THUMB, estimate_shift, prepare
from policy import Box, Cue, PolicyState, decide, quiet
from quality import frame_is_usable
from tracker import LOW_CONFIDENCE_MIN, Tracker, TrackView
from vocab import COCO, WALK, Vocabulary, prompts_match
from webcam import open_webcam
from yolo import CONFIDENCE_MIN, Detections, letterbox, predictions_to_boxes

WEIGHTS = _DETECTOR_DIR / "weights"
INFER_PERIOD = 0.125
DEPTH_PERIOD = 0.25
DEPTH_STALE_SECONDS = 0.8
# "The camera hasn't moved": mean absolute difference of the 64x48 grey thumbnails
# (motion.THUMB, 0-255) below this since the last depth cue. JPEG noise on a still ESP32 view
# is ~1; a step is >>10.
STILL_DIFF = 6.0
# An abrupt change of the whole view between passes (same 40x30 thumbnails): a hand or face
# entering or leaving, the camera knocked. Depth results from before it are dropped, so a
# hand low in the frame (which looks like a drop-off: near bottom, far above) cannot confirm
# a "Drop ahead" that arrives after the hand has gone (seen 2026-12-04).
SCENE_CUT_DIFF = 30.0
# Set STRIDER_RECORD_DIR to save every analysed frame (grey 320x240 JPEG, named by
# monotonic ms) and a cues.csv of what was decided, for tuning on a real walk.
RECORD_DIR = os.environ.get("STRIDER_RECORD_DIR")
# How long a spoken cue stays on /api/cue: over two of the phone's 0.4 s polls.
PUBLISH_KEEP_SECONDS = 1.2
STALL_FAILED_READS = 8
MODES = ("general", "crosswalk", "depth")
OVERLAYS = ("boxes", "depth")
DEFAULT_DETECTOR = "yoloe"
# Live results kept for the map bridge, which reads them every 0.2 s: >1 s at 8 Hz.
DETECTIONS_KEPT = 10


@dataclass(frozen=True)
class DetectorSpec:
    name: str
    label: str
    path: Path
    vocab: Vocabulary
    prompt_file: Path | None = None

    def usable(self) -> bool:
        if not self.path.is_file():
            return False
        return self.prompt_file is None or prompts_match(self.prompt_file)


DETECTORS = {
    "yolo26n": DetectorSpec("yolo26n", "YOLO26n (COCO)", WEIGHTS / "yolo26n.onnx", COCO),
    "yoloe": DetectorSpec(
        "yoloe",
        "YOLOE-26n (Strider words)",
        WEIGHTS / "yoloe26n_walk.onnx",
        WALK,
        WEIGHTS / "yoloe26n_walk.json",
    ),
}


# Picture turned 180 degrees in the camera's sensor (``/control?flip=``): Rohan's case holds
# the board upside down, cable in from the top. Sent every time the ESP32 stream opens, so a
# camera on older firmware (which forgets flip at boot) or one that rebooted is still upright.
# ``STRIDER_FLIP=0`` for a camera used without the case.
FLIP = os.environ.get("STRIDER_FLIP", "1").strip() != "0"


def control_url(stream_url: str, flip: bool) -> str | None:
    """The camera's ``/control`` URL (port 80) for an ESP32 ``.../stream`` URL (port 81)."""
    from urllib.parse import urlsplit

    parts = urlsplit(stream_url)
    if not parts.hostname:
        return None
    return f"{parts.scheme or 'http'}://{parts.hostname}/control?flip={1 if flip else 0}"


def send_flip(stream_url: str, flip: bool = FLIP) -> None:
    """Best effort: a camera that doesn't answer just keeps its current orientation."""
    url = control_url(stream_url, flip)
    if url is None:
        return
    try:
        urllib.request.urlopen(url, timeout=3).read()
    except Exception as exc:
        print(f"Could not set camera flip={int(flip)}: {exc}", file=sys.stderr, flush=True)


class MjpegReader:
    """Minimal ``VideoCapture``-like reader for an MJPEG HTTP stream (ESP32-CAM)."""

    def __init__(self, url: str) -> None:
        opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
        self._response = None
        self._buffer = b""
        try:
            self._response = opener.open(url, timeout=5)
        except Exception:
            self._response = None

    def isOpened(self) -> bool:  # noqa: N802 - mirrors cv2.VideoCapture
        return self._response is not None

    def read(self) -> tuple[bool, np.ndarray | None]:
        """Return the newest complete frame received so far; older frames are dropped."""
        if self._response is None:
            return False, None
        try:
            while True:
                jpeg = self._take_newest()
                if jpeg is not None:
                    frame = cv2.imdecode(np.frombuffer(jpeg, np.uint8), cv2.IMREAD_COLOR)
                    return frame is not None, frame
                # read1 returns what has already arrived instead of waiting to fill the chunk.
                chunk = self._response.read1(65536)
                if not chunk:
                    return False, None
                self._buffer += chunk
        except Exception:
            return False, None

    def _take_newest(self) -> bytes | None:
        end = self._buffer.rfind(b"\xff\xd9")
        if end < 0:
            return None
        start = self._buffer.rfind(b"\xff\xd8", 0, end)
        if start < 0:
            self._buffer = self._buffer[end + 2 :]
            return None
        jpeg = self._buffer[start : end + 2]
        # Anything before is an older (stale) frame; anything after is the next partial one.
        self._buffer = self._buffer[end + 2 :]
        return jpeg

    def release(self) -> None:
        if self._response is not None:
            try:
                self._response.close()
            except Exception:
                pass
            self._response = None


# The published scene is dropped once this old (no detector pass: camera gone, unsteady).
SCENE_STALE_SECONDS = 1.0


def scene_of(tracks: list[TrackView], width: int) -> list[dict]:
    """Every tracked box in this frame (what the stream draws) for the phone's session dots: id,
    class, where across the picture (0 = left edge, 1 = right), box height in pixels (nearest
    first on the phone), approaching. Not only confirmed tracks: the dots show anything seen."""
    return [
        {
            "id": t.track_id,
            "class_name": t.box.class_name,
            "x": round(min(1.0, max(0.0, (t.box.x0 + t.box.x1) / 2 / width)), 3),
            "h": round(t.box.y1 - t.box.y0, 1),
            "approaching": t.approaching,
        }
        for t in tracks
    ]


class Pipeline:
    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._frame: np.ndarray | None = None
        self._frame_seq = 0  # Counts captured frames, so readers can skip one they have seen.
        self._jpeg: bytes | None = None
        self._cue: Cue = quiet("camera-missing")
        self._last_obstacle: Cue | None = None
        self._last_spoken: Cue | None = None
        self._inference_ms = 0
        self._depth_ms = 0
        self._mode = "general"
        self._overlay = "boxes"
        self._source = "webcam"
        self._index = 0
        self._esp32_url = ""
        self._camera_opened = False
        self._capture = None
        self._capture_thread: threading.Thread | None = None
        self._capture_stop = threading.Event()
        self._capture_gen = 0
        self._stop = threading.Event()
        self._threads: list[threading.Thread] = []
        self._policy_state = PolicyState()
        self._still_ref: np.ndarray | None = None
        self._motion_ref: np.ndarray | None = None  # previous frame's thumbnail (motion.prepare)
        self._last_seq = 0  # the camera frame the detector last ran on
        self._tracker = Tracker()
        self._looming = LoomingDetector()
        self._boxes: list[Box] = []
        self._scene: list[dict] = []
        self._scene_time = 0.0
        # Recent live results, shared with the map bridge (it runs no model of its own).
        self._detections: deque[Detections] = deque(maxlen=DETECTIONS_KEPT)
        self._detections_seq = 0
        self._detector = DEFAULT_DETECTOR if DETECTORS[DEFAULT_DETECTOR].usable() else "yolo26n"
        self._sessions: dict[str, object] = {}
        self._depth = DepthModel()
        self._depth_enabled = True
        self._depth_map: np.ndarray | None = None
        self._depth_finding: DepthFinding | None = None
        self._depth_time = 0.0
        self._depth_confirm = ConfirmState()
        self._scene_cut = 0.0  # monotonic time of the last abrupt change of view
        self._prev_thumb: np.ndarray | None = None
        self._record = Path(RECORD_DIR) if RECORD_DIR else None
        if self._record:
            self._record.mkdir(parents=True, exist_ok=True)
        self._log = EvalLog()

    # ---- control -------------------------------------------------------

    def start(self, depth: bool = True) -> None:
        """Start capture, the live detector and (unless ``depth`` is False) the depth loop.
        ``depth=False`` is ``--no-depth``: the detector runs alone, so no drop, head-height
        or unnamed-obstacle cues."""
        self._depth_enabled = depth
        if not self._threads:
            loops = [(self._inference_loop, "detector")]
            if depth:
                loops.append((self._depth_loop, "depth"))
            for target, name in loops:
                thread = threading.Thread(target=target, name=name, daemon=True)
                thread.start()
                self._threads.append(thread)
        self.set_source_webcam(0)

    def set_mode(self, mode: str) -> None:
        if mode in MODES:
            with self._lock:
                self._mode = mode

    def set_overlay(self, overlay: str) -> bool:
        if overlay not in OVERLAYS:
            return False
        with self._lock:
            self._overlay = overlay
        return True

    def set_detector(self, name: str) -> bool:
        spec = DETECTORS.get(name)
        if spec is None or not spec.usable():
            return False
        with self._lock:
            self._detector = name
            self._tracker.reset()
            self._looming.reset()
            self._policy_state = PolicyState()
            self._still_ref = None
            self._motion_ref = None
        return True

    def detectors(self) -> list[dict]:
        return [
            {"name": s.name, "label": s.label, "available": s.usable()} for s in DETECTORS.values()
        ]

    def set_source_webcam(self, index: int) -> None:
        self._index = int(index)
        with self._lock:
            self._source = "webcam"
        self._restart_capture()

    def set_source_esp32(self, stream_url: str) -> None:
        self._esp32_url = stream_url
        with self._lock:
            self._source = "esp32"
        self._restart_capture()

    def mark(self, kind: str) -> bool:
        with self._lock:
            last, detector, source = self._last_spoken, self._detector, self._source
        return self._log.mark(kind, last, detector, source)

    def latest_frame(self) -> tuple[np.ndarray, int] | None:
        """The newest camera frame (a copy) and its sequence number, or None."""
        with self._lock:
            if self._frame is None or not self._camera_opened:
                return None
            return self._frame.copy(), self._frame_seq

    def latest_detections(self) -> Detections | None:
        """The newest live detector result (immutable; safe to keep), or None."""
        with self._lock:
            return self._detections[-1] if self._detections else None

    def recent_detections(self) -> tuple[Detections, ...]:
        """The last few live results, oldest first (immutable). The map bridge reads these
        instead of running a model, so the live loop keeps the CPU."""
        with self._lock:
            return tuple(self._detections)

    def live_detector(self) -> str | None:
        """File name of the live detector's weights, or None if they are missing."""
        with self._lock:
            spec = DETECTORS[self._detector]
        return spec.path.name if spec.usable() else None

    def snapshot(self) -> dict:
        with self._lock:
            cue = self._cue
            return {
                "kind": cue.kind,
                "speech": cue.speech,
                "reason": cue.reason,
                "side": cue.side,
                "class_name": cue.class_name,
                "confidence": cue.confidence,
                "distance": cue.distance,
                "source": cue.source,
                "timestamp": cue.timestamp,
                "inference_ms": self._inference_ms,
                "depth_ms": self._depth_ms,
                "depth_available": self._depth.available(),
                "depth_enabled": self._depth_enabled,
                "detector": self._detector,
                "overlay": self._overlay,
                "mode": self._mode,
                "camera": self._source,
                "scene": list(self._scene) if time.time() - self._scene_time < SCENE_STALE_SECONDS else [],
                "jpeg": self._jpeg,
            }

    # ---- capture -------------------------------------------------------

    def _restart_capture(self) -> None:
        self._stop_capture()
        self._capture_stop.clear()
        with self._lock:
            self._frame = None
            self._jpeg = None
            self._camera_opened = False
            self._capture_gen += 1
            gen = self._capture_gen
            self._tracker.reset()
            self._looming.reset()
            self._policy_state = PolicyState()
            self._still_ref = None
            self._motion_ref = None
            self._depth_finding = None
            self._depth_map = None
            self._detections.clear()
        self._capture_thread = threading.Thread(
            target=self._capture_loop, args=(gen,), name="capture", daemon=True
        )
        self._capture_thread.start()

    def _stop_capture(self) -> None:
        self._capture_stop.set()
        thread = self._capture_thread
        with self._lock:
            capture = self._capture
            self._capture = None
        if capture is not None:
            try:
                capture.release()  # Unblocks a pending MJPEG read.
            except Exception:
                pass
        if thread is not None and thread.is_alive() and thread is not threading.current_thread():
            thread.join(timeout=2.0)
        self._capture_thread = None

    def _open_capture(self):
        if self._source == "esp32":
            threading.Thread(target=send_flip, args=(self._esp32_url,), daemon=True).start()
            return MjpegReader(self._esp32_url)
        return open_webcam(self._index)

    def _capture_loop(self, gen: int) -> None:
        try:
            capture = self._open_capture()
        except Exception:
            capture = None
        opened = bool(capture is not None and capture.isOpened())
        with self._lock:
            stale = gen != self._capture_gen
            if not stale:
                self._capture = capture
                self._camera_opened = opened
        if stale or not opened:
            if capture is not None:
                capture.release()
            if not stale:
                # Retry an ESP32 that is not up yet; a missing webcam just waits.
                while not self._capture_stop.wait(2.0):
                    if self._source == "esp32":
                        self._restart_capture_async()
                        return
            return
        failed = 0
        while not self._capture_stop.is_set():
            ok, frame = capture.read()
            if ok and frame is not None:
                failed = 0
                with self._lock:
                    self._frame = frame
                    self._frame_seq += 1
                    self._camera_opened = True
                continue
            failed += 1
            if failed >= STALL_FAILED_READS:
                with self._lock:
                    self._frame = None
                    self._jpeg = None
                    self._camera_opened = False
                    self._store_cue(quiet("camera-missing"))
                if self._source == "esp32" and not self._capture_stop.is_set():
                    self._restart_capture_async()
                    return
            self._capture_stop.wait(0.01)

    def _restart_capture_async(self) -> None:
        threading.Thread(target=self._restart_capture, daemon=True).start()

    # ---- depth ---------------------------------------------------------

    def _depth_loop(self) -> None:
        while not self._stop.is_set():
            started = time.monotonic()
            try:
                self._depth_once()
            except Exception:
                with self._lock:
                    self._depth_finding = None
            remaining = DEPTH_PERIOD - (time.monotonic() - started)
            if remaining > 0:
                self._stop.wait(remaining)

    def _depth_once(self) -> None:
        started = time.monotonic()
        with self._lock:
            frame = self._frame
            boxes = list(self._boxes)
        if frame is None or not self._depth.available():
            return
        gray = cv2.cvtColor(frame, cv2.COLOR_BGR2GRAY)
        if not frame_is_usable(gray):
            with self._lock:
                self._depth_finding = None
                self._depth_confirm = ConfirmState()
            return
        t0 = time.monotonic()
        closeness = self._depth.closeness(frame)
        if closeness is None:
            return
        finding = analyse(closeness, boxes, frame.shape[1], frame.shape[0])
        ms = int(round((time.monotonic() - t0) * 1000))
        with self._lock:
            if self._scene_cut >= started:
                return  # the view changed abruptly while this pass ran: its picture is gone
            confirmed, self._depth_confirm = confirm(finding, self._depth_confirm)
            self._depth_finding = confirmed
            self._depth_map = closeness
            self._depth_time = time.monotonic()
            self._depth_ms = ms

    # ---- detector ------------------------------------------------------

    def _inference_loop(self) -> None:
        while not self._stop.is_set():
            started = time.monotonic()
            try:
                self._infer_once()
            except Exception:
                with self._lock:
                    reason = quiet_failure_reason(
                        has_frame=self._frame is not None, camera_opened=self._camera_opened
                    )
                    self._store_cue(quiet(reason))
                    self._inference_ms = 0
            remaining = INFER_PERIOD - (time.monotonic() - started)
            if remaining > 0:
                self._stop.wait(remaining)

    def _session(self, spec: DetectorSpec):
        if spec.name not in self._sessions:
            self._sessions[spec.name] = cpu_session(spec.path)
        return self._sessions[spec.name]

    def _infer_once(self) -> None:
        with self._lock:
            frame = None if self._frame is None else self._frame.copy()
            seq = self._frame_seq
            spec = DETECTORS[self._detector]
        if frame is None:
            self._publish(quiet("camera-missing"), 0, None, [])
            return
        if seq == self._last_seq:
            # No new picture since the last pass (the stream stalled): running again would
            # count one picture as several sightings. Keep the current cue.
            return
        self._last_seq = seq
        gray = cv2.cvtColor(frame, cv2.COLOR_BGR2GRAY)
        if not frame_is_usable(gray):
            self._publish(quiet("unsteady"), 0, frame, [])
            return
        thumb = _thumbnail(gray)
        if self._prev_thumb is not None and _view_diff(thumb, self._prev_thumb) > SCENE_CUT_DIFF:
            with self._lock:
                self._scene_cut = time.monotonic()
                self._depth_finding = None
                self._depth_confirm = ConfirmState()
        self._prev_thumb = thumb
        if not spec.usable():
            self._publish(quiet("model-missing"), 0, frame, [])
            return

        session = self._session(spec)
        t0 = time.monotonic()
        boxed = letterbox(frame)
        rgb = cv2.cvtColor(boxed.image, cv2.COLOR_BGR2RGB)
        tensor = (rgb.astype(np.float32) / 255.0).transpose(2, 0, 1)[None, ...]
        output = session.run(None, {session.get_inputs()[0].name: tensor})[0]
        decoded = predictions_to_boxes(output, boxed, spec.vocab, min_confidence=LOW_CONFIDENCE_MIN)
        boxes = [b for b in decoded if b.confidence >= CONFIDENCE_MIN]
        low = [b for b in decoded if b.confidence < CONFIDENCE_MIN]
        inference_ms = int(round((time.monotonic() - t0) * 1000))

        motion = prepare(thumb)
        shift = (0.0, 0.0)
        if self._motion_ref is not None:
            shift = estimate_shift(self._motion_ref, motion, (frame.shape[1], frame.shape[0]))
        self._motion_ref = motion

        now = time.monotonic()
        # Class-free backstop: the middle of the view closing in fast (looming.py).
        looming = self._looming.update(shrink(gray), now)
        with self._lock:
            tracks = self._tracker.update(boxes, now, shift=shift, low=low)
            depth = self._depth_finding if now - self._depth_time <= DEPTH_STALE_SECONDS else None
            still = self._still_ref is not None and _view_diff(thumb, self._still_ref) < STILL_DIFF
            cue, self._policy_state = decide(
                tracks, depth, frame.shape[1], frame.shape[0], now, self._policy_state, still=still,
                looming=looming,
            )
            if cue.kind == "obstacle":
                self._still_ref = thumb
            self._boxes = boxes
            self._scene = scene_of(tracks, frame.shape[1])
            self._scene_time = time.time()
            # For the map bridge: a tuple of frozen boxes, no frame copy, nothing heavy here.
            self._detections_seq += 1
            self._detections.append(Detections(self._detections_seq, now,
                                               (frame.shape[1], frame.shape[0]), tuple(boxes)))
        if self._record:
            ms = int(now * 1000)
            cv2.imwrite(str(self._record / f"{ms}.jpg"), cv2.resize(gray, (320, 240), interpolation=cv2.INTER_AREA))
            with open(self._record / "cues.csv", "a", encoding="utf-8") as f:
                f.write(f"{ms},{cue.kind},{cue.reason},{cue.source},{cue.distance},{cue.speech}\n")
        self._publish(cue, inference_ms, frame, boxes)

    # ---- publish -------------------------------------------------------

    def _store_cue(self, cue: Cue) -> None:
        """Apply hold memory and set the published cue. Caller holds ``_lock``.

        A spoken cue stays published for ``PUBLISH_KEEP_SECONDS`` (unless a newer one replaces
        it). The next pass is only ~0.1-0.3 s later, and it used to replace the cue with a quiet
        "holding" one the phone ignores, so the phone (polling every 0.4 s) missed about half
        the warnings (found 2026-12-04). The phone speaks each timestamp once, so no repeats.
        """
        published, self._last_obstacle = apply_hold_memory(cue, self._last_obstacle)
        current = self._cue
        if (
            published.kind != "obstacle"
            and current is not None
            and current.kind == "obstacle"
            and time.time() - current.timestamp < PUBLISH_KEEP_SECONDS
        ):
            return
        self._cue = published

    def _publish(self, cue: Cue, inference_ms: int, frame: np.ndarray | None, boxes: list[Box]) -> None:
        if cue.kind == "obstacle":
            cue = replace(cue, timestamp=time.time())
        jpeg = None
        if frame is not None:
            with self._lock:
                overlay = self._overlay
                depth_map = self._depth_map
            ok, encoded = cv2.imencode(".jpg", _annotate(frame, boxes, overlay, depth_map))
            if ok:
                jpeg = encoded.tobytes()
        with self._lock:
            if self._frame is None or not self._camera_opened:
                self._store_cue(quiet("camera-missing"))
                self._jpeg = None
                self._inference_ms = 0
                return
            self._store_cue(cue)
            self._inference_ms = inference_ms
            self._jpeg = jpeg
            detector, source = self._detector, self._source
            if cue.kind == "obstacle":
                self._last_spoken = cue
        if cue.kind == "obstacle":
            self._log.cue(cue, detector, source)


def _thumbnail(gray: np.ndarray) -> np.ndarray:
    return cv2.resize(gray, THUMB, interpolation=cv2.INTER_AREA).astype(np.float32)


def _view_diff(a: np.ndarray, b: np.ndarray) -> float:
    return float(np.mean(np.abs(a - b)))


def _annotate(
    frame: np.ndarray, boxes: list[Box], overlay: str, depth_map: np.ndarray | None
) -> np.ndarray:
    h, w = frame.shape[:2]
    if overlay == "depth" and depth_map is not None:
        out = cv2.addWeighted(frame, 0.35, colourise(depth_map, w, h), 0.65, 0)
    else:
        out = frame.copy()
    # Walking corridor used by the depth check.
    for fx in CORRIDOR_X:
        x = int(fx * w)
        cv2.line(out, (x, 0), (x, h), (120, 120, 120), 1, cv2.LINE_AA)
    for box in boxes:
        x0, y0, x1, y1 = (int(round(v)) for v in (box.x0, box.y0, box.x1, box.y1))
        colour = (90, 200, 255) if box.mover else (215, 235, 180)
        cv2.rectangle(out, (x0, y0), (x1, y1), colour, 2)
        cv2.putText(
            out,
            f"{box.class_name} {box.confidence:.2f}",
            (x0, max(y0 - 8, 16)),
            cv2.FONT_HERSHEY_SIMPLEX,
            0.55,
            colour,
            2,
            cv2.LINE_AA,
        )
    return out


PIPELINE = Pipeline()
