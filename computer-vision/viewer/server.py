#!/usr/bin/env python3
"""Local web viewer for the walking cue from the laptop webcam or the ESP32-CAM.

Binds to 127.0.0.1 unless ``--lan`` is given; ``--lan`` also listens on the hotspot so the
phone can send its GPS fix (``POST /api/fix``) for the community-map upload bridge
(detector/mapping.py; status at ``GET /api/mapping``). Both sources run the detector and depth models; ``/webcam``
serves the annotated frames for either. ``/stream`` still proxies the raw
ESP32 bytes, but the camera allows one stream, so the page does not open it
while the detector is reading the ESP32.
"""

from __future__ import annotations

import argparse
import json
import os
import sys
import threading
import time
import urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import unquote, urlsplit, urlunsplit

HOST = "127.0.0.1"
DEFAULT_CAMERA = "http://192.168.4.1:81/stream"
STREAM_PORT = 81  # Strider firmware serves /stream on its own port.
STATIC_DIR = Path(__file__).resolve().parent / "static"
DETECTOR_DIR = Path(__file__).resolve().parent.parent / "detector"
CHUNK_SIZE = 8192
STREAM_TIMEOUT = 10
PROBE_TIMEOUT = 2
FRAME_FRESH_SECONDS = 8
WEBCAM_BOUNDARY = "frame"
MODES = ("general", "crosswalk", "depth")

if str(DETECTOR_DIR) not in sys.path:
    sys.path.insert(0, str(DETECTOR_DIR))

from ort_session import threads_per_session  # noqa: E402
from mapping import DETECT_PERIOD_S, MAP_ONLY_DETECT_PERIOD_S, MappingBridge  # noqa: E402
from pipeline import PIPELINE  # noqa: E402
from supabase_client import load_config  # noqa: E402

# Created in main(), after reading the Supabase settings.
BRIDGE: MappingBridge | None = None

UNREACHABLE = (
    "Camera unreachable. Join the Strider-CAM Wi-Fi, or enter the camera address."
)

CONTENT_TYPES = {
    ".html": "text/html; charset=utf-8",
    ".css": "text/css; charset=utf-8",
    ".js": "text/javascript; charset=utf-8",
}

# Direct connection. A machine-wide HTTP proxy must not swallow the camera.
OPENER = urllib.request.build_opener(urllib.request.ProxyHandler({}))

CLIENT_GONE = (BrokenPipeError, ConnectionResetError, ConnectionAbortedError)


class CameraError(ValueError):
    """The user-supplied camera address cannot be used."""


def normalize_camera_url(raw: object) -> tuple[str, str]:
    """Return (stream_url, base_url) for a base URL or a full stream URL.

    An empty path or ``/`` means the stream is ``/stream``: on port 81 (where
    Strider firmware streams) when no port is given, else on the given port.
    Any other path is kept as written. The base URL keeps the typed port, so
    ``http://host`` still reaches ``/status`` on port 80.
    """
    if not isinstance(raw, str):
        raise CameraError("Enter an http or https camera address.")
    text = raw.strip()
    if not text or any(char.isspace() for char in text):
        raise CameraError("Enter an http or https camera address.")

    parts = urlsplit(text)
    scheme = parts.scheme.lower()
    if scheme not in ("http", "https") or not parts.hostname:
        raise CameraError("Enter an http or https camera address.")

    path = parts.path or ""
    if len(path) > 1 and path.endswith("/"):
        path = path.rstrip("/")

    origin = urlunsplit((scheme, parts.netloc, "", "", ""))
    if path in ("", "/"):
        netloc = parts.netloc if parts.port is not None else f"{parts.netloc}:{STREAM_PORT}"
        stream = urlunsplit((scheme, netloc, "/stream", "", ""))
    else:
        stream = urlunsplit((scheme, parts.netloc, path, parts.query, ""))
    return stream, origin


class CameraTarget:
    """Thread-safe camera address and recent proxy activity."""

    def __init__(self, raw_url: str) -> None:
        stream, base = normalize_camera_url(raw_url)
        self._lock = threading.Lock()
        self._stream_url = stream
        self._base_url = base
        self._viewers = 0
        self._last_bytes = 0.0

    def get(self) -> tuple[str, str]:
        with self._lock:
            return self._stream_url, self._base_url

    def set_url(self, raw_url: object) -> tuple[str, str]:
        stream, base = normalize_camera_url(raw_url)
        with self._lock:
            self._stream_url = stream
            self._base_url = base
            self._last_bytes = 0.0
        return stream, base

    def begin_view(self) -> None:
        with self._lock:
            self._viewers += 1

    def end_view(self) -> None:
        with self._lock:
            if self._viewers:
                self._viewers -= 1

    def mark_bytes(self, stream_url: str) -> None:
        now = time.monotonic()
        with self._lock:
            if stream_url == self._stream_url:
                self._last_bytes = now

    def stream_is_fresh(self) -> bool:
        with self._lock:
            if self._last_bytes <= 0:
                return False
            return (time.monotonic() - self._last_bytes) <= FRAME_FRESH_SECONDS

    def viewing(self) -> bool:
        with self._lock:
            return self._viewers > 0


CAMERA = CameraTarget(DEFAULT_CAMERA)


def _request(url: str, close: bool) -> urllib.request.Request:
    headers = {
        "User-Agent": "StriderVisionViewer/1.0",
        "Accept": "*/*",
    }
    if close:
        headers["Connection"] = "close"
    return urllib.request.Request(url, headers=headers, method="GET")


def _set_socket_timeout(resp: object, seconds: float) -> None:
    """Keep a dead camera from blocking the proxy forever.

    ``urlopen(..., timeout=)`` already sets the timeout. Walk the response
    wrappers and set it again so a later read uses the same limit.
    """
    seen: set[int] = set()
    stack: list[object] = [resp]
    steps = 0
    while stack and steps < 16:
        current = stack.pop()
        steps += 1
        if current is None:
            continue
        marker = id(current)
        if marker in seen:
            continue
        seen.add(marker)
        setter = getattr(current, "settimeout", None)
        if callable(setter):
            try:
                setter(seconds)
            except OSError:
                pass
        for name in ("fp", "raw", "_sock", "sock", "_fp"):
            child = getattr(current, name, None)
            if child is not None and child is not current:
                stack.append(child)


def _json_dict(body: bytes) -> dict | None:
    try:
        parsed = json.loads(body.decode("utf-8"))
    except (UnicodeDecodeError, json.JSONDecodeError):
        return None
    if isinstance(parsed, dict):
        return parsed
    return None


def _close_quietly(obj: object) -> None:
    closer = getattr(obj, "close", None)
    if not callable(closer):
        return
    try:
        closer()
    except OSError:
        pass


def _probe(url: str, limit: int) -> dict:
    request = _request(url, close=True)
    try:
        response = OPENER.open(request, timeout=PROBE_TIMEOUT)
    except Exception as exc:
        # HTTP errors are also responses and need their sockets closed.
        _close_quietly(exc)
        return {"ok": False, "body": b"", "error": exc}
    try:
        _set_socket_timeout(response, PROBE_TIMEOUT)
        code = int(getattr(response, "status", 0) or response.getcode() or 0)
        body = response.read(limit)
        return {"ok": 200 <= code < 300, "body": body, "error": None}
    except Exception as exc:
        return {"ok": False, "body": b"", "error": exc}
    finally:
        _close_quietly(response)


def _wait_for_frames(seconds: float) -> bool:
    deadline = time.monotonic() + seconds
    while time.monotonic() < deadline:
        if CAMERA.stream_is_fresh():
            return True
        if not CAMERA.viewing():
            return False
        time.sleep(0.1)
    return CAMERA.stream_is_fresh()


def health_report() -> dict:
    """Probe the camera. Always return a JSON-ready dict."""
    try:
        stream_url, _base = CAMERA.get()
    except Exception:
        return {
            "ok": False,
            "streamUrl": "",
            "status": None,
            "detail": UNREACHABLE,
        }

    report = {
        "ok": False,
        "streamUrl": stream_url,
        "status": None,
        "detail": UNREACHABLE,
    }
    try:
        reached = CAMERA.stream_is_fresh()
        status_doc = None
        parts = urlsplit(stream_url)
        path = parts.path or ""
        if path.endswith("/stream"):
            origin = urlunsplit((parts.scheme, parts.netloc, "", "", ""))
            # Status is a short JSON body. Prefer it over opening a second
            # MJPEG connection, which ESP32-CAM firmwares often allow only once.
            probed = _probe(origin + "/status", 8192)
            if probed["ok"]:
                reached = True
                status_doc = _json_dict(probed["body"])
        if not reached and CAMERA.viewing():
            reached = _wait_for_frames(1.5)
        if not reached and not CAMERA.viewing():
            probed = _probe(stream_url, 1024)
            if probed["ok"]:
                reached = True
                if status_doc is None:
                    status_doc = _json_dict(probed["body"])
        report["ok"] = bool(reached)
        report["status"] = status_doc
        report["detail"] = "Camera is responding." if reached else UNREACHABLE
    except Exception:
        report["ok"] = False
        report["status"] = None
        report["detail"] = UNREACHABLE
    return report


def static_file(url_path: str) -> tuple[Path, str] | None:
    """Resolve a /static/... URL and refuse anything outside the static dir."""
    prefix = "/static/"
    if not url_path.startswith(prefix):
        return None
    relative = unquote(url_path[len(prefix) :])
    if not relative or relative.endswith("/") or "\x00" in relative:
        return None
    if relative.startswith(("/", "\\")):
        return None

    root = STATIC_DIR.resolve()
    try:
        candidate = (root / relative).resolve()
        candidate.relative_to(root)
    except (OSError, ValueError):
        return None
    if not candidate.is_file():
        return None
    media = CONTENT_TYPES.get(candidate.suffix.lower())
    if media is None:
        return None
    return candidate, media


class Handler(BaseHTTPRequestHandler):
    # HTTP/1.0 keeps the MJPEG body open without a Content-Length.
    protocol_version = "HTTP/1.0"
    server_version = "StriderVisionViewer/1.0"

    def do_GET(self) -> None:
        path = urlsplit(self.path).path
        try:
            if path == "/":
                self._serve_path(STATIC_DIR / "index.html", CONTENT_TYPES[".html"])
            elif path == "/stream":
                self._proxy_stream()
            elif path == "/webcam":
                self._webcam_stream()
            elif path == "/api/health":
                self._send_json(200, health_report())
            elif path == "/api/camera":
                stream_url, base_url = CAMERA.get()
                self._send_json(200, {"streamUrl": stream_url, "baseUrl": base_url})
            elif path == "/api/cue":
                self._send_cue()
            elif path == "/api/detectors":
                self._send_json(200, {"detectors": PIPELINE.detectors()})
            elif path == "/api/mapping":
                self._send_json(200, BRIDGE.status() if BRIDGE else {"configured": False, "active": False})
            elif path.startswith("/static/"):
                resolved = static_file(path)
                if resolved is None:
                    self._send_text(404, "Not found\n")
                else:
                    file_path, media = resolved
                    self._serve_path(file_path, media)
            else:
                self._send_text(404, "Not found\n")
        except CLIENT_GONE:
            return

    def do_POST(self) -> None:
        path = urlsplit(self.path).path
        try:
            if path == "/api/camera":
                self._set_camera()
            elif path == "/api/source":
                self._set_source()
            elif path == "/api/mode":
                self._set_mode()
            elif path == "/api/detector":
                self._set_choice("name", PIPELINE.set_detector, "Unknown or unavailable detector.")
            elif path == "/api/view":
                self._set_choice("overlay", PIPELINE.set_overlay, "overlay must be boxes or depth.")
            elif path == "/api/mark":
                self._set_choice("kind", PIPELINE.mark, "kind must be false-alert or missed.")
            elif path == "/api/fix":
                self._set_fix()
            else:
                self._send_text(404, "Not found\n")
                return
        except CLIENT_GONE:
            return

    def _set_camera(self) -> None:
        try:
            length = int(self.headers.get("Content-Length", "0"))
        except ValueError:
            self._send_json(400, {"ok": False, "detail": "Expected a JSON body with a url."})
            return
        if length < 0 or length > 16384:
            self._send_json(400, {"ok": False, "detail": "Expected a JSON body with a url."})
            return
        raw = self.rfile.read(length) if length else b""
        try:
            data = json.loads(raw.decode("utf-8"))
        except (UnicodeDecodeError, json.JSONDecodeError):
            self._send_json(400, {"ok": False, "detail": "Expected a JSON body with a url."})
            return
        if not isinstance(data, dict) or not isinstance(data.get("url"), str):
            self._send_json(400, {"ok": False, "detail": "Expected a JSON body with a url."})
            return
        try:
            stream_url, base_url = CAMERA.set_url(data["url"])
        except CameraError as exc:
            self._send_json(400, {"ok": False, "detail": str(exc)})
            return
        self._send_json(200, {"streamUrl": stream_url, "baseUrl": base_url})

    def _read_json_object(self) -> dict | None:
        try:
            length = int(self.headers.get("Content-Length", "0"))
        except ValueError:
            return None
        if length < 0 or length > 16384:
            return None
        raw = self.rfile.read(length) if length else b""
        parsed = _json_dict(raw)
        return parsed

    def _set_fix(self) -> None:
        data = self._read_json_object()
        if BRIDGE is None:
            self._send_json(503, {"ok": False, "detail": "Mapping bridge not running."})
            return
        try:
            status = BRIDGE.set_fix(data)
        except ValueError as exc:
            self._send_json(400, {"ok": False, "detail": str(exc)})
            return
        self._send_json(200, {"ok": True, **status})

    def _set_source(self) -> None:
        data = self._read_json_object()
        if data is None:
            self._send_json(400, {"ok": False, "detail": "Expected a JSON body."})
            return
        kind = data.get("kind")
        if kind == "webcam":
            index = data.get("index", 0)
            if not isinstance(index, int) or isinstance(index, bool):
                self._send_json(400, {"ok": False, "detail": "Expected kind webcam with an integer index."})
                return
            PIPELINE.set_source_webcam(index)
            self._send_json(200, {"ok": True, "kind": "webcam", "index": index})
            return
        if kind == "esp32":
            url = data.get("url")
            if not isinstance(url, str):
                self._send_json(400, {"ok": False, "detail": "Expected kind esp32 with a url."})
                return
            try:
                stream_url, base_url = CAMERA.set_url(url)
            except CameraError as exc:
                self._send_json(400, {"ok": False, "detail": str(exc)})
                return
            PIPELINE.set_source_esp32(stream_url)
            self._send_json(
                200, {"ok": True, "kind": "esp32", "streamUrl": stream_url, "baseUrl": base_url}
            )
            return
        self._send_json(400, {"ok": False, "detail": "kind must be webcam or esp32."})

    def _set_mode(self) -> None:
        data = self._read_json_object()
        if data is None:
            self._send_json(400, {"ok": False, "detail": "Expected a JSON body with a mode."})
            return
        mode = data.get("mode")
        if mode not in MODES:
            self._send_json(400, {"ok": False, "detail": "mode must be general, crosswalk, or depth."})
            return
        PIPELINE.set_mode(mode)
        self._send_json(200, {"ok": True, "mode": mode})

    def _set_choice(self, field: str, setter, error: str) -> None:
        data = self._read_json_object()
        value = data.get(field) if data else None
        if not isinstance(value, str) or not setter(value):
            self._send_json(400, {"ok": False, "detail": error})
            return
        self._send_json(200, {"ok": True, field: value})

    def _send_cue(self) -> None:
        snap = PIPELINE.snapshot()
        snap.pop("jpeg", None)
        # The laptop's clock, so the phone can tell a cue's age without trusting its own.
        snap["now"] = time.time()
        self._send_json(200, snap)

    def _webcam_stream(self) -> None:
        snap = PIPELINE.snapshot()
        jpeg = snap.get("jpeg")
        if not jpeg:
            self._send_text(503, "No webcam frame yet.\n")
            return
        self.send_response(200)
        self.send_header(
            "Content-Type", "multipart/x-mixed-replace; boundary=" + WEBCAM_BOUNDARY
        )
        self.send_header("Cache-Control", "no-store")
        self.send_header("Pragma", "no-cache")
        self.send_header("Connection", "close")
        self.end_headers()
        marker = ("--" + WEBCAM_BOUNDARY + "\r\n").encode("ascii")
        try:
            while True:
                snap = PIPELINE.snapshot()
                jpeg = snap.get("jpeg")
                if not jpeg:
                    time.sleep(0.05)
                    continue
                self.wfile.write(marker)
                self.wfile.write(b"Content-Type: image/jpeg\r\n")
                self.wfile.write(("Content-Length: %d\r\n\r\n" % len(jpeg)).encode("ascii"))
                self.wfile.write(jpeg)
                self.wfile.write(b"\r\n")
                self.wfile.flush()
                time.sleep(0.05)
        except CLIENT_GONE:
            return
        except OSError as exc:
            if _client_disconnected(exc):
                return
            return

    def _proxy_stream(self) -> None:
        stream_url, _base = CAMERA.get()
        CAMERA.begin_view()
        upstream = None
        sent = False
        try:
            try:
                upstream = OPENER.open(_request(stream_url, close=False), timeout=STREAM_TIMEOUT)
            except Exception as exc:
                _close_quietly(exc)
                self._send_text(502, UNREACHABLE + "\n")
                return
            _set_socket_timeout(upstream, STREAM_TIMEOUT)
            content_type = _safe_content_type(upstream.headers.get("Content-Type", ""))
            self.send_response(200)
            self.send_header("Content-Type", content_type)
            self.send_header("Cache-Control", "no-store")
            self.send_header("Pragma", "no-cache")
            self.send_header("Connection", "close")
            self.end_headers()
            sent = True
            while True:
                chunk = upstream.read(CHUNK_SIZE)
                if not chunk:
                    break
                CAMERA.mark_bytes(stream_url)
                self.wfile.write(chunk)
                self.wfile.flush()
        except CLIENT_GONE:
            return
        except TimeoutError:
            if not sent:
                self._send_text(502, UNREACHABLE + "\n")
            return
        except OSError as exc:
            if sent or _client_disconnected(exc):
                return
            self._send_text(502, UNREACHABLE + "\n")
        except Exception:
            if sent:
                return
            try:
                self._send_text(502, UNREACHABLE + "\n")
            except CLIENT_GONE:
                return
        finally:
            CAMERA.end_view()
            _close_quietly(upstream)

    def _serve_path(self, file_path: Path, media: str) -> None:
        try:
            if not file_path.is_file():
                self._send_text(404, "Not found\n")
                return
            body = file_path.read_bytes()
        except OSError:
            self._send_text(404, "Not found\n")
            return
        self.send_response(200)
        self.send_header("Content-Type", media)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(body)

    def _send_json(self, code: int, payload: dict) -> None:
        body = json.dumps(payload).encode("utf-8")
        self.send_response(code)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(body)

    def _send_text(self, code: int, message: str) -> None:
        body = message.encode("utf-8")
        self.send_response(code)
        self.send_header("Content-Type", "text/plain; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(body)

    def log_message(self, fmt: str, *args: object) -> None:
        sys.stderr.write("%s - %s\n" % (self.address_string(), fmt % args))


def _safe_content_type(value: str) -> str:
    fallback = "multipart/x-mixed-replace; boundary=frame"
    if not value:
        return fallback
    cleaned = " ".join(value.replace("\r", " ").replace("\n", " ").split())
    if not cleaned or len(cleaned) > 240:
        return fallback
    return cleaned


def _client_disconnected(exc: BaseException) -> bool:
    if isinstance(exc, CLIENT_GONE):
        return True
    winerror = getattr(exc, "winerror", None)
    if winerror in (10053, 10054, 10038):
        return True
    number = getattr(exc, "errno", None)
    return number in (32, 54, 104, 10053, 10054)


class ViewerServer(ThreadingHTTPServer):
    daemon_threads = True
    allow_reuse_address = True

    def handle_error(self, request: object, client_address: object) -> None:
        exc = sys.exc_info()[1]
        if isinstance(exc, CLIENT_GONE) or isinstance(exc, TimeoutError):
            return
        if isinstance(exc, OSError) and _client_disconnected(exc):
            return
        super().handle_error(request, client_address)


def _port_from_env() -> int:
    raw = os.environ.get("PORT", "").strip() or "8080"
    try:
        port = int(raw)
    except ValueError:
        raise SystemExit("PORT must be an integer.") from None
    if port < 1 or port > 65535:
        raise SystemExit("PORT must be between 1 and 65535.")
    return port


def _lan_addresses() -> list[str]:
    """This laptop's IPv4 addresses other than loopback, for the startup hint."""
    import socket

    try:
        infos = socket.getaddrinfo(socket.gethostname(), None, socket.AF_INET)
    except OSError:
        return []
    return sorted({info[4][0] for info in infos if not info[4][0].startswith("127.")})


def main() -> None:
    global BRIDGE
    parser = argparse.ArgumentParser(description="Strider vision viewer and map upload bridge.")
    parser.add_argument("--lan", action="store_true",
                        help="also listen on the hotspot/LAN so the phone can send GPS fixes")
    parser.add_argument("--esp32", metavar="URL", default=None,
                        help="start on the ESP32 stream instead of the webcam, e.g. http://172.20.10.6")
    parser.add_argument("--map-only", action="store_true",
                        help="mapping walks: skip the live detector and depth so the mapping model "
                             "gets the CPU (the page shows no video or cues)")
    args = parser.parse_args()

    raw_camera = args.esp32 or os.environ.get("CAMERA_URL", "").strip() or DEFAULT_CAMERA
    try:
        stream_url, _base = CAMERA.set_url(raw_camera)
    except CameraError:
        raise SystemExit("CAMERA_URL must be an http or https address.") from None

    host = "0.0.0.0" if args.lan else HOST
    port = _port_from_env()
    try:
        server = ViewerServer((host, port), Handler)
    except OSError as exc:
        raise SystemExit(f"Could not bind http://{host}:{port}: {exc}") from exc

    try:
        config = load_config()
    except ValueError as exc:
        raise SystemExit(str(exc)) from None
    BRIDGE = MappingBridge(PIPELINE.latest_frame, config,
                           detect_period_s=MAP_ONLY_DETECT_PERIOD_S if args.map_only else DETECT_PERIOD_S,
                           threads=threads_per_session(sessions=1) if args.map_only else None)

    PIPELINE.start(live=not args.map_only)
    if args.esp32:
        PIPELINE.set_source_esp32(stream_url)
    BRIDGE.start()
    print(f"Viewer at http://127.0.0.1:{port}", flush=True)
    if args.lan:
        for address in _lan_addresses():
            print(f"Phone can reach it at http://{address}:{port}", flush=True)
    print(f"Camera stream {stream_url}" + ("" if args.esp32 else " (page starts on the webcam)"), flush=True)
    status = BRIDGE.status()
    print(f"Map uploads: {'Supabase' if status['configured'] else 'OFF (no .env.local); logged only'}"
          f", detector {status['detector'] or 'MISSING (export the models)'}", flush=True)
    if args.map_only:
        print("Map-only: live cues and depth are off; the page shows no video.", flush=True)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("Stopping.", flush=True)
    finally:
        server.server_close()


if __name__ == "__main__":
    main()
